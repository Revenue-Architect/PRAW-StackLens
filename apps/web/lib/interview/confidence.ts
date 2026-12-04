// Five-dimension audit confidence (docs/ARCHITECTURE-SPEC.md Section 5). Pure: facts in, scores out.
import type { ConfidenceScores, Dimension } from '../db/schema';

export const DIMENSIONS: Dimension[] = ['software', 'workflows', 'impact', 'governance', 'deployment'];
export const READY = 0.8;

export type ConfidenceFacts = {
  hasCloudOrBillingScan: boolean;
  confirmedOrHighConfTools: number;
  userVerifiedStack: boolean;
  totalWorkflows: number;
  workflowsWith2PlusSignals: number;
  hasProcessMapOrAutomationScan: boolean;
  userConfirmedWorkflows: boolean;
  /** Top 3 workflows by weekly hours (or all, if fewer than 3). */
  topWorkflows: { measuredVolume: boolean; hasMinutes: boolean; hasPain: boolean }[];
  hourlyRateSet: boolean;
  highRiskTools: number;
  highRiskToolsTiered: number;
  dataRulesConfirmed: boolean;
  primaryHostKnown: boolean;
  surfaceLocked: boolean;
  firstDominoLocked: boolean;
};

const r2 = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 100) / 100;

export function scoreConfidence(f: ConfidenceFacts): ConfidenceScores {
  const software = 0.4 * (f.hasCloudOrBillingScan ? 1 : 0) + 0.4 * Math.min(1, f.confirmedOrHighConfTools / 5) + 0.2 * (f.userVerifiedStack ? 1 : 0);

  const workflows = 0.35 * (f.workflowsWith2PlusSignals / Math.max(1, f.totalWorkflows))
    + 0.35 * (f.hasProcessMapOrAutomationScan ? 1 : 0) + 0.3 * (f.userConfirmedWorkflows ? 1 : 0);

  // 0.40 once the top workflows have measured volume; 0.85 once they also carry minutes and pain and a rate is set.
  // Without a scan, interview answers earn the same 0.85 in proportion to how many top workflows are priced,
  // discounted 30% until the hourly rate is known (costs would rest on the placeholder rate).
  let impact = 0;
  const top = f.topWorkflows;
  if (top.length) {
    const measured = top.every((w) => w.measuredVolume);
    const pricedShare = top.filter((w) => w.hasMinutes && w.hasPain).length / top.length;
    impact = Math.max(measured ? 0.4 : 0, 0.85 * pricedShare * (f.hourlyRateSet ? 1 : 0.7));
  }

  // 0 passively; 0.90 once every high-risk tool has an explicit tier and data rules are confirmed.
  const tieredShare = f.highRiskTools === 0 ? (f.dataRulesConfirmed ? 1 : 0) : f.highRiskToolsTiered / f.highRiskTools;
  const governance = 0.9 * (0.5 * tieredShare + 0.5 * (f.dataRulesConfirmed ? 1 : 0));

  const locked = (f.surfaceLocked ? 1 : 0) + (f.firstDominoLocked ? 1 : 0);
  const deployment = !f.primaryHostKnown ? 0.25 * locked : [0.4, 0.65, 0.9][locked];

  return { software: r2(software), workflows: r2(workflows), impact: r2(impact), governance: r2(governance), deployment: r2(deployment) };
}

export const allReady = (s: ConfidenceScores) => DIMENSIONS.every((d) => s[d] >= READY);
