// Exports one build spec as n8n workflow JSON, a Make blueprint, a Zapier step list or a Codex build prompt.
// Deterministic: ids derive from the workflow id, so the same spec always exports byte-identical output.
import { createHash } from 'node:crypto';
import { HOST_NAME } from '../mcp/catalog';
import type { BuildSpec, ExportFormat, SpecStep } from './spec';
import { n8nWorkflowSchema, type N8nWorkflow } from './n8n-schema';

export function exportHandoff(spec: BuildSpec, format: ExportFormat): string {
  switch (format) {
    case 'n8n_workflow_json': return JSON.stringify(toN8n(spec), null, 2);
    case 'make_blueprint_json': return JSON.stringify(toMake(spec), null, 2);
    case 'zapier_steps_md': return toZapier(spec);
    case 'codex_prompt_md': return spec.build_target === 'native_connector' ? toAssistantInstructions(spec) : toCodexPrompt(spec);
  }
}

function stableUuid(...parts: string[]) {
  const h = createHash('sha1').update(parts.join('|')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// ---------- n8n ----------
// App nodes n8n ships (n8n-nodes-base). Anything else goes through the HTTP Request node.
const N8N_APP: Record<string, { node: string; trigger?: string }> = {
  hubspot: { node: 'hubspot', trigger: 'hubspotTrigger' }, pipedrive: { node: 'pipedrive', trigger: 'pipedriveTrigger' },
  salesforce: { node: 'salesforce', trigger: 'salesforceTrigger' }, zendesk: { node: 'zendesk', trigger: 'zendeskTrigger' },
  jira: { node: 'jira', trigger: 'jiraTrigger' }, asana: { node: 'asana', trigger: 'asanaTrigger' }, intercom: { node: 'intercom' },
  slack: { node: 'slack', trigger: 'slackTrigger' }, gmail: { node: 'gmail', trigger: 'gmailTrigger' }, 'google-sheets': { node: 'googleSheets', trigger: 'googleSheetsTrigger' },
  notion: { node: 'notion', trigger: 'notionTrigger' }, airtable: { node: 'airtable', trigger: 'airtableTrigger' }, trello: { node: 'trello', trigger: 'trelloTrigger' },
  stripe: { node: 'stripe', trigger: 'stripeTrigger' }, shopify: { node: 'shopify', trigger: 'shopifyTrigger' }, xero: { node: 'xero' },
  quickbooks: { node: 'quickbooks' }, mailchimp: { node: 'mailchimp', trigger: 'mailchimpTrigger' }, clickup: { node: 'clickUp', trigger: 'clickUpTrigger' },
  monday: { node: 'mondayCom' }, 'monday-com': { node: 'mondayCom' }, docusign: { node: 'httpRequest' },
};
const VERSIONS: Record<string, number> = { openAi: 1.8, httpRequest: 4.2, webhook: 2, scheduleTrigger: 1.2, set: 3.4, if: 2.2, noOp: 1, slack: 2.3, emailSend: 2.1 };

export function toN8n(spec: BuildSpec): N8nWorkflow {
  const nodes: N8nWorkflow['nodes'] = [];
  const connections: N8nWorkflow['connections'] = {};
  const id = (name: string) => stableUuid(spec.workflow_id, 'n8n', name);
  const add = (name: string, type: string, parameters: Record<string, unknown>, x: number, y = 0, notes?: string) => {
    const short = type.split('.')[1];
    nodes.push({ id: id(name), name, type, typeVersion: VERSIONS[short] ?? 1, position: [x, y], parameters, ...(notes ? { notes, notesInFlow: true } : {}) });
    return name;
  };
  const link = (from: string, to: string, output = 0) => {
    const c = (connections[from] ??= { main: [] });
    while (c.main.length <= output) c.main.push([]);
    c.main[output].push({ node: to, type: 'main', index: 0 });
  };

  const t = spec.trigger;
  const known = N8N_APP[t.app];
  let prev = t.app === 'manual'
    ? add('Every 15 minutes', 'n8n-nodes-base.scheduleTrigger', { rule: { interval: [{ field: 'minutes', minutesInterval: 15 }] } }, 0, 0, t.detail)
    : known?.trigger
      ? add(`When: ${t.app_name}`, `n8n-nodes-base.${known.trigger}`, {}, 0, 0, t.detail)
      : add(`When: ${t.app_name}`, 'n8n-nodes-base.webhook', { httpMethod: 'POST', path: spec.workflow_key.replace(/[^a-z0-9]+/gi, '-').slice(0, 60).toLowerCase(), responseMode: 'onReceived' }, 0, 0, t.detail);
  if (t.app !== 'manual' && !known?.trigger) nodes[0].webhookId = stableUuid(spec.workflow_id, 'webhook');
  // Shadow switch: on for the 10-run shadow test, off to go live.
  link(prev, (prev = add('Shadow mode', 'n8n-nodes-base.set', { ...assignments({ shadow: true }), includeOtherFields: true }, 220)));

  let x = 440;
  let shadowGate: string | null = null;
  for (const s of spec.steps) {
    if (s.kind === 'write' && !shadowGate) {
      const skipWrite = spec.pattern === 'approve_then_write'
        ? "={{ $('Shadow mode').first().json.shadow !== false || $json.data?.approved !== true }}"
        : "={{ $('Shadow mode').first().json.shadow !== false }}";
      shadowGate = add('Shadow mode on?', 'n8n-nodes-base.if', ifTrue(skipWrite), x, 0, 'Write only with shadow mode off and any required approval granted.');
      link(prev, shadowGate);
      const log = add('Log draft only (shadow)', 'n8n-nodes-base.noOp', {}, x + 220, 200, 'Shadow test: compare this draft with what the person did');
      link(shadowGate, log, 0);
      x += 220;
      const w = add(label(s), appNode(s.app), appParams(s), x, 0, s.detail);
      link(shadowGate, w, 1);
      prev = w; x += 220;
      continue;
    }
    if (s.kind === 'draft') {
      const record = spec.never_send_to_ai.length ? '$json.stacklens_ai_input ?? {}' : '$json';
      const ai = add(label(s), '@n8n/n8n-nodes-langchain.openAi', {
        resource: 'text', operation: 'message', modelId: { __rl: true, value: '', mode: 'list' },
        messages: { values: [{ content: `=${draftPrompt(spec, s)}\n\nRecord:\n{{ JSON.stringify(${record}) }}` }] }, jsonOutput: true, options: {},
      }, x, 0, draftNote(spec, s));
      link(prev, ai);
      x += 220;
      const mapped = add('Prepare update', 'n8n-nodes-base.set', assignments(n8nMapping(s.mapping ?? {})), x, 0, 'Fields the next steps use');
      link(ai, mapped);
      prev = mapped; x += 220;
      continue;
    }
    const n = s.kind === 'approval'
      ? add(label(s), 'n8n-nodes-base.emailSend', { operation: 'sendAndWait', fromEmail: '', toEmail: '', subject: `Approve: ${spec.title}`.slice(0, 120), message: `={{ $json.summary }}`, approvalOptions: { values: { approvalType: 'double' } } }, x, 0, s.detail)
        : s.kind === 'log' ? add(label(s), 'n8n-nodes-base.noOp', {}, x, 0, s.detail)
          : add(label(s), appNode(s.app), appParams(s), x, 0, s.detail);
    link(prev, n);
    prev = n; x += 220;
  }
  const wf: N8nWorkflow = { name: `StackLens: ${spec.title}`.slice(0, 128), nodes, connections, settings: { executionOrder: 'v1' }, active: false, pinData: {},
    meta: { templateCredsSetupCompleted: false, stacklens: { workflow_id: spec.workflow_id, shadow_runs_required: 10 } } };
  return n8nWorkflowSchema.parse(wf);
}

/** Spec placeholders → n8n expressions. {{trigger.id}} and {{record.x}} read the current item; {{draft.x}} reads the AI reply. */
const n8nMapping = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k,
  v.replace(/\{\{\s*(trigger|record)\.([a-z_]+)[^}]*\}\}/gi, '={{ $json.$2 }}').replace(/\{\{\s*draft\.([a-z_]+)\s*\}\}/gi, '={{ $json.message.content.$1 }}')]));

