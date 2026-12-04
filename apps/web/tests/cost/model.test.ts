import { describe, expect, it } from 'vitest';
import { defaultMinutes, estimate, DEFAULTS_VERSION } from '../../lib/cost/model';
import { costBasis } from '../../lib/audit/roadmap';

const team = { rate: 80, source: 'workspace' as const };
const placeholder = { rate: 50, source: 'placeholder' as const };

describe('cost model', () => {
  it('measured volume + interview minutes is blended at 0.9', () => {
    const e = estimate({ measured: { runs_30d: 42, source: 'process_step' }, interview: { minutes_per_run: 9 }, default_key: 'step:crm_pipeline' }, team)!;
    expect(e).toMatchObject({ method: 'blended', runsPerMonth: 42, minutesPerRun: 9, minutesSource: 'interview', monthlyHours: 6.3, monthlyCost: 504, confidence: 0.9 });
  });

  it('measured volume + category default is measured_volume at 0.7, and says which default it used', () => {
    const e = estimate({ measured: { runs_30d: 14, source: 'process_step' }, default_key: 'step:ticket_queue' }, placeholder)!;
    expect(e).toMatchObject({ method: 'measured_volume', minutesPerRun: 12, minutesSource: 'category_default', monthlyHours: 2.8, monthlyCost: 140, confidence: 0.7 });
    expect(e.inputs).toMatchObject({ default_minutes: 12, defaults_version: DEFAULTS_VERSION, rate_is_placeholder: true, runs_source: 'measured:process_step' });
  });

  it('measured runs win over interview runs; interview minutes still count', () => {
    const e = estimate({ measured: { runs_30d: 30, source: 'automation_handoff' }, interview: { runs_per_week: 1, minutes_per_run: 10 } }, team)!;
    expect(e.runsPerMonth).toBe(30);
    expect(e.method).toBe('blended');
  });

  it('self-reported runs and minutes: 0.5; frequency only with default minutes: 0.3', () => {
    expect(estimate({ interview: { runs_per_week: 10, minutes_per_run: 15 } }, team)).toMatchObject({ method: 'self_reported', runsPerMonth: 43.3, monthlyHours: 10.83, monthlyCost: 866, confidence: 0.5 });
    expect(estimate({ frequency: 'weekly', default_key: 'category:accounting' }, team)).toMatchObject({ runsPerMonth: 4.33, minutesPerRun: 10, monthlyHours: 0.72, confidence: 0.3 });
  });

  it('prices fractional minutes before rounding the hours shown', () => {
    const e = estimate({ interview: { runs_per_week: 1, minutes_per_run: 1, rework_hours_month: 0.005 } }, team);
    expect(e).toMatchObject({ monthlyHours: 0.08, monthlyCost: 6.17 });
  });

  it('shows whether rework hours came from an interview or measured failures with an estimated fix time', () => {
    const row = { runsPerMonth: '24', minutesPerRun: '10', hourlyRate: '80', minutesSource: 'interview' as const, failureReworkHoursMonth: '1' };
    const inputsJson = { automation_failures: { failed_runs_30d: 4 }, runs_source: 'measured:automation_handoff', rate_source: 'workspace' };
    expect(costBasis({ ...row, inputsJson }, 'CAD')).toContain('1 h rework (4 failed runs × 15 min estimated)');
    expect(costBasis({ ...row, inputsJson: { ...inputsJson, interview: { rework_hours_month: 1 } } }, 'CAD')).toContain('1 h rework (interview)');
  });

  it('rework: interview answer, else failed automation runs × 15 min', () => {
    const base = { measured: { runs_30d: 10, source: 'automation_handoff' as const }, default_key: 'step:automation_handoff' };
    expect(estimate({ ...base, automation_failures: { failed_runs_30d: 4 } }, team)).toMatchObject({ reworkHoursMonth: 1, monthlyHours: 1.83 });
    expect(estimate({ ...base, automation_failures: { failed_runs_30d: 4 }, interview: { rework_hours_month: 3 } }, team)!.reworkHoursMonth).toBe(3);
  });

  it('nothing to count runs from: no estimate', () => {
    expect(estimate({ frequency: 'ad_hoc' }, team)).toBeNull();
    expect(estimate({ measured: { runs_30d: 0, source: 'process_step' } }, team)).toBeNull();
  });

  it('same inputs always give the same estimate', () => {
    const i = { measured: { runs_30d: 17, source: 'process_step' as const }, interview: { minutes_per_run: 7.5 }, default_key: 'step:approval_chain' };
    expect(JSON.stringify(estimate(i, team))).toBe(JSON.stringify(estimate(structuredClone(i), team)));
  });

  it('default table lookups', () => {
    expect(defaultMinutes('step:approval_chain')).toBe(8);
    expect(defaultMinutes('category:support')).toBe(12);
    expect(defaultMinutes('category:unknown')).toBe(10);
    expect(defaultMinutes(undefined)).toBe(10);
  });
});
