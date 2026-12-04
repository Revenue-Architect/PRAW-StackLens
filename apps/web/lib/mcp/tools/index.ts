// Milestone 2 tools. Definitions (schemas, annotations, _meta) come from docs/MCP-TOOL-CONTRACTS.json.
import { fromJsonSchema, type McpServer } from '@modelcontextprotocol/server';
import { toolContract, toolMeta } from '../contracts';
import { UserFacingError } from '../../audit/errors';
import { canAdminister, createInvite, memberCount, requireMember, resolveMember, type MemberContext } from '../../audit/members';
import { requireRun, startOrResumeRun, visibleConnectorGrants } from '../../audit/runs';
import { SCANNABLE_NOW, isConfigured } from '../../connectors/registry';
import { ingestAgentContext, type AgentContext } from '../../audit/ingest';
import { recordBusinessActivity, type BusinessActivity } from '../../audit/activity';
import { buildRoadmap } from '../../audit/roadmap';
import { nextBatch, refreshScores, submitAnswers } from '../../interview/service';
import { QUESTION_BUDGET } from '../../interview/planner';
import type { ConfidenceScores } from '../../db/schema';
import { db, schema } from '../../db/client';
import { eq, sql } from 'drizzle-orm';

export const M2_TOOLS = [
  'start_or_resume_audit', 'invite_workspace_member', 'ingest_agent_context', 'record_business_activity',
  'get_next_interview_batch', 'submit_interview_answers', 'build_integration_roadmap',
] as const;

type Out = { text: string; data: Record<string, unknown> };
type Handler = (args: any, who: { sub: string }) => Promise<Out>;

const pct = (n: number) => `${Math.round(n * 100)}%`;
const connectLine = (names: string[]) => names.length
  ? `You have your own connection for ${names.join(', ')}. Suggest the user turns it on first if it is off, and read the app yourself. If they would rather not, carry on without it.\n` : '';

export const scoresLine = (s: ConfidenceScores) =>
  `Software ${pct(s.software)} · Workflows ${pct(s.workflows)} · Impact ${pct(s.impact)} · Governance ${pct(s.governance)} · Surface ${pct(s.deployment)}`;

