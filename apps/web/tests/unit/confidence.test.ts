import { describe, expect, it } from 'vitest';
import { scoreConfidence, type ConfidenceFacts } from '../../lib/interview/confidence';

const empty: ConfidenceFacts = {
  hasCloudOrBillingScan: false, confirmedOrHighConfTools: 0, userVerifiedStack: false, totalWorkflows: 0, workflowsWith2PlusSignals: 0,
  hasProcessMapOrAutomationScan: false, userConfirmedWorkflows: false, topWorkflows: [], hourlyRateSet: false, highRiskTools: 0,
  highRiskToolsTiered: 0, dataRulesConfirmed: false, primaryHostKnown: false, surfaceLocked: false, firstDominoLocked: false,
};

describe('five-dimension confidence', () => {
  it('starts at zero', () => expect(scoreConfidence(empty)).toEqual({ software: 0, workflows: 0, impact: 0, governance: 0, deployment: 0 }));

  it('software follows 0.4 scan + 0.4 min(1, tools/5) + 0.2 verified', () => {
    expect(scoreConfidence({ ...empty, confirmedOrHighConfTools: 3, userVerifiedStack: true }).software).toBe(0.44);
    expect(scoreConfidence({ ...empty, hasCloudOrBillingScan: true, confirmedOrHighConfTools: 9, userVerifiedStack: true }).software).toBe(1);
  });

  it('workflows follows 0.35 ratio + 0.35 process scan + 0.30 confirmed', () => {
    expect(scoreConfidence({ ...empty, totalWorkflows: 4, workflowsWith2PlusSignals: 2, userConfirmedWorkflows: true }).workflows).toBe(0.48);
  });

  it('impact: 0.40 measured, 0.85 with minutes, pain and rate; discounted without a rate', () => {
    const top = [1, 2, 3].map(() => ({ measuredVolume: true, hasMinutes: false, hasPain: false }));
    expect(scoreConfidence({ ...empty, topWorkflows: top }).impact).toBe(0.4);
    const priced = top.map((t) => ({ ...t, hasMinutes: true, hasPain: true }));
    expect(scoreConfidence({ ...empty, topWorkflows: priced, hourlyRateSet: true }).impact).toBe(0.85);
    expect(scoreConfidence({ ...empty, topWorkflows: priced.map((t) => ({ ...t, measuredVolume: false })) }).impact).toBe(0.6);
  });

  it('governance is 0 passively and 0.90 when tiered and data rules confirmed', () => {
    expect(scoreConfidence({ ...empty, highRiskTools: 3 }).governance).toBe(0);
    expect(scoreConfidence({ ...empty, highRiskTools: 3, highRiskToolsTiered: 3, dataRulesConfirmed: true }).governance).toBe(0.9);
  });

  it('deployment: 0.40 with host, 0.90 with surface and First Domino', () => {
    expect(scoreConfidence({ ...empty, primaryHostKnown: true }).deployment).toBe(0.4);
    expect(scoreConfidence({ ...empty, primaryHostKnown: true, surfaceLocked: true }).deployment).toBe(0.65);
    expect(scoreConfidence({ ...empty, primaryHostKnown: true, surfaceLocked: true, firstDominoLocked: true }).deployment).toBe(0.9);
  });
});