export function draftPrompt(spec: BuildSpec, s: SpecStep) {
  return [`You prepare one step of "${spec.title}". ${s.detail}.`, 'Reply as JSON: {"summary": one line for the approver, "changes": the exact field changes}.',
    'Never invent values that are not in the record.', ...(spec.never_send_to_ai.length ? [`Do not use or repeat: ${spec.never_send_to_ai.join(', ')}.`] : [])].join(' ');
}
const draftNote = (spec: BuildSpec, s: SpecStep) => spec.never_send_to_ai.length
  ? `${s.detail}. Map only permitted fields into stacklens_ai_input before the AI step.`
  : s.detail;

const label = (s: SpecStep) => `${s.n}. ${s.app_name}: ${s.action}`.slice(0, 80);
const appNode = (app: string) => `n8n-nodes-base.${N8N_APP[app]?.node ?? 'httpRequest'}`;
const appParams = (s: SpecStep): Record<string, unknown> =>
  (N8N_APP[s.app]?.node ?? 'httpRequest') === 'httpRequest' ? { method: s.kind === 'write' ? 'PATCH' : 'GET', url: `=https://api.example.invalid/${s.app}/{{ $json.record_id }}`, options: {} } : {};
const assignments = (vals: Record<string, string | boolean>) => ({
  mode: 'manual',
  assignments: { assignments: Object.entries(vals).map(([name, value]) => ({ id: stableUuid('assign', name, String(value)), name, value, type: typeof value === 'boolean' ? 'boolean' : 'string' })) },
  options: {},
});
const ifTrue = (left: string) => ({
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: stableUuid('if', left), leftValue: left, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
    combinator: 'and',
  },
  options: {},
});

