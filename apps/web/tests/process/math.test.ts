import { describe, expect, it } from 'vitest';
import { measureProcess, quantile, type ProcessItem } from '../../lib/process/math';

const now = new Date('2026-12-01T00:00:00Z');
const at = (daysAgo: number, hours = 0) => new Date(now.getTime() - daysAgo * 86400000 + hours * 3600000);
const STAGES = [{ id: 'a', name: 'Lead' }, { id: 'b', name: 'Proposal' }, { id: 'won', name: 'Won', terminal: true }];

describe('process metrics', () => {
  it('quantiles interpolate', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([0, 10], 0.9)).toBe(9);
    expect(quantile([], 0.5)).toBeNull();
  });

  it('measures volume, dwell, stuck items and who moves work', () => {
    const items: ProcessItem[] = [];
    // 12 items moved Lead -> Proposal by people after 10 h, then won by a workflow 20 h later.
    for (let i = 0; i < 12; i++) items.push({ id: `d${i}`, closedAt: at(10 - i * 0.5, 30), visits: [
      { stage: 'a', enteredAt: at(10 - i * 0.5), by: 'person' },
      { stage: 'b', enteredAt: at(10 - i * 0.5, 10), by: 'person' },
      { stage: 'won', enteredAt: at(10 - i * 0.5, 30), by: 'automation' },
    ] });
    // 3 still sitting in Lead for 5 days (well over the 10 h p90), 1 entered an hour ago.
    for (let i = 0; i < 3; i++) items.push({ id: `s${i}`, visits: [{ stage: 'a', enteredAt: at(5), by: 'person' }] });
    items.push({ id: 'fresh', visits: [{ stage: 'a', enteredAt: at(0, -1), by: 'automation' }] });
    // One very old item outside 90 days is ignored for dwell, volume and actors.
    items.push({ id: 'old', closedAt: at(200), visits: [{ stage: 'a', enteredAt: at(201), by: 'automation' }, { stage: 'b', enteredAt: at(200, -1), by: 'automation' }] });

    const m = measureProcess(STAGES, items, now);
    expect(m.itemsEntered30d).toBe(16);
    expect(m.itemsCompleted30d).toBe(12);
    expect(m.medianCycleHours).toBe(30);
    const [lead, proposal, won] = m.steps;
    expect(lead).toMatchObject({ entries30d: 16, itemsOpen: 4, itemsStuck: 3, medianDwellHours: 10, manualTouch: true });
    expect(proposal).toMatchObject({ entries30d: 12, itemsOpen: 0, itemsStuck: 0, medianDwellHours: 20, manualTouch: true });
    expect(won).toMatchObject({ terminal: true, itemsOpen: 0, manualTouch: false, medianDwellHours: null });
  });

  it('reports stuck as unknown when there are too few finished items to know a p90', () => {
    const m = measureProcess(STAGES, [{ id: 'x', visits: [{ stage: 'a', enteredAt: at(3), by: 'unknown' }] }], now);
    expect(m.steps[0]).toMatchObject({ itemsOpen: 1, itemsStuck: null, manualTouch: null });
  });
});
