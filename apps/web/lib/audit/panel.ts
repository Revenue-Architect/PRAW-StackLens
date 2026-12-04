// open_audit_panel: everything the Conversation Panel needs in one read. Never creates or changes anything.
import { and, desc, eq, ne } from 'drizzle-orm';
import { db, schema } from '../db/client';
import type { ConfidenceScores } from '../db/schema';
import { canAdminister, findMembership } from './members';
import { requireRun } from './runs';
import { QUESTION_BUDGET } from '../interview/planner';
import { SCANNABLE_NOW, isConfigured, providerConfig, supportsAdmin, type ProviderGroup } from '../connectors/registry';
import { getProcessMap } from '../process/view';
import { activeWorkflows } from './stack';

type Tab = 'sources' | 'stack' | 'processes' | 'interview' | 'roadmap';
const ZERO: ConfidenceScores = { software: 0, workflows: 0, impact: 0, governance: 0, deployment: 0 };
const KIND: Record<ProviderGroup, 'tools' | 'processes' | 'automations'> = {
  mailbox: 'tools', accounting: 'tools', crm: 'processes', tickets: 'processes', approvals: 'processes', automations: 'automations',
};

export async function panelState(sub: string | undefined, input: { audit_run_id?: string; initial_tab?: Tab }) {
  const initial_tab = input.initial_tab ?? 'sources';
  const empty = { audit_run_id: null, status: 'no_audit' as const, confidence_scores: ZERO, questions_asked: 0, questions_remaining: QUESTION_BUDGET, initial_tab };
  const ctx = sub ? await findMembership(sub) : null;
  if (!ctx) return empty;
  const run = input.audit_run_id ? await requireRun(ctx, input.audit_run_id)
    : (await db().select().from(schema.auditRuns).where(and(eq(schema.auditRuns.workspaceId, ctx.workspaceId), ne(schema.auditRuns.status, 'failed')))
      .orderBy(desc(schema.auditRuns.createdAt)).limit(1))[0];
  if (!run) return empty;

  const admin = canAdminister(ctx.role);
  const [ws] = await db().select().from(schema.workspaces).where(eq(schema.workspaces.id, run.workspaceId));
  const grants = await db().select({ provider: schema.connectorGrants.provider, member: schema.connectorGrants.grantedByMemberId, level: schema.connectorGrants.scanLevel,
    scanned: schema.connectorGrants.lastScannedAt }).from(schema.connectorGrants).where(eq(schema.connectorGrants.workspaceId, run.workspaceId));
  const sources = SCANNABLE_NOW.flatMap((p) => {
    const c = providerConfig(p);
    const levels = (['personal', ...(supportsAdmin(p) && admin ? ['admin'] : [])] as const);
    return levels.map((level) => {
      const g = grants.filter((x) => x.provider === p && x.level === level && (c.reach === 'business' || x.member === ctx.memberId));
      return { provider: p, name: c.name, kind: KIND[c.group], group: c.group, level, reach: c.reach, configured: isConfigured(p) || c.auth === 'api_key',
        connected: g.length > 0, last_scanned_at: g.map((x) => x.scanned?.toISOString()).filter(Boolean).sort().at(-1) ?? null };
    });
  });

  const members = await db().select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.workspaceId, run.workspaceId)).orderBy(schema.workspaceMembers.invitedAt);
  const tools = await db().select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, run.id)).orderBy(desc(schema.discoveredTools.confidence), schema.discoveredTools.displayName);
  const workflows = await activeWorkflows(db(), run.id);
  const turns = await db().select().from(schema.interviewTurns).where(eq(schema.interviewTurns.auditRunId, run.id)).orderBy(schema.interviewTurns.questionNumber);
  const handoffs = await db().select().from(schema.automationHandoffs).where(eq(schema.automationHandoffs.auditRunId, run.id)).orderBy(desc(schema.automationHandoffs.createdAt));
  const process = await getProcessMap(ctx, { audit_run_id: run.id });

  return {
    audit_run_id: run.id, status: run.status, confidence_scores: run.confidenceScores, questions_asked: run.questionsAsked,
    questions_remaining: QUESTION_BUDGET - run.questionsAsked, initial_tab,
    connected_providers: [...new Set(grants.map((g) => g.provider))].sort(),
    discovered_tools_count: tools.filter((t) => t.verificationStatus !== 'abandoned').length, discovered_workflows_count: workflows.length,
    workspace: { name: ws.displayName ?? "Your business", currency: ws.currency, rate_set: ws.defaultHourlyRate !== null },
    me: { role: ctx.role, can_admin: admin },
    members: members.map((m) => ({ name: m.id === ctx.memberId ? 'You' : m.displayName ?? (m.memberSub ? 'Member' : 'Invited'), role: m.role, joined: !!m.joinedAt || m.id === ctx.memberId, department: m.department })),
    sources,
    tools: tools.map((t) => ({ slug: t.canonicalSlug, name: t.displayName, category: t.category, confidence: Number(t.confidence), verification: t.verificationStatus,
      seat_count: t.seatCount, source: t.sourceHost, risk_tier: t.riskTier, members_seen: t.observedMemberIds.length })),
    pending_questions: turns.filter((t) => !t.answeredAt).map((t) => ({ question_number: t.questionNumber, dimension: t.dimension, question_key: t.questionKey,
      question_text: t.questionText, answer_schema: t.inputSchemaJson })),
    process_maps: process.process_maps, automations: process.automations,
    roadmap: run.roadmapJson ?? null,
    handoffs: handoffs.slice(0, 10).map((h) => ({ handoff_id: h.id, workflow_id: h.workflowId, build_target: h.buildTarget, export_format: h.exportFormat, status: h.status,
      shadow_runs_passed: h.shadowRunsPassed, shadow_runs_required: h.shadowRunsRequired })),
  };
}

export function panelText(p: Awaited<ReturnType<typeof panelState>>) {
  if (p.status === 'no_audit') return 'No audit yet. Call start_or_resume_audit to start one.';
  const s = p.confidence_scores;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return [`StackLens audit ${p.audit_run_id} (${p.status}). ${p.questions_asked}/${QUESTION_BUDGET} questions used.`,
    `Software ${pct(s.software)} · Workflows ${pct(s.workflows)} · Impact ${pct(s.impact)} · Governance ${pct(s.governance)} · Surface ${pct(s.deployment)}`,
    `${'tools' in p ? p.discovered_tools_count : 0} tools, ${'tools' in p ? p.discovered_workflows_count : 0} workflows, ${'process_maps' in p ? p.process_maps.length : 0} processes, ${'automations' in p ? p.automations.length : 0} automations.`,
  ].join('\n');
}