// ---------- Make ----------
const MAKE_VERSIONS: Record<string, number> = { 'http:ActionSendData': 3 };
export function toMake(spec: BuildSpec) {
  let id = 1;
  const mod = (module: string, name: string, mapper: Record<string, unknown>, parameters: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    ({ id: id++, module, version: MAKE_VERSIONS[module] ?? 1, parameters, mapper, metadata: { designer: { x: (id - 2) * 300, y: 0, name } }, ...extra });
  let parsedId = 0;
  let setId = 0;
  let approvalId: number | undefined;
  const v = (name: string) => (setId ? `{{${setId}.${name}}}` : `{{${name}}}`);
  // Spec placeholders → Make mapping: trigger/record fields from the webhook bundle (1), draft fields from Parse JSON.
  const mk = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k,
    v.replace(/\{\{\s*(trigger|record)\.([a-z_]+)[^}]*\}\}/gi, '{{1.$2}}').replace(/\{\{\s*draft\.([a-z_]+)\s*\}\}/gi, (_m, f: string) => `{{${parsedId}.${f}}}`)]));
  const flow: Record<string, unknown>[] = [mod('gateway:CustomWebHook', `When: ${spec.trigger.detail}`.slice(0, 100), {}, { hook: null, maxResults: 1 })];
  const writes: Record<string, unknown>[] = [];
  let firstRead: number | undefined;
  for (const s of spec.steps) {
    if (s.kind === 'write') { writes.push(mod('http:ActionSendData', label(s), { url: `https://api.example.invalid/${s.app}/{{1.id}}`, method: 'patch', bodyType: 'raw', contentType: 'application/json', data: JSON.stringify(mk(s.mapping ?? {})) })); continue; }
    if (s.kind === 'draft') {
      const record = spec.never_send_to_ai.length ? 'data.stacklens_ai_input' : 'data';
      flow.push(mod('openai-gpt-3:CreateCompletion', spec.never_send_to_ai.length ? 'Map permitted fields into stacklens_ai_input' : label(s),
        { select: 'chat', model: '', response_format: 'json_object', messages: [{ role: 'user', content: `${draftPrompt(spec, s)}\n\nRecord: {{${firstRead ?? 1}.${record}}}` }] }));
      parsedId = id;
      flow.push(mod('json:ParseJSON', 'Read AI reply', { json: `{{${id - 1}.result}}` }));
      setId = id;
      flow.push(mod('util:SetVariables', 'Prepare update', { scope: 'roundtrip', variables: [{ name: 'shadow', value: 'true' }, ...Object.entries(mk(s.mapping ?? {})).map(([name, value]) => ({ name, value }))] }));
    }
    else if (s.kind === 'approval') {
      approvalId = id;
      flow.push(mod('http:ActionSendData', label(s), { url: '{{APPROVAL_WEBHOOK_URL}}', method: 'post', parseResponse: true, bodyType: 'raw', contentType: 'application/json', data: `{"text":"Approve: ${v('summary')}"}` }));
    }
    else if (s.kind === 'log') continue;
    else { firstRead ??= id; flow.push(mod('http:ActionSendData', label(s), { url: `https://api.example.invalid/${s.app}/{{1.id}}`, method: 'get' })); }
  }
  const log = (n: string) => mod('util:SetVariable2', n, { name: 'run_log', value: v('summary'), scope: 'roundtrip' });
  const liveConditions = [{ a: v('shadow'), o: 'text:equal', b: 'false' }];
  if (approvalId) liveConditions.push({ a: `{{${approvalId}.data.approved}}`, o: 'text:equal', b: 'true' });
  // Router: route 1 logs the draft while shadow mode is on; route 2 writes once it is off. No writes: just log.
  if (!writes.length) flow.push(log('Log draft for review'));
  else flow.push(mod('builtin:BasicRouter', 'Shadow mode?', {}, {}, {
    routes: [
      { flow: [{ ...log('Log draft only (shadow)'), filter: { name: 'Shadow mode on', conditions: [[{ a: v('shadow'), o: 'text:equal', b: 'true' }]] } }] },
      { flow: [...writes.map((w, i) => (i === 0 ? { ...w, filter: { name: 'Ready to write', conditions: [liveConditions] } } : w)), log('Log run')] },
    ],
  }));
  return {
    name: `StackLens: ${spec.title}`.slice(0, 100), flow,
    metadata: { instant: true, version: 1, scenario: { roundtrips: 1, maxErrors: 3, autoCommit: true, autoCommitTriggerLast: true, sequential: true, confidential: false, dataloss: false, dlq: false, freshVariables: false },
      designer: { orphans: [] }, zone: 'us1.make.com' },
  };
}

