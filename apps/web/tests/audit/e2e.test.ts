// End-to-end text-only audit over real MCP calls: no OAuth connectors, two people, one shared 10-question budget.
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, schema } from '../../lib/db/client';
import { call, mcpClient, newUser } from '../helpers';

type Q = { question_number: number; question_key: string; answer_schema: any };

/** Answers each question the way an owner of a small services business would. */
function answerFor(q: Q, wfKeys: string[]) {
  const enumOf = (path: string[]) => path.reduce((n: any, k) => n?.[k], q.answer_schema)?.enum ?? [];
  switch (q.question_key) {
    case 'confirm_stack': {
      const all: string[] = enumOf(['properties', 'in_use', 'items']);
      return { in_use: all.filter((s) => s !== 'trello'), abandoned: all.includes('trello') ? ['trello'] : [], missing: ['Google Sheets'] };
    }
    case 'missing_tools': return { tools: ['Calendly'] };
    case 'seat_counts': return { seats: Object.fromEntries((q.answer_schema['x-keys'] as string[]).map((k) => [k, 4])) };
    case 'confirm_workflows': return { real: enumOf(['properties', 'real', 'items']), not_real: [] };
    case 'biggest_manual_work': return { items: [{ title: 'Chase unpaid invoices', tools: ['QuickBooks', 'Gmail'], frequency: 'weekly' }] };
    case 'handoffs': return { items: [{ from_tool: 'HubSpot', to_tool: 'QuickBooks', what_moves: 'won deals', frequency: 'daily' }] };
    case 'workflow_economics': {
      const keys: string[] = enumOf(['properties', 'items', 'items', 'properties', 'workflow_key']);
      return { items: keys.slice(0, 3).map((k, i) => ({ workflow_key: k, runs_per_week: 10 - i * 3, minutes_per_run: 20, pain: 5 - i })) };
    }
    case 'hourly_rate': return { hourly_rate: 60, currency: 'USD' };
    case 'rework': return { items: [{ workflow_key: wfKeys[0], fixes_per_month: 4, minutes_per_fix: 30 }] };
    case 'risk_tiers': {
      const keys = q.answer_schema['x-keys'] as string[];
      return { tiers: Object.fromEntries(keys.map((k) => [k, k === 'quickbooks' ? 'read_only' : 'human_approval'])) };
    }
    case 'data_rules': return { handles_personal_data: true, regulations: ['pipeda'], never_send_to_ai: ['bank account numbers'] };
    case 'approvers': return { approver: 'Owner', approval_needed_for: ['payments', 'customer_messages'] };
    case 'delivery_surface': return { surface: 'chatgpt' };
    case 'first_domino': return { workflow_key: enumOf(['properties', 'workflow_key'])[0] };
    case 'success_metric': return { metric: 'hours_saved', target: '10 hours a month' };
  }
  throw new Error(`no answer for ${q.question_key}`);
}

async function wfKeys(runId: string) {
  return (await db().select({ k: schema.discoveredWorkflows.workflowKey }).from(schema.discoveredWorkflows)
    .where(eq(schema.discoveredWorkflows.auditRunId, runId))).map((r) => r.k);
}