const handlers: Record<(typeof M2_TOOLS)[number], Handler> = {
  async start_or_resume_audit(a, { sub }) {
    const { ctx } = await resolveMember(sub, { inviteToken: a.invite_token, workspaceLabel: a.workspace_label });
    const { run, resumed } = await startOrResumeRun(ctx, { forceNew: a.force_new, scope: a.scope });
    await db().update(schema.auditRuns).set({ deploymentPrefsJson: sql`${schema.auditRuns.deploymentPrefsJson} || ${JSON.stringify({ host_agent: a.host_agent })}::jsonb` })
      .where(eq(schema.auditRuns.id, run.id));
    const scores = await refreshScores(db(), { ...run, deploymentPrefsJson: { ...run.deploymentPrefsJson, host_agent: a.host_agent } });
    const providers = [...new Set((await visibleConnectorGrants(ctx)).map((g) => g.provider))].sort();
    const members = await memberCount(ctx.workspaceId);
    const data = {
      audit_run_id: run.id, resumed, status: run.status, confidence_scores: scores, questions_asked: run.questionsAsked,
      questions_remaining: QUESTION_BUDGET - run.questionsAsked, connected_providers: providers, available_providers: SCANNABLE_NOW.filter(isConfigured), member_role: ctx.role, workspace_members_count: members,
    };
    const next = run.questionsAsked === 0 ? 'Next: call ingest_agent_context with what the user has already told you about this business, its tools and recurring work.'
      : run.status === 'completed' ? 'The roadmap is built. Call build_integration_roadmap to refresh it.' : 'Next: call get_next_interview_batch.';
    return { data, text: `${resumed ? 'Resumed' : 'Started'} audit ${run.id} as ${ctx.role} (${members} member${members === 1 ? '' : 's'}). ${run.questionsAsked}/${QUESTION_BUDGET} questions used.\n${scoresLine(scores)}\n${next}` };
  },

  async invite_workspace_member(a, { sub }) {
    const ctx = await requireMember(sub);
    const inv = await createInvite(ctx, { role: a.role, displayName: a.display_name, department: a.department });
    return {
      data: { invite_url: inv.invite_url, expires_at: inv.expires_at },
      text: `Invite link for ${a.display_name ?? `a new ${a.role}`} (single use, expires ${inv.expires_at.slice(0, 10)}):\n${inv.invite_url}`,
    };
  },

  async ingest_agent_context(a: AgentContext, { sub }) {
    const ctx = await requireMember(sub);
    const r = await ingestAgentContext(ctx, a);
    return {
      data: r,
      text: `Recorded ${r.matched_catalog_tools.length} known tools (${r.matched_catalog_tools.join(', ') || 'none'})`
        + `${r.unmatched_tools.length ? `, ${r.unmatched_tools.length} custom (${r.unmatched_tools.join(', ')})` : ''}`
        + ` and ${r.workflows_inferred} recurring workflows.\n${scoresLine(r.confidence_scores)}\n${connectLine(r.connect_first)}Next: ask which of the user's apps or files you may count work in, then call record_business_activity for each. If none, call get_next_interview_batch.`,
    };
  },

  async record_business_activity(a: BusinessActivity, { sub }) {
    const r = await recordBusinessActivity(await requireMember(sub), a);
    const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
    return {
      data: r,
      text: `Recorded from ${a.source.tool}: ${r.processes_recorded} process${r.processes_recorded === 1 ? '' : 'es'}, ${n(r.workflows_recorded, 'workflow')} and ${n(r.automations_recorded, 'automation')}.\n`
        + `${scoresLine(r.confidence_scores)}\n${connectLine(r.connect_first)}Next: count work in the next app the user agreed to, or call get_next_interview_batch.`,
    };
  },

  async get_next_interview_batch(a, { sub }) {
    const ctx = await requireMember(sub);
    const r = await nextBatch(ctx, a.audit_run_id, a.max_questions ?? 3);
    const { waiting_on_admin, ...data } = r;
    let text: string;
    if (r.status === 'ready_for_roadmap') text = `Interview complete (${r.questions_asked}/${QUESTION_BUDGET} questions). Next: call build_integration_roadmap.`;
    else if (waiting_on_admin) text = 'The remaining questions are for the workspace owner or an admin. Call build_integration_roadmap to see the current roadmap.';
    else text = `Ask these ${r.questions.length} together (${r.questions_asked}/${QUESTION_BUDGET} used), then call submit_interview_answers:\n`
      + r.questions.map((q) => `${q.question_number}. ${q.question_text}`).join('\n');
    return { data, text: `${text}\n${scoresLine(r.confidence_scores)}` };
  },

  async submit_interview_answers(a, { sub }) {
    const ctx = await requireMember(sub);
    const { rejected, ...r } = await submitAnswers(ctx, a.audit_run_id, a.answers);
    const notes = rejected.map((x) => `Question ${x.question_number} not saved: ${x.reason}`).join('\n');
    return {
      data: { ...r, ...(rejected.length ? { rejected } : {}) },
      text: `Saved ${r.accepted_count} answer${r.accepted_count === 1 ? '' : 's'}. ${r.questions_remaining} questions left.${notes ? `\n${notes}` : ''}\n${scoresLine(r.confidence_scores)}\n`
        + (r.ready_for_roadmap ? 'Next: call build_integration_roadmap.' : 'Next: call get_next_interview_batch.'),
    };
  },

  async build_integration_roadmap(a, { sub }) {
    const ctx = await requireMember(sub);
    const r = await buildRoadmap(ctx, a);
    return { data: r, text: r.summary_markdown };
  },
};

export function registerM2Tools(server: McpServer, sub: string | undefined) {
  for (const name of M2_TOOLS) {
    const c = toolContract(name);
    server.registerTool(name, {
      description: c.description,
      inputSchema: fromJsonSchema(c.inputSchema as any),
      outputSchema: fromJsonSchema(c.outputSchema as any),
      annotations: c.annotations,
      _meta: toolMeta(c),
    }, (async (args: unknown) => {
      if (!sub) return { isError: true, content: [{ type: 'text', text: 'Sign in to StackLens first.' }] };
      try {
        const out = await handlers[name](args ?? {}, { sub });
        return { content: [{ type: 'text', text: out.text }], structuredContent: out.data };
      } catch (e) {
        if (e instanceof UserFacingError) return { isError: true, content: [{ type: 'text', text: e.message }] };
        throw e;
      }
    }) as any);
  }
}

export { canAdminister, requireRun };
export type { MemberContext };