// ---------- Zapier ----------
export function toZapier(spec: BuildSpec) {
  const lines = [`# Zap: ${spec.title}`, '', 'Before turning it on: in Storage by Zapier set `stacklens_shadow` to `true`. Set it to `false` once the shadow test passes.', '',
    `1. **Trigger — ${spec.trigger.app_name}**: ${spec.trigger.detail}`];
  let n = 2;
  const writes = spec.steps.filter((s) => s.kind === 'write');
  for (const s of spec.steps) {
    if (s.kind === 'write' || s.kind === 'log') continue;
    if (s.kind === 'draft') lines.push(`${n++}. **ChatGPT (OpenAI): Conversation** — ${draftPrompt(spec, s)} ${spec.never_send_to_ai.length ? 'Map only permitted fields into the prompt. ' : ''}Output fields: ${fields(s)}`);
    else if (s.kind === 'approval') lines.push(`${n++}. **Human in the Loop by Zapier: Request approval** — ${s.detail}. Assign to ${spec.approver ?? 'the workflow owner'}.`);
    else lines.push(`${n++}. **${s.app_name}: ${s.action}** — ${s.detail}. ${s.mapping ? `Map: ${fields(s)}` : ''}`.trimEnd());
  }
  if (writes.length) {
    lines.push(`${n++}. **Storage by Zapier: Get value** — key \`stacklens_shadow\``);
    lines.push(`${n++}. **Paths by Zapier**`);
    lines.push(`   - Path A "Shadow mode on" (rule: Storage value \`stacklens_shadow\` is \`true\`): **Storage by Zapier: Set value** — log the draft. Nothing is written.`);
    const approvalRule = spec.pattern === 'approve_then_write' ? ' and the approval step returned Approved' : '';
    lines.push(`   - Path B "Live" (rule: \`stacklens_shadow\` is \`false\`${approvalRule}): ${writes.map((s) => `**${s.app_name}: ${s.action}** — ${s.detail}. Map: ${fields(s)}`).join('; then ')}`);
  } else lines.push(`${n++}. **Storage by Zapier: Set value** — log the draft for review. Nothing is written.`);
  return [...lines, '', guardrailBlock(spec), shadowBlock(spec)].join('\n');
}

