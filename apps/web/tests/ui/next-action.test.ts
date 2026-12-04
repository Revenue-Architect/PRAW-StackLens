import { describe, expect, it } from 'vitest';
import { nextAction } from '../../ui/audit-panel/Panel';
import type { PanelState, Source } from '../../ui/audit-panel/api';

const emptyAudit: PanelState = {
  audit_run_id: 'audit', status: 'initialized', questions_remaining: 10, questions_asked: 0,
  confidence_scores: { software: 0, workflows: 0, impact: 0, governance: 0, deployment: 0 },
};
const make: Source = {
  provider: 'make', name: 'Make', kind: 'automations', level: 'personal', reach: 'business',
  configured: false, connected: false, last_scanned_at: null,
};

describe('panel next action', () => {
  it('offers the interview when the deployment has no enabled sources', () => {
    expect(nextAction({ ...emptyAudit, sources: [make] })).toMatchObject({ id: 'ask', tab: 'interview' });
    expect(nextAction({ ...emptyAudit, sources: [{ ...make, configured: true }] })).toMatchObject({ id: 'connect', tab: 'sources' });
  });
});