describe('text-only business audit', () => {
  it('runs start -> ingest -> invite -> interview (shared 10 cap) -> roadmap', async () => {
    const owner = await newUser('owner');
    const oc = await mcpClient(owner.token);

    const start = await call(oc, 'start_or_resume_audit', { host_agent: 'chatgpt', workspace_label: 'Maple Plumbing' });
    const s = start.structuredContent;
    expect(s).toMatchObject({ resumed: false, member_role: 'owner', questions_remaining: 10, workspace_members_count: 1 });
    expect(s.confidence_scores.deployment).toBe(0.4);
    const runId: string = s.audit_run_id;
    expect(start.content[0].text).toContain('ingest_agent_context');

    const ing = await call(oc, 'ingest_agent_context', {
      audit_run_id: runId, role_summary: 'Owner-operator of a 12-person plumbing company', business_model: 'Residential service calls',
      known_tools: ['QBO', 'HubSpot', 'Gmail', 'Trello', 'Acme Field Notes'], active_connected_apps: ['Google Drive', 'Slack'],
      recurring_prompts: ['Draft a follow-up email for unpaid QuickBooks invoices', 'Summarize new HubSpot leads for the morning huddle'],
      stated_constraints: ['Never email customers without my approval'],
    });
    expect(ing.structuredContent.matched_catalog_tools).toEqual(expect.arrayContaining(['quickbooks', 'hubspot', 'google_workspace', 'slack']));
    expect(ing.structuredContent.unmatched_tools).toContain('Acme Field Notes');
    expect(ing.structuredContent.workflows_inferred).toBe(2);

    // A teammate joins with a single-use invite.
    const inv = await call(oc, 'invite_workspace_member', { role: 'member', display_name: 'Sam', department: 'Dispatch' });
    const token = new URL(inv.structuredContent.invite_url).searchParams.get('token')!;
    const mate = await newUser('sam');
    const mc = await mcpClient(mate.token);
    const joined = await call(mc, 'start_or_resume_audit', { host_agent: 'chatgpt', invite_token: token });
    expect(joined.structuredContent).toMatchObject({ audit_run_id: runId, resumed: true, member_role: 'member', workspace_members_count: 2 });
    const reuse = await newUser('late');
    const lc = await mcpClient(reuse.token);
    const reused: any = await lc.callTool({ name: 'start_or_resume_audit', arguments: { host_agent: 'chatgpt', invite_token: token } });
    expect(reused.isError).toBe(true);

    // Members cannot invite or force a new audit.
    const memberInvite: any = await mc.callTool({ name: 'invite_workspace_member', arguments: { role: 'admin' } });
    expect(memberInvite.isError).toBe(true);
    expect(memberInvite.content[0].text).toMatch(/owner or an admin/);
    const memberForce: any = await mc.callTool({ name: 'start_or_resume_audit', arguments: { host_agent: 'chatgpt', force_new: true } });
    expect(memberForce.isError).toBe(true);

    // Interview: members and owner take turns until the planner says ready. The budget is shared.
    let turnOwner = false;
    const numbers = new Set<number>();
    let rounds = 0;
    let memberSawAdminQuestion = false;
    for (;;) {
      if (++rounds > 20) throw new Error('interview did not finish');
      const client = turnOwner ? oc : mc;
      const b = (await call(client, 'get_next_interview_batch', { audit_run_id: runId, max_questions: 3 })).structuredContent;
      expect(b.questions_asked).toBeLessThanOrEqual(10);
      expect(b.questions_asked + b.questions_remaining).toBe(10);
      if (b.status === 'ready_for_roadmap') break;
      if (!b.questions.length) { turnOwner = true; continue; }
      expect(b.questions.length).toBeLessThanOrEqual(3);
      if (b.questions_remaining >= 0 && b.questions.length < 2) expect(b.questions_asked).toBeGreaterThanOrEqual(9);
      if (!turnOwner && b.questions.some((q: any) => ['hourly_rate', 'risk_tiers', 'data_rules', 'approvers'].includes(q.question_key))) memberSawAdminQuestion = true;
      const keys = await wfKeys(runId);
      const answers = b.questions.map((q: Q) => { numbers.add(q.question_number); return { question_number: q.question_number, question_key: q.question_key, value: answerFor(q, keys) }; });
      if (process.env.SL_DEBUG) console.log(turnOwner ? 'OWNER' : 'MEMBER', b.questions.map((q: any) => `${q.question_number}:${q.question_key}`).join(' '), JSON.stringify(b.confidence_scores));
      const sub = (await call(client, 'submit_interview_answers', { audit_run_id: runId, answers })).structuredContent;
      expect(sub.accepted_count).toBe(answers.length);
      turnOwner = !turnOwner;
    }
    expect(memberSawAdminQuestion).toBe(false);
    const [run] = await db().select().from(schema.auditRuns).where(eq(schema.auditRuns.id, runId));
    expect(run.questionsAsked).toBeLessThanOrEqual(10);
    expect([...numbers].sort((a, b) => a - b)).toEqual(Array.from({ length: run.questionsAsked }, (_, i) => i + 1));
    const turns = await db().select().from(schema.interviewTurns).where(eq(schema.interviewTurns.auditRunId, runId));
    expect(turns.length).toBe(run.questionsAsked);
    expect(new Set(turns.map((t) => t.answeredByMemberId)).size).toBe(2); // both people contributed

    // Asking again after the cap issues nothing new.
    const again = (await call(mc, 'get_next_interview_batch', { audit_run_id: runId })).structuredContent;
    expect(again.status).toBe('ready_for_roadmap');
    expect(again.questions_asked).toBe(run.questionsAsked);

    const rm = await call(oc, 'build_integration_roadmap', { audit_run_id: runId });
    const r = rm.structuredContent;
    if (process.env.SL_DEBUG) console.log(rm.content[0].text, JSON.stringify(r.first_domino, null, 1).slice(0, 1500));
    expect(r.first_domino.title).toBeTruthy();
    expect(r.first_domino.monthly_cost).toBeGreaterThan(0);
    expect(r.workflow_costs.length).toBeGreaterThan(0);
    for (const c of r.workflow_costs) expect(c).toMatchObject({ method: 'self_reported', currency: 'USD' });
    expect(rm.content[0].text).toContain('# StackLens integration roadmap');
    expect(rm.content[0].text).toContain('First Domino');

    // Governance override: anything touching QuickBooks (marked read_only) is draft-and-review with no writes.
    const all = [...r.ready_today, ...r.orchestrated, ...r.custom_or_local_agent];
    const qbo = all.filter((i: any) => i.tools.some((t: any) => t.slug === 'quickbooks'));
    expect(qbo.length).toBeGreaterThan(0);
    for (const i of qbo) {
      expect(i.pattern).toBe('draft_and_review');
      expect(i.allowed_actions.filter((a: string) => a.startsWith('quickbooks.')).every((a: string) => !/create|update|send|delete|record_payment/.test(a))).toBe(true);
    }
    // The dropped tool is out of the plan.
    expect(all.some((i: any) => i.tools.some((t: any) => t.slug === 'trello'))).toBe(false);

    // Same inputs, same ranking.
    const r2 = (await call(oc, 'build_integration_roadmap', { audit_run_id: runId })).structuredContent;
    expect(r2.ready_today.map((i: any) => [i.workflow_key, i.roi_score])).toEqual(r.ready_today.map((i: any) => [i.workflow_key, i.roi_score]));
    const [done] = await db().select().from(schema.auditRuns).where(eq(schema.auditRuns.id, runId));
    expect(done.status).toBe('completed');
  });

  it('never exceeds 10 questions when members request batches concurrently', async () => {
    const owner = await newUser('owner');
    const oc = await mcpClient(owner.token);
    const runId = (await call(oc, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    await call(oc, 'ingest_agent_context', { audit_run_id: runId, role_summary: 'Agency owner', known_tools: ['HubSpot', 'Xero', 'Slack'], recurring_prompts: ['Weekly client report from HubSpot'] });
    // Answer everything as fast as possible from several parallel loops.
    const loop = async () => {
      for (let i = 0; i < 8; i++) {
        const b = (await call(oc, 'get_next_interview_batch', { audit_run_id: runId })).structuredContent;
        if (b.status === 'ready_for_roadmap') return;
        const keys = await wfKeys(runId);
        await oc.callTool({ name: 'submit_interview_answers', arguments: { audit_run_id: runId, answers: b.questions.map((q: Q) => ({ question_number: q.question_number, question_key: q.question_key, value: answerFor(q, keys) })) } });
      }
    };
    await Promise.all([loop(), loop(), loop()]);
    const [run] = await db().select().from(schema.auditRuns).where(eq(schema.auditRuns.id, runId));
    expect(run.questionsAsked).toBeLessThanOrEqual(10);
    const turns = await db().select().from(schema.interviewTurns).where(eq(schema.interviewTurns.auditRunId, runId));
    expect(turns.length).toBe(run.questionsAsked);
  });

  it('rejects answers to questions that were never asked or are admin-only', async () => {
    const owner = await newUser('owner');
    const oc = await mcpClient(owner.token);
    const runId = (await call(oc, 'start_or_resume_audit', { host_agent: 'chatgpt' })).structuredContent.audit_run_id;
    const r = (await call(oc, 'submit_interview_answers', { audit_run_id: runId, answers: [{ question_number: 1, question_key: 'hourly_rate', value: { hourly_rate: 80 } }] })).structuredContent;
    expect(r.accepted_count).toBe(0);
    expect(r.rejected[0].reason).toMatch(/not asked/);
    const stranger = await newUser('stranger');
    const sc = await mcpClient(stranger.token);
    await call(sc, 'start_or_resume_audit', { host_agent: 'chatgpt' });
    const leak: any = await sc.callTool({ name: 'get_next_interview_batch', arguments: { audit_run_id: runId } });
    expect(leak.isError).toBe(true);
  });
});
