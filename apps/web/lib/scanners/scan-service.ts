// start_connector_scan orchestration. Three client shapes, best first:
//  1. client supports io.modelcontextprotocol/tasks -> CreateTaskResult; the task waits in input_required with a URL
//     per missing provider and resumes by itself when the OAuth callback lands;
//  2. client supports URL elicitation -> multi-round-trip input_required with signed requestState;
//  3. otherwise -> scan what is connected now and return pending_connections with connect URLs.
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { UserFacingError } from '../audit/errors';
import { canAdminister, type MemberContext } from '../audit/members';
import { requireRun } from '../audit/runs';
import { connectUrl, signConnect } from '../connectors/link';
import { isConfigured, providerConfig, SCANNABLE_NOW, type ProviderId } from '../connectors/registry';
import { createTask, TaskError, transitionTask } from '../mcp/tasks';
import { enqueue, registerJobHandler, SCAN_QUEUE } from '../jobs/queue';
import { missingGrants, runConnectorScan, type ScanOutput } from './run';

export type ScanArgs = { audit_run_id: string; providers: string[]; lookback_days?: number; scan_level?: 'personal' | 'admin' };
export const TOOL = 'start_connector_scan';
/** Inline (non-task) scans must answer inside a host's tool-call timeout; they stop early and say so. */
export const INLINE_BUDGET_MS = 40_000;

type Pending = { provider: ProviderId; connect_url: string };
type Plan = { scan: ProviderId[]; pending: Pending[]; warnings: string[]; level: 'personal' | 'admin'; lookbackDays: number };

async function plan(ctx: MemberContext, a: ScanArgs, taskId?: string): Promise<Plan> {
  const level = a.scan_level ?? 'personal';
  if (level === 'admin' && !canAdminister(ctx.role)) throw new UserFacingError('Admin scans read the whole organization, so only the workspace owner or an admin can run them.', 'forbidden');
  const warnings: string[] = [];
  const wanted = [...new Set(a.providers)];
  const scan: ProviderId[] = [];
  for (const p of wanted) {
    if (!(SCANNABLE_NOW as string[]).includes(p)) { warnings.push(`${p} scanning is not available yet; tell StackLens about it in the interview instead.`); continue; }
    if (!isConfigured(p as ProviderId)) { warnings.push(`${providerConfig(p as ProviderId).name} is not set up on this StackLens server yet.`); continue; }
    if (level === 'admin') { warnings.push(`${providerConfig(p as ProviderId).name} organization-wide inventory is not available yet; ran a personal scan instead.`); }
    scan.push(p as ProviderId);
  }
  const effLevel = 'personal' as const; // organization-wide inventories are a separate grant (admin scans)
  const missing = await missingGrants(ctx.workspaceId, ctx.memberId, scan, effLevel);
  const pending = missing.map((p) => ({
    provider: p,
    connect_url: connectUrl(signConnect({ sub: ctx.sub, ws: ctx.workspaceId, mem: ctx.memberId, run: a.audit_run_id, p, lvl: effLevel, task: taskId }), p),
  }));
  return { scan, pending, warnings, level: effLevel, lookbackDays: a.lookback_days ?? 180 };
}

export function scanText(o: ScanOutput & { pending_connections?: Pending[] }) {
  const lines = [o.scanned_providers.length
    ? `Scanned ${o.scanned_providers.join(', ')}: ${o.tools_discovered} tools and ${o.workflows_discovered} workflows found.`
    : 'Nothing scanned yet.'];
  for (const p of o.pending_connections ?? []) lines.push(`Connect ${providerConfig(p.provider).name}: ${p.connect_url}`);
  if (o.pending_connections?.length) lines.push('Open each link, approve read-only access, then call start_connector_scan again.');
  for (const w of o.warnings) lines.push(`Note: ${w}`);
  return lines.join('\n');
}

const urlRequests = (pending: Pending[]) => Object.fromEntries(pending.map((p) => [`connect_${p.provider}`, {
  method: 'elicitation/create',
  params: { mode: 'url', url: p.connect_url, message: `Connect ${providerConfig(p.provider).name} (read-only) so StackLens can find the tools and recurring work it reveals.` },
}]));

/** Plain and MRTR mode: scan connected providers now; report the rest as pending. */
export async function scanNow(ctx: MemberContext, a: ScanArgs) {
  await requireRun(ctx, a.audit_run_id);
  const p = await plan(ctx, a);
  const ready = p.scan.filter((x) => !p.pending.some((y) => y.provider === x));
  const out = await runConnectorScan({ workspaceId: ctx.workspaceId, memberId: ctx.memberId, auditRunId: a.audit_run_id, providers: ready, lookbackDays: p.lookbackDays, level: p.level, deadline: Date.now() + INLINE_BUDGET_MS });
  const data = { ...out, warnings: [...p.warnings, ...out.warnings], pending_connections: p.pending };
  return { data, text: scanText(data), pending: p.pending, inputRequests: urlRequests(p.pending) };
}

