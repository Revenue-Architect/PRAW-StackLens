// Turns per-item stage histories into process-map metrics. Pure and deterministic.
// Measures (spec §9): volume per step, median dwell, items stuck (open longer than the step's p90 dwell over 90 days),
// and manual_touch (stage entries made by a person rather than an automation, from history/audit fields).

export type Actor = 'person' | 'automation' | 'unknown';
export type StageVisit = { stage: string; enteredAt: Date; by: Actor };
export type ProcessItem = { id: string; visits: StageVisit[]; closedAt?: Date | null };
export type StageDef = { id: string; name: string; terminal?: boolean; role?: string | null };

export type StepMetrics = {
  position: number; stageId: string; name: string; terminal: boolean;
  entries30d: number; itemsOpen: number | null; itemsStuck: number | null; medianDwellHours: number | null; manualTouch: boolean | null;
  handoffRole: string | null;
  /** How people do this step now, when the host agent described it. */ doneToday?: string;
};
export type MapMetrics = { itemsEntered30d: number; itemsCompleted30d: number; medianCycleHours: number | null; steps: StepMetrics[] };

const H = 3600_000;
const DAY = 24 * H;
/** p90 needs a few observations to mean anything. */
export const MIN_DWELLS_FOR_P90 = 5;

export function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const round2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);

export function measureProcess(stages: StageDef[], items: ProcessItem[], now = new Date()): MapMetrics {
  const t30 = now.getTime() - 30 * DAY;
  const t90 = now.getTime() - 90 * DAY;
  const acc = new Map(stages.map((s) => [s.id, { closed: [] as number[], open: [] as number[], entries30: 0, person: 0, auto: 0 }]));
  const cycles: number[] = [];
  let entered30 = 0, completed30 = 0;

  for (const it of items) {
    const v = [...it.visits].filter((x) => Number.isFinite(x.enteredAt.getTime())).sort((a, b) => a.enteredAt.getTime() - b.enteredAt.getTime());
    if (!v.length) continue;
    if (v[0].enteredAt.getTime() >= t30) entered30++;
    const end = it.closedAt ?? null;
    if (end && end.getTime() >= t30) completed30++;
    if (end && end.getTime() >= t90) cycles.push((end.getTime() - v[0].enteredAt.getTime()) / H);
    for (let i = 0; i < v.length; i++) {
      const a = acc.get(v[i].stage);
      if (!a) continue;
      const enter = v[i].enteredAt.getTime();
      const exit = v[i + 1]?.enteredAt.getTime() ?? null;
      const isTerminal = stages.find((s) => s.id === v[i].stage)?.terminal ?? false;
      if (enter >= t30) a.entries30++;
      if (enter >= t90) { if (v[i].by === 'person') a.person++; else if (v[i].by === 'automation') a.auto++; }
      if (exit !== null) { if (exit >= t90) a.closed.push((exit - enter) / H); }
      else if (!isTerminal && !end) a.open.push((now.getTime() - enter) / H);
    }
  }

  const steps = stages.map((s, position): StepMetrics => {
    const a = acc.get(s.id)!;
    const closed = [...a.closed].sort((x, y) => x - y);
    const p90 = closed.length >= MIN_DWELLS_FOR_P90 ? quantile(closed, 0.9) : null;
    const known = a.person + a.auto;
    return {
      position, stageId: s.id, name: s.name, terminal: !!s.terminal, entries30d: a.entries30,
      itemsOpen: s.terminal ? 0 : a.open.length,
      itemsStuck: s.terminal ? 0 : p90 === null ? null : a.open.filter((d) => d > p90).length,
      medianDwellHours: s.terminal ? null : round2(quantile(closed, 0.5)),
      manualTouch: known ? a.person / known > 0.5 : null,
      handoffRole: s.role ?? null,
    };
  });
  return { itemsEntered30d: entered30, itemsCompleted30d: completed30, medianCycleHours: round2(quantile(cycles.sort((x, y) => x - y), 0.5)), steps };
}

/** Monthly volume through a step, for workflow derivation (≥ 10/month makes a manual step a workflow). */
export const monthlyVolume = (s: StepMetrics) => s.entries30d;
