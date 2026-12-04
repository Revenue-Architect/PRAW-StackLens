// get_process_map: the run's pipelines, queues, approval chains and boards, plus automations (erroring first).
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client';
import type { MemberContext } from '../audit/members';
import { requireRun } from '../audit/runs';

type Kind = 'crm_pipeline' | 'ticket_queue' | 'approval_chain' | 'project_board' | 'automation';
const STATUS_ORDER = { erroring: 0, paused: 1, unknown: 2, active: 3 } as const;
const num = (v: string | null) => (v === null ? null : Number(v));

export async function getProcessMap(ctx: MemberContext, input: { audit_run_id: string; kind?: Kind }) {
  const run = await requireRun(ctx, input.audit_run_id);
  const wantMaps = input.kind !== 'automation';
  const wantAutos = !input.kind || input.kind === 'automation';
  const maps = wantMaps ? await db().select().from(schema.processMaps)
    .where(input.kind ? and(eq(schema.processMaps.auditRunId, run.id), eq(schema.processMaps.kind, input.kind as Exclude<Kind, 'automation'>)) : eq(schema.processMaps.auditRunId, run.id))
    .orderBy(schema.processMaps.kind, schema.processMaps.name) : [];
  const steps = maps.length ? await db().select().from(schema.processSteps).where(inArray(schema.processSteps.processMapId, maps.map((m) => m.id))) : [];
  const autos = wantAutos ? await db().select().from(schema.automationInventory).where(eq(schema.automationInventory.auditRunId, run.id)) : [];

  const process_maps = maps.map((m) => ({
    id: m.id, kind: m.kind, name: m.name, source_tool_slug: m.sourceToolSlug, items_entered_30d: m.itemsEntered30d,
    items_completed_30d: m.itemsCompleted30d, median_cycle_hours: num(m.medianCycleHours),
    steps: steps.filter((s) => s.processMapId === m.id).sort((a, b) => a.position - b.position).map((s) => ({
      position: s.position, name: s.name, items_open: s.itemsOpen, items_stuck: s.itemsStuck, median_dwell_hours: num(s.medianDwellHours),
      manual_touch: s.manualTouch, handoff_role: s.handoffRole,
    })),
  }));
  const automations = autos.map((a) => ({
    id: a.id, platform_slug: a.platformSlug, name: a.name, status: a.status, runs_30d: a.runs30d, failed_runs_30d: a.failedRuns30d,
    trigger_tool_slug: a.triggerToolSlug, action_tool_slugs: a.actionToolSlugs, last_run_at: a.lastRunAt?.toISOString() ?? null, source: a.source,
  })).sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (b.failed_runs_30d ?? 0) - (a.failed_runs_30d ?? 0) || a.name.localeCompare(b.name));

  return { audit_run_id: run.id, process_maps, automations, summary_markdown: processMarkdown(process_maps, automations) };
}

type MapOut = { kind: string; name: string; source_tool_slug: string; items_entered_30d: number | null; median_cycle_hours: number | null;
  steps: { position: number; name: string; items_open: number | null; items_stuck: number | null; median_dwell_hours: number | null; manual_touch: boolean | null }[] };
type AutoOut = { name: string; platform_slug: string; status: string; runs_30d: number | null; failed_runs_30d: number | null };

const toolLabel = (slug: string) => slug.replace(/^custom:/, '').replace(/_/g, ' ');

export function processMarkdown(maps: MapOut[], autos: AutoOut[]) {
  if (!maps.length && !autos.length) return 'No processes found yet. Count the work in the apps this business uses and send it with record_business_activity.';
  const out: string[] = ['# Processes'];
  for (const m of maps) {
    out.push(`\n## ${m.name} (${m.kind.replace(/_/g, ' ')}, ${toolLabel(m.source_tool_slug)})`);
    out.push(`${m.items_entered_30d ?? 0} in last 30 days${m.median_cycle_hours !== null ? `, median ${m.median_cycle_hours} h end to end` : ''}.`);
    for (const s of m.steps) {
      const bits = [s.items_open !== null ? `${s.items_open} open` : '', s.items_stuck ? `**${s.items_stuck} stuck**` : '',
        s.median_dwell_hours !== null ? `${s.median_dwell_hours} h typical` : '', s.manual_touch ? 'moved by people' : s.manual_touch === false ? 'automated' : ''].filter(Boolean);
      out.push(`${s.position + 1}. ${s.name}${bits.length ? ` — ${bits.join(', ')}` : ''}`);
    }
  }
  if (autos.length) {
    out.push('\n## Automations');
    for (const a of autos) out.push(`- ${a.status === 'erroring' || a.status === 'paused' ? `**${a.status}** ` : ''}${a.name} (${toolLabel(a.platform_slug)})${a.runs_30d !== null ? ` — ${a.runs_30d} runs, ${a.failed_runs_30d ?? 0} failed in 30 days` : ''}`);
  }
  return out.join('\n');
}