// ---------- Instructions the AI assistant runs itself ----------
export function toAssistantInstructions(spec: BuildSpec) {
  const host = HOST_NAME[spec.host as keyof typeof HOST_NAME];
  const ACCESS = {
    connected: (a: string) => `- ${a}: already connected.`,
    connector_available: (a: string) => `- ${a}: use its ${host} connector. If it is not on yet, ask the person to turn it on.`,
    export: (a: string) => `- ${a}: no connection. Work from its exports, scans or photos, and give the person the exact change to make there. If it can email or save a report to an app you can reach, set that up once and read it from there.`,
    none: (a: string) => `- ${a}: no connection. Ask the person for an export, a photo or the details, and give them the exact change to make there.`,
  };
  return [
    `# ${spec.title}`, '', `Instructions for ${host}. Run them in this chat now, or save them as a scheduled task or project.`, '',
    '## Apps', ...(spec.access.length ? spec.access.map((a) => ACCESS[a.status](a.app_name)) : ['- None named. Work from what the person gives you.']), '',
    ...(spec.done_today ? ['## How it is done today', spec.done_today, '', 'Follow this where it differs from the steps below.', ''] : []),
    '## Find the work', `${spec.trigger.detail}. Each run, take the items that are new since the last run.`, '',
    '## For each item', ...spec.steps.map((s) => `${s.n}. ${s.detail}${s.kind === 'draft' ? '. Use only what is in the record; never invent a value' : ''}.`),
    '', 'If an app will not let you make the change, hand the draft to the person instead.', '',
    guardrailBlock(spec),
    `## First, test on ${spec.shadow_test.runs_required} finished items\n${spec.shadow_test.checklist.map((c) => `- [ ] ${c}`).join('\n')}\n\n**Pass:** ${spec.shadow_test.pass_criteria}`,
  ].join('\n').trimEnd() + '\n';
}

// ---------- Codex build prompt ----------
export function toCodexPrompt(spec: BuildSpec) {
  return [
    `# Build: ${spec.title}`, '', 'Build a small service that runs this workflow. TypeScript, one file per step, a run log table, and a SHADOW_MODE flag that defaults to true.', '',
    `## Trigger\n${spec.trigger.app_name}: ${spec.trigger.detail} (\`${spec.trigger.event}\`).`, '',
    ...(spec.done_today ? ['## How it is done today', spec.done_today, ''] : []),
    '## Steps', ...spec.steps.map((s) => `${s.n}. **${s.app_name}: ${s.action}** (${s.kind}) — ${s.detail}${s.mapping ? `. Fields: ${fields(s)}` : ''}`), '',
    guardrailBlock(spec), shadowBlock(spec),
    '\n## Done when\n- Tests cover each step with recorded fixtures.\n- SHADOW_MODE=true writes nothing (asserted in a test).\n- The 10-run shadow test above passes.',
  ].join('\n').trimEnd() + '\n';
}

const fields = (s: SpecStep) => Object.entries(s.mapping ?? {}).map(([k, v]) => `\`${k}\` ← \`${v}\``).join(', ');
const guardrailBlock = (spec: BuildSpec) => `## Guardrail\n${spec.guardrail}\n\n## Rollback\n${spec.rollback}\n`;
const shadowBlock = (spec: BuildSpec) =>
  `## Shadow test (${spec.shadow_test.runs_required} runs within ${spec.shadow_test.time_limit_hours} hours)\n${spec.shadow_test.checklist.map((c) => `- [ ] ${c}`).join('\n')}\n\n**Pass:** ${spec.shadow_test.pass_criteria}`;
