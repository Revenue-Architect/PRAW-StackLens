// Database side of the interview: loads facts, persists scores, issues batches under a row lock, applies answers.
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, schema, type Db } from '../db/client';
import type { ConfidenceScores, Dimension, RiskTier } from '../db/schema';
import { UserFacingError } from '../audit/errors';
import { canAdminister, type MemberContext } from '../audit/members';
import { activeWorkflows, isHighRisk, loadCatalog, recordNamedTool, upsertWorkflow, workflowKey, type CatalogRow } from '../audit/stack';
import { recomputeRun, updateEstimate } from '../cost/model';
import { scoreConfidence, allReady, type ConfidenceFacts } from './confidence';
import { planNextBatch, QUESTION_BUDGET, type IssuedTurn } from './planner';
import { ANSWERS, byKey, type PlannerView, type QuestionKey } from './questions';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Run = typeof schema.auditRuns.$inferSelect;

async function loadState(tx: Tx | Db, run: Run) {
  const catalog = await loadCatalog(tx);
  const bySlug = new Map(catalog.map((c) => [c.slug, c]));
  const tools = await tx.select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, run.id)).orderBy(schema.discoveredTools.createdAt);
  const wfsRaw = await activeWorkflows(tx, run.id);
  const turns = await tx.select().from(schema.interviewTurns).where(eq(schema.interviewTurns.auditRunId, run.id)).orderBy(schema.interviewTurns.questionNumber);
  const estimates = wfsRaw.length
    ? await tx.select().from(schema.workflowCostEstimates).where(inArray(schema.workflowCostEstimates.workflowId, wfsRaw.map((w) => w.id)))
    : [];
  const estBy = new Map(estimates.map((e) => [e.workflowId, e]));
  // Biggest first: the economics questions go to the workflows that cost the most hours (measured volume counts).
  const hoursOf = (w: (typeof wfsRaw)[number]) => Number(estBy.get(w.id)?.monthlyHours ?? (w.weeklyHoursEst !== null ? Number(w.weeklyHoursEst) * 4.33 : -1));
  const workflows = wfsRaw.map((w, i) => ({ w, i })).sort((a, b) => hoursOf(b.w) - hoursOf(a.w) || a.i - b.i).map((x) => x.w);
  const [ws] = await tx.select().from(schema.workspaces).where(eq(schema.workspaces.id, run.workspaceId));
  const [{ maps }] = await tx.select({ maps: sql<number>`count(*)::int` }).from(schema.processMaps).where(eq(schema.processMaps.auditRunId, run.id));
  const [{ autos }] = await tx.select({ autos: sql<number>`count(*)::int` }).from(schema.automationInventory)
    .where(and(eq(schema.automationInventory.auditRunId, run.id), inArray(schema.automationInventory.source, ['api', 'history_upload'])));
  const [{ scans }] = await tx.select({ scans: sql<number>`count(*)::int` }).from(schema.connectorGrants)
    .where(and(eq(schema.connectorGrants.workspaceId, run.workspaceId), sql`${schema.connectorGrants.lastScannedAt} is not null`));

  const answered = new Set(turns.filter((t) => t.answeredAt).map((t) => t.questionKey));
  const liveTools = tools.filter((t) => t.verificationStatus !== 'abandoned');
  const highRisk = liveTools.filter((t) => isHighRisk(bySlug.get(t.canonicalSlug)));
  const deploy = run.deploymentPrefsJson as { host_agent?: string; surface?: string; first_domino_key?: string };
  const top = workflows.slice(0, 3);

  const facts: ConfidenceFacts = {
    hasCloudOrBillingScan: scans > 0 || tools.some((t) => ['cloud_oauth', 'admin_scan', 'chatgpt_export'].includes(t.sourceHost)
      || 'agent_read:connected_app' in t.evidenceSignals || 'agent_read:file' in t.evidenceSignals),
    confirmedOrHighConfTools: liveTools.filter((t) => t.verificationStatus === 'confirmed' || Number(t.confidence) >= 0.75).length,
    userVerifiedStack: answered.has('confirm_stack') || answered.has('missing_tools'),
    totalWorkflows: workflows.length,
    workflowsWith2PlusSignals: workflows.filter((w) => w.signalCount >= 2).length,
    hasProcessMapOrAutomationScan: maps > 0 || autos > 0,
    userConfirmedWorkflows: answered.has('confirm_workflows') || answered.has('biggest_manual_work'),
    topWorkflows: top.map((w) => {
      const e = estBy.get(w.id);
      return {
        measuredVolume: !!e && (e.method === 'measured_volume' || e.method === 'blended'),
        hasMinutes: !!e && (e.minutesSource === 'interview' || e.minutesSource === 'measured'),
        hasPain: w.painScore !== null,
      };
    }),
    hourlyRateSet: ws.defaultHourlyRate !== null,
    highRiskTools: highRisk.length,
    highRiskToolsTiered: highRisk.filter((t) => t.riskTier !== 'review_required').length,
    dataRulesConfirmed: !!(run.governanceRulesJson as { data_rules?: unknown }).data_rules,
    primaryHostKnown: !!deploy.host_agent || answered.has('delivery_surface'),
    surfaceLocked: !!deploy.surface,
    firstDominoLocked: !!deploy.first_domino_key && workflows.some((w) => w.workflowKey === deploy.first_domino_key),
  };

  const view: PlannerView = {
    tools: tools.map((t) => ({
      slug: t.canonicalSlug, name: t.displayName, riskTier: t.riskTier, verification: t.verificationStatus,
      highRisk: isHighRisk(bySlug.get(t.canonicalSlug)),
    })),
    workflows: workflows.map((w) => {
      const m = (estBy.get(w.id)?.inputsJson as { measured?: { runs_30d: number } } | undefined)?.measured;
      return { key: w.workflowKey, title: w.title, hasEconomics: w.painScore !== null && w.weeklyHoursEst !== null && estBy.get(w.id)?.minutesSource === 'interview', ...(m ? { measuredPerMonth: m.runs_30d } : {}) };
    }),
    answeredKeys: answered,
  };
  return { facts, view, turns, workflows, tools, catalog, ws };
}