/** Task mode: returns the created task; the job (or the OAuth callback) finishes it. */
export async function scanAsTask(ctx: MemberContext, a: ScanArgs) {
  await requireRun(ctx, a.audit_run_id);
  if ((a.scan_level ?? 'personal') === 'admin' && !canAdminister(ctx.role)) await plan(ctx, a); // throws the forbidden error
  const task = await createTask(ctx, a.audit_run_id, TOOL, 'Scanning connected sources');
  const p = await plan(ctx, a, task.taskId);
  const request = { ...a, member: { workspaceId: ctx.workspaceId, memberId: ctx.memberId, sub: ctx.sub, role: ctx.role }, warnings: p.warnings };
  await db().update(schema.mcpTasks).set({ resultPayload: { _scan_request: request } }).where(eq(schema.mcpTasks.taskId, task.taskId));
  if (p.pending.length) {
    const t = await transitionTask(task.taskId, 'input_required', { inputRequests: urlRequests(p.pending), statusMessage: `Waiting for ${p.pending.map((x) => providerConfig(x.provider).name).join(' and ')} to be connected` });
    return t;
  }
  await enqueue(SCAN_QUEUE, { taskId: task.taskId });
  return task;
}

/** Job: runs the scan for a task and completes it with a full tool result. */
export async function runScanTask(taskId: string) {
  const [t] = await db().select().from(schema.mcpTasks).where(eq(schema.mcpTasks.taskId, taskId));
  if (!t || t.status !== 'working') return;
  const req = (t.resultPayload as { _scan_request?: ScanArgs & { member: MemberContext; warnings: string[] } })?._scan_request;
  if (!req) { await transitionTask(taskId, 'failed', { error: { code: -32603, message: 'Scan request missing' } }); return; }
  try {
    const out = await runConnectorScan({ workspaceId: req.member.workspaceId, memberId: req.member.memberId, auditRunId: req.audit_run_id,
      providers: req.providers.filter((p): p is ProviderId => (SCANNABLE_NOW as string[]).includes(p) && isConfigured(p as ProviderId)),
      lookbackDays: req.lookback_days ?? 180, level: 'personal' });
    const data = { ...out, warnings: [...req.warnings, ...out.warnings], pending_connections: [] };
    const [cur] = await db().select({ s: schema.mcpTasks.status }).from(schema.mcpTasks).where(eq(schema.mcpTasks.taskId, taskId));
    if (cur?.s !== 'working') return; // cancelled meanwhile
    await transitionTask(taskId, 'completed', { statusMessage: 'Scan complete', result: { content: [{ type: 'text', text: scanText(data) }], structuredContent: data, resultType: 'complete' } });
  } catch (e) {
    await transitionTask(taskId, 'failed', { error: { code: -32603, message: e instanceof Error ? e.message.slice(0, 300) : 'Scan failed' } });
  }
}
registerJobHandler(SCAN_QUEUE, async (d) => runScanTask(String(d.taskId)));

/** Called after a provider connects: refreshes the waiting task's URLs, or resumes it when nothing is missing. */
export async function resumeAfterConnect(taskId: string | undefined, memberId: string) {
  if (!taskId) return;
  const [t] = await db().select().from(schema.mcpTasks).where(eq(schema.mcpTasks.taskId, taskId));
  if (!t || t.memberId !== memberId || t.status !== 'input_required') return;
  const req = (t.resultPayload as { _scan_request?: ScanArgs & { member: MemberContext } })?._scan_request;
  if (!req) return;
  const wanted = req.providers.filter((p): p is ProviderId => (SCANNABLE_NOW as string[]).includes(p) && isConfigured(p as ProviderId));
  const missing = await missingGrants(t.workspaceId, memberId, wanted, 'personal');
  if (missing.length) {
    const left = Object.fromEntries(Object.entries(t.inputRequests ?? {}).filter(([k]) => missing.some((p) => k === `connect_${p}`)));
    await db().update(schema.mcpTasks).set({ inputRequests: left, updatedAt: new Date() }).where(eq(schema.mcpTasks.taskId, taskId));
    return;
  }
  try {
    await transitionTask(taskId, 'working', { statusMessage: 'All sources connected, scanning' });
  } catch (e) {
    if (e instanceof TaskError) return; // a parallel callback already resumed it
    throw e;
  }
  await enqueue(SCAN_QUEUE, { taskId });
}

// tasks/update with inputResponses: the client says the user finished the URL step. Resume if every grant landed.
import { registerInputResponder } from '../mcp/tasks';
registerInputResponder(TOOL, async (row) => {
  const req = (row.resultPayload as { _scan_request?: ScanArgs })?._scan_request;
  const wanted = (req?.providers ?? []).filter((p): p is ProviderId => (SCANNABLE_NOW as string[]).includes(p) && isConfigured(p as ProviderId));
  const missing = await missingGrants(row.workspaceId, row.memberId, wanted, 'personal');
  if (missing.length) {
    await transitionTask(row.taskId, 'input_required', {
      statusMessage: `Still waiting for ${missing.map((p) => providerConfig(p).name).join(' and ')}`,
      inputRequests: Object.fromEntries(Object.entries(row.inputRequests ?? {}).filter(([k]) => missing.some((p) => k === `connect_${p}`))),
    });
    return;
  }
  await enqueue(SCAN_QUEUE, { taskId: row.taskId });
});
