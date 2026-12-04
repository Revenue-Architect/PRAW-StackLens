// ingest_agent_context: what the host agent already knows, so nobody repeats it in the interview.
import { eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/client';
import type { MemberContext } from './members';
import { requireRun } from './runs';
import { assistantConnections, loadCatalog, matcherFor, recordNamedTool, upsertWorkflow, workflowKey } from './stack';
import { refreshScores } from '../interview/service';

export type AgentContext = {
  audit_run_id: string;
  role_summary: string;
  business_model?: string;
  known_tools: string[];
  recurring_prompts?: string[];
  active_connected_apps?: string[];
  stated_constraints?: string[];
};

// Confidence for tools the agent only remembers vs. apps actually connected in the host.
export const MEMORY_TOOL_CONFIDENCE = 0.55;
export const CONNECTED_APP_CONFIDENCE = 0.75;
export const PROMPT_WORKFLOW_CONFIDENCE = 0.5;

export async function ingestAgentContext(ctx: MemberContext, input: AgentContext) {
  const run = await requireRun(ctx, input.audit_run_id);
  return db().transaction(async (tx) => {
    const catalog = await loadCatalog(tx);
    const matcher = matcherFor(catalog);
    const base = { auditRunId: run.id, memberId: ctx.memberId, sourceHost: 'chatgpt' as const };
    const matched = new Set<string>();
    const unmatched: string[] = [];

    const record = async (name: string, confidence: number, evidence: Record<string, unknown>) => {
      const r = await recordNamedTool(tx, catalog, name, { ...base, confidence, evidence });
      if (!r) return;
      if (r.matched) matched.add(r.slug); else if (!unmatched.includes(name.trim())) unmatched.push(name.trim());
    };
    for (const t of dedupe(input.known_tools)) await record(t, MEMORY_TOOL_CONFIDENCE, { host_memory: true });
    for (const t of dedupe(input.active_connected_apps ?? [])) await record(t, CONNECTED_APP_CONFIDENCE, { host_connected_app: true });

    let workflows = 0;
    for (const prompt of dedupe(input.recurring_prompts ?? [])) {
      const tools = matcher.findIn(prompt).map((c) => c.slug);
      for (const slug of tools) {
        matched.add(slug);
        const c = catalog.find((x) => x.slug === slug)!;
        await recordNamedTool(tx, catalog, c.name, { ...base, confidence: MEMORY_TOOL_CONFIDENCE, evidence: { named_in_recurring_prompt: true } });
      }
      const title = prompt.trim().replace(/\s+/g, ' ').slice(0, 120);
      await upsertWorkflow(tx, {
        ...base, key: workflowKey(title), title, trigger: 'Recurring request to the AI assistant', tools,
        confidence: PROMPT_WORKFLOW_CONFIDENCE, evidence: 'host memory: recurring prompt',
      });
      workflows++;
    }

    await tx.update(schema.auditRuns).set({
      agentContextJson: sql`${schema.auditRuns.agentContextJson} || ${JSON.stringify({
        [ctx.memberId]: { role_summary: input.role_summary, business_model: input.business_model ?? null, ingested_at: new Date().toISOString() },
      })}::jsonb`,
      governanceRulesJson: input.stated_constraints?.length
        ? sql`${schema.auditRuns.governanceRulesJson} || jsonb_build_object('stated_constraints',
            coalesce(${schema.auditRuns.governanceRulesJson}->'stated_constraints', '[]'::jsonb) || ${JSON.stringify(input.stated_constraints)}::jsonb)`
        : schema.auditRuns.governanceRulesJson,
      updatedAt: new Date(),
    }).where(eq(schema.auditRuns.id, run.id));

    const [fresh] = await tx.select().from(schema.auditRuns).where(eq(schema.auditRuns.id, run.id));
    const scores = await refreshScores(tx, fresh);
    const connect_first = await assistantConnections(tx, run.id, catalog, (run.deploymentPrefsJson as { host_agent?: string }).host_agent, matched);
    return { matched_catalog_tools: [...matched].sort(), unmatched_tools: unmatched, connect_first, workflows_inferred: workflows, confidence_scores: scores };
  });
}

const dedupe = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