/** Recomputes and stores the run's confidence scores. */
export async function refreshScores(tx: Tx | Db, run: Run): Promise<ConfidenceScores> {
  const { facts } = await loadState(tx, run);
  const scores = scoreConfidence(facts);
  await tx.update(schema.auditRuns).set({ confidenceScores: scores, updatedAt: new Date() }).where(eq(schema.auditRuns.id, run.id));
  return scores;
}

export type BatchResult = {
  status: 'questions_ready' | 'ready_for_roadmap';
  questions_asked: number;
  questions_remaining: number;
  confidence_scores: ConfidenceScores;
  questions: { question_number: number; dimension: Dimension; question_key: string; question_text: string; answer_schema: Record<string, unknown> }[];
  waiting_on_admin?: boolean;
};

export async function nextBatch(ctx: MemberContext, runId: string, maxQuestions = 3): Promise<BatchResult> {
  return db().transaction(async (tx) => {
    // Row lock: concurrent members can never push questions_asked past the cap.
    const [run] = await tx.select().from(schema.auditRuns)
      .where(and(eq(schema.auditRuns.id, runId), eq(schema.auditRuns.workspaceId, ctx.workspaceId))).for('update');
    if (!run) throw new UserFacingError('Audit not found for your workspace. Call start_or_resume_audit first.', 'not_found');
    const state = await loadState(tx, run);
    const scores = scoreConfidence(state.facts);
    const issued: IssuedTurn[] = state.turns.map((t) => ({ key: t.questionKey, dimension: t.dimension, answered: !!t.answeredAt }));
    const plan = planNextBatch({ scores, questionsAsked: run.questionsAsked, issued, view: state.view, canAdminister: canAdminister(ctx.role), maxQuestions });

    const out = (status: BatchResult['status'], questions: BatchResult['questions'], asked: number, extra: Partial<BatchResult> = {}): BatchResult =>
      ({ status, questions_asked: asked, questions_remaining: QUESTION_BUDGET - asked, confidence_scores: scores, questions, ...extra });

    if (plan.kind === 'ready') {
      await tx.update(schema.auditRuns).set({ confidenceScores: scores, updatedAt: new Date() }).where(eq(schema.auditRuns.id, run.id));
      return out('ready_for_roadmap', [], run.questionsAsked);
    }
    if (plan.kind === 'waiting_on_admin') return out('questions_ready', [], run.questionsAsked, { waiting_on_admin: true });
    if (plan.kind === 'outstanding') {
      const qs = state.turns.filter((t) => plan.keys.includes(t.questionKey)).map((t) => ({
        question_number: t.questionNumber, dimension: t.dimension, question_key: t.questionKey, question_text: t.questionText, answer_schema: t.inputSchemaJson,
      }));
      return out('questions_ready', qs, run.questionsAsked);
    }

    let n = run.questionsAsked;
    const qs: BatchResult['questions'] = [];
    for (const q of plan.questions) {
      if (n >= QUESTION_BUDGET) break;
      n += 1;
      const row = { question_number: n, dimension: q.dimension, question_key: q.key, question_text: q.text(state.view), answer_schema: q.schema(state.view) };
      await tx.insert(schema.interviewTurns).values({
        auditRunId: run.id, questionNumber: n, dimension: q.dimension, questionKey: q.key, questionText: row.question_text, inputSchemaJson: row.answer_schema,
      });
      qs.push(row);
    }
    await tx.update(schema.auditRuns).set({
      questionsAsked: n, confidenceScores: scores, updatedAt: new Date(),
      status: run.status === 'initialized' || run.status === 'scanning' ? 'interviewing' : run.status,
    }).where(eq(schema.auditRuns.id, run.id));
    return out('questions_ready', qs, n);
  });
}

