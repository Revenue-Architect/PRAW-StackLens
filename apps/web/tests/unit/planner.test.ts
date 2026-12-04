import { describe, expect, it } from 'vitest';
import { planNextBatch, slotAllocation, QUESTION_BUDGET, type IssuedTurn } from '../../lib/interview/planner';
import type { PlannerView } from '../../lib/interview/questions';
import type { ConfidenceScores } from '../../lib/db/schema';

const view: PlannerView = {
  tools: [{ slug: 'quickbooks', name: 'QuickBooks', riskTier: 'review_required', highRisk: true, verification: 'unverified' }],
  workflows: [{ key: 'invoices', title: 'Send invoices', hasEconomics: true }],
  answeredKeys: new Set(),
};
const low: ConfidenceScores = { software: 0.2, workflows: 0.1, impact: 0, governance: 0, deployment: 0.4 };

describe('interview planner', () => {
  it('returns 2-3 questions spanning the weakest dimensions', () => {
    const p = planNextBatch({ scores: low, questionsAsked: 0, issued: [], view, canAdminister: true, maxQuestions: 3 });
    expect(p.kind).toBe('new');
    if (p.kind !== 'new') return;
    expect(p.questions).toHaveLength(3);
    expect(new Set(p.questions.map((q) => q.dimension)).size).toBe(3);
    expect(p.questions[0].dimension).toBe('impact');
  });

  it('never plans past the 10-question budget', () => {
    const issued: IssuedTurn[] = Array.from({ length: 9 }, (_, i) => ({ key: `k${i}`, dimension: 'software', answered: true }));
    const p = planNextBatch({ scores: low, questionsAsked: 9, issued, view, canAdminister: true, maxQuestions: 3 });
    expect(p.kind === 'new' && p.questions.length).toBe(1);
    expect(planNextBatch({ scores: low, questionsAsked: QUESTION_BUDGET, issued, view, canAdminister: true, maxQuestions: 3 }))
      .toEqual({ kind: 'ready', reason: 'budget_spent' });
  });

  it('stops early once every dimension is at least 0.80', () => {
    const all: ConfidenceScores = { software: 0.8, workflows: 0.9, impact: 0.85, governance: 0.9, deployment: 0.9 };
    expect(planNextBatch({ scores: all, questionsAsked: 4, issued: [], view, canAdminister: true, maxQuestions: 3 })).toEqual({ kind: 'ready', reason: 'confident' });
  });

  it('rolls unused slots of confident dimensions to the lowest one', () => {
    const s: ConfidenceScores = { software: 0.9, workflows: 0.85, impact: 0.1, governance: 0.5, deployment: 0.6 };
    const slots = slotAllocation(s, []);
    expect(slots.software).toBe(0);
    expect(slots.workflows).toBe(0);
    expect(slots.impact).toBe(6);
    const used: IssuedTurn[] = [{ key: 'confirm_stack', dimension: 'software', answered: true }];
    expect(slotAllocation(s, used).impact).toBe(5);
  });

  it('re-serves unanswered questions before issuing new ones', () => {
    const issued: IssuedTurn[] = [{ key: 'missing_tools', dimension: 'software', answered: false }];
    expect(planNextBatch({ scores: low, questionsAsked: 1, issued, view, canAdminister: false, maxQuestions: 3 }))
      .toEqual({ kind: 'outstanding', keys: ['missing_tools'] });
  });

  it('routes governance and rate questions only to owner/admin', () => {
    const p = planNextBatch({ scores: { ...low, governance: 0, impact: 0.85 }, questionsAsked: 0, issued: [], view, canAdminister: false, maxQuestions: 3 });
    expect(p.kind).toBe('new');
    if (p.kind === 'new') expect(p.questions.every((q) => !q.adminOnly)).toBe(true);
  });
});