export type SubmitResult = { accepted_count: number; questions_asked: number; questions_remaining: number; confidence_scores: ConfidenceScores; ready_for_roadmap: boolean; rejected: { question_number: number; reason: string }[] };

export async function submitAnswers(ctx: MemberContext, runId: string, answers: { question_number: number; question_key: string; value: unknown }[]): Promise<SubmitResult> {
  return db().transaction(async (tx) => {
    const [run] = await tx.select().from(schema.auditRuns)
      .where(and(eq(schema.auditRuns.id, runId), eq(schema.auditRuns.workspaceId, ctx.workspaceId))).for('update');
    if (!run) throw new UserFacingError('Audit not found for your workspace. Call start_or_resume_audit first.', 'not_found');
    const turns = await tx.select().from(schema.interviewTurns).where(eq(schema.interviewTurns.auditRunId, run.id));
    const catalog = await loadCatalog(tx);
    const rejected: SubmitResult['rejected'] = [];
    let accepted = 0;
    for (const a of answers) {
      // Panel edits (question_number 0): confirming or adding tools and workflows is a correction, not a question.
      if (a.question_number === 0) {
        const key = a.question_key as QuestionKey;
        if (!PANEL_EDITS.includes(key)) { rejected.push({ question_number: 0, reason: `Only ${PANEL_EDITS.join(', ')} can be sent without a question.` }); continue; }
        const parsed = ANSWERS[key].safeParse(a.value);
        if (!parsed.success) { rejected.push({ question_number: 0, reason: parsed.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; ') }); continue; }
        await applyAnswer(tx, ctx, run, catalog, key, parsed.data);
        accepted++;
        continue;
      }
      const turn = turns.find((t) => t.questionNumber === a.question_number);
      if (!turn || turn.questionKey !== a.question_key) { rejected.push({ question_number: a.question_number, reason: 'That question was not asked in this audit. Call get_next_interview_batch.' }); continue; }
      const def = byKey.get(turn.questionKey as QuestionKey)!;
      if (def.adminOnly && !canAdminister(ctx.role)) { rejected.push({ question_number: a.question_number, reason: 'Only the owner or an admin can answer this one.' }); continue; }
      const parsed = ANSWERS[def.key].safeParse(a.value);
      if (!parsed.success) { rejected.push({ question_number: a.question_number, reason: parsed.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; ') }); continue; }
      await applyAnswer(tx, ctx, run, catalog, def.key, parsed.data);
      await tx.update(schema.interviewTurns).set({ answerJson: parsed.data, answeredByMemberId: ctx.memberId, answeredAt: new Date() })
        .where(eq(schema.interviewTurns.id, turn.id));
      accepted++;
    }
    const [fresh] = await tx.select().from(schema.auditRuns).where(eq(schema.auditRuns.id, run.id));
    const scores = await refreshScores(tx, fresh);
    const after = await tx.select().from(schema.interviewTurns).where(eq(schema.interviewTurns.auditRunId, run.id));
    const allAnswered = after.every((t) => t.answeredAt);
    return {
      accepted_count: accepted, questions_asked: fresh.questionsAsked, questions_remaining: QUESTION_BUDGET - fresh.questionsAsked,
      confidence_scores: scores, ready_for_roadmap: allAnswered && (allReady(scores) || fresh.questionsAsked >= QUESTION_BUDGET), rejected,
    };
  });
}

export const PANEL_EDITS: QuestionKey[] = ['confirm_stack', 'missing_tools', 'confirm_workflows'];

const STRICTNESS: Record<RiskTier, number> = { read_only: 3, human_approval: 2, review_required: 1, autonomous_safe: 0 };

async function applyAnswer(tx: Tx, ctx: MemberContext, run: Run, catalog: CatalogRow[], key: QuestionKey, v: any) {
  const base = { auditRunId: run.id, memberId: ctx.memberId };
  const wfByKey = async (k: string) => (await tx.select().from(schema.discoveredWorkflows)
    .where(and(eq(schema.discoveredWorkflows.auditRunId, run.id), eq(schema.discoveredWorkflows.workflowKey, k))))[0];
  const toolSlugs = async (names: string[]) => {
    const out: string[] = [];
    for (const n of names) {
      const r = await recordNamedTool(tx, catalog, n, { ...base, sourceHost: 'interview', confidence: 0.9, verification: 'confirmed' });
      if (r) out.push(r.slug);
    }
    return out;
  };
  const setTools = (slugs: string[], set: Partial<typeof schema.discoveredTools.$inferInsert>) => slugs.length
    ? tx.update(schema.discoveredTools).set({ ...set, updatedAt: new Date() })
      .where(and(eq(schema.discoveredTools.auditRunId, run.id), inArray(schema.discoveredTools.canonicalSlug, slugs)))
    : Promise.resolve();
  const mergeJson = (col: 'governanceRulesJson' | 'deploymentPrefsJson', patch: Record<string, unknown>) =>
    tx.update(schema.auditRuns).set({ [col]: sql`${schema.auditRuns[col]} || ${JSON.stringify(patch)}::jsonb`, updatedAt: new Date() }).where(eq(schema.auditRuns.id, run.id));

  switch (key) {
    case 'confirm_stack':
      await setTools(v.in_use, { verificationStatus: 'confirmed' });
      await setTools(v.abandoned, { verificationStatus: 'abandoned' });
      await toolSlugs(v.missing);
      break;
    case 'missing_tools':
      await toolSlugs(v.tools);
      break;
    case 'seat_counts':
      for (const [slug, n] of Object.entries(v.seats as Record<string, number>)) await setTools([slug], { seatCount: n });
      break;
    case 'confirm_workflows':
      if (v.real.length) await tx.update(schema.discoveredWorkflows).set({
        signalCount: sql`${schema.discoveredWorkflows.signalCount} + 1`, confidence: sql`greatest(${schema.discoveredWorkflows.confidence}, 0.90)`, updatedAt: new Date(),
      }).where(and(eq(schema.discoveredWorkflows.auditRunId, run.id), inArray(schema.discoveredWorkflows.workflowKey, v.real)));
      if (v.not_real.length) await tx.update(schema.discoveredWorkflows).set({ isActive: false, updatedAt: new Date() })
        .where(and(eq(schema.discoveredWorkflows.auditRunId, run.id), inArray(schema.discoveredWorkflows.workflowKey, v.not_real)));
      break;
    case 'biggest_manual_work':
      for (const item of v.items) {
        const tools = await toolSlugs(item.tools);
        await upsertWorkflow(tx, { ...base, key: workflowKey(item.title), title: item.title, trigger: 'Named by the team as top manual work',
          tools, sourceHost: 'interview', confidence: 0.85, evidence: 'interview: biggest manual work', frequency: item.frequency });
      }
      break;
    case 'handoffs':
      for (const item of v.items) {
        const tools = await toolSlugs([item.from_tool, item.to_tool]);
        const title = `Copy ${item.what_moves} from ${item.from_tool} to ${item.to_tool}`;
        await upsertWorkflow(tx, { ...base, key: workflowKey(`handoff ${item.from_tool} ${item.to_tool} ${item.what_moves}`), title,
          trigger: `New or changed ${item.what_moves} in ${item.from_tool}`, tools, sourceHost: 'interview', confidence: 0.85,
          evidence: 'interview: manual hand-off between tools', frequency: item.frequency });
      }
      break;
    case 'workflow_economics':
      for (const item of v.items) {
        const wf = await wfByKey(item.workflow_key);
        if (!wf) continue;
        // Measured workflows only need minutes; runs come from the scan.
        const r = item.runs_per_week;
        const freq = r === undefined ? wf.estimatedFrequency : r >= 5 ? 'daily' : r >= 1 ? 'weekly' : r >= 0.5 ? 'biweekly' : r > 0 ? 'monthly' : 'ad_hoc';
        const patch = { painScore: item.pain, estimatedFrequency: freq, ...(r !== undefined ? { weeklyHoursEst: String(Math.min(999.99, Math.round((r * item.minutes_per_run / 60) * 100) / 100)) } : {}) };
        await tx.update(schema.discoveredWorkflows).set({ ...patch, updatedAt: new Date() }).where(eq(schema.discoveredWorkflows.id, wf.id));
        await updateEstimate(tx, { ...wf, ...patch }, { interview: { runs_per_week: r, minutes_per_run: item.minutes_per_run } });
      }
      break;
    case 'rework':
      for (const item of v.items) {
        const wf = await wfByKey(item.workflow_key);
        if (wf) await updateEstimate(tx, wf, { interview: { rework_hours_month: Math.round(item.fixes_per_month * item.minutes_per_fix / 60 * 100) / 100 } });
      }
      break;
    case 'hourly_rate': {
      await tx.update(schema.workspaces).set({ defaultHourlyRate: v.hourly_rate.toFixed(2), ...(v.currency ? { currency: v.currency.toUpperCase() } : {}) })
        .where(eq(schema.workspaces.id, run.workspaceId));
      await recomputeRun(tx, run.id, run.workspaceId);
      break;
    }
    case 'risk_tiers': {
      for (const [slug, tier] of Object.entries(v.tiers as Record<string, RiskTier>)) await setTools([slug], { riskTier: tier });
      // A workflow is as constrained as its strictest tool.
      const tools = await tx.select().from(schema.discoveredTools).where(eq(schema.discoveredTools.auditRunId, run.id));
      const tierOf = new Map(tools.map((t) => [t.canonicalSlug, t.riskTier]));
      for (const wf of await activeWorkflows(tx, run.id)) {
        const tiers = wf.involvedToolSlugs.map((s) => tierOf.get(s)).filter((t): t is RiskTier => !!t && t !== 'review_required');
        if (!tiers.length) continue;
        const strictest = tiers.sort((a, b) => STRICTNESS[b] - STRICTNESS[a])[0];
        await tx.update(schema.discoveredWorkflows).set({ riskTier: strictest, updatedAt: new Date() }).where(eq(schema.discoveredWorkflows.id, wf.id));
      }
      break;
    }
    case 'data_rules':
      await mergeJson('governanceRulesJson', { data_rules: v });
      break;
    case 'approvers':
      await mergeJson('governanceRulesJson', { approvals: v });
      break;
    case 'delivery_surface':
      await mergeJson('deploymentPrefsJson', { surface: v.surface });
      if (v.surface !== 'inside_existing_tools') await tx.update(schema.workspaces).set({ primaryHost: v.surface }).where(eq(schema.workspaces.id, run.workspaceId));
      break;
    case 'first_domino':
      if (await wfByKey(v.workflow_key)) await mergeJson('deploymentPrefsJson', { first_domino_key: v.workflow_key });
      break;
    case 'success_metric':
      await mergeJson('deploymentPrefsJson', { success_metric: v });
      break;
  }
}

export { loadState };
