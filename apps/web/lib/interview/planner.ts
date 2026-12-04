// Chooses the next 2-3 questions. Pure, so the cap and rollover rules are unit-testable.
import type { ConfidenceScores, Dimension } from '../db/schema';
import { DIMENSIONS, READY, allReady } from './confidence';
import { BANK, type PlannerView, type QuestionDef } from './questions';

export const QUESTION_BUDGET = 10;
export const BASE_SLOTS_PER_DIMENSION = 2;

export type IssuedTurn = { key: string; dimension: Dimension; answered: boolean };

export type PlanInput = {
  scores: ConfidenceScores;
  questionsAsked: number;
  issued: IssuedTurn[];
  view: PlannerView;
  canAdminister: boolean;
  maxQuestions: number; // 2..3
};

export type Plan =
  | { kind: 'ready'; reason: 'confident' | 'budget_spent' | 'no_questions_left' }
  | { kind: 'outstanding'; keys: string[] }
  | { kind: 'new'; questions: QuestionDef[] }
  | { kind: 'waiting_on_admin' };

/** Slots per dimension: 2 each; slots of dimensions already >= 0.80 go to the lowest-scoring dimension. */
export function slotAllocation(scores: ConfidenceScores, issued: IssuedTurn[]): Record<Dimension, number> {
  const used = (d: Dimension) => issued.filter((t) => t.dimension === d).length;
  const slots = Object.fromEntries(DIMENSIONS.map((d) => [d, BASE_SLOTS_PER_DIMENSION])) as Record<Dimension, number>;
  const open = DIMENSIONS.filter((d) => scores[d] < READY);
  if (!open.length) return slots;
  const lowest = [...open].sort((a, b) => scores[a] - scores[b] || DIMENSIONS.indexOf(a) - DIMENSIONS.indexOf(b))[0];
  for (const d of DIMENSIONS) {
    if (scores[d] >= READY) {
      const spare = Math.max(0, slots[d] - used(d));
      slots[d] -= spare;
      slots[lowest] += spare;
    }
  }
  return slots;
}

export function planNextBatch(p: PlanInput): Plan {
  if (p.questionsAsked >= QUESTION_BUDGET) return { kind: 'ready', reason: 'budget_spent' };
  if (allReady(p.scores)) return { kind: 'ready', reason: 'confident' };

  const visible = (q: { key: string }) => p.canAdminister || !BANK.find((b) => b.key === q.key)?.adminOnly;
  const outstanding = p.issued.filter((t) => !t.answered);
  const mine = outstanding.filter(visible);
  if (mine.length) return { kind: 'outstanding', keys: mine.map((t) => t.key) };

  const slots = slotAllocation(p.scores, p.issued);
  const issuedKeys = new Set(p.issued.map((t) => t.key));
  const room = (d: Dimension) => slots[d] - p.issued.filter((t) => t.dimension === d).length;

  // Slots that an owner/admin question in the same dimension still needs are held back from members,
  // so a teammate answering first cannot spend the slot meant for the hourly rate or risk tiers.
  const reservedForAdmin = (d: Dimension) => p.canAdminister ? 0
    : BANK.filter((q) => q.adminOnly && q.dimension === d && !issuedKeys.has(q.key) && q.available(p.view)).length;
  const callerRoom = (d: Dimension, forCaller: boolean) => room(d) - (forCaller ? reservedForAdmin(d) : 0);
  const eligible = (q: QuestionDef, forCaller: boolean) =>
    !issuedKeys.has(q.key) && p.scores[q.dimension] < READY && callerRoom(q.dimension, forCaller) > 0 && q.available(p.view) && (!forCaller || visible(q));

  const candidatesFor = (forCaller: boolean) => BANK.filter((q) => eligible(q, forCaller));
  const forCaller = candidatesFor(true);
  if (!forCaller.length) {
    if (outstanding.length || candidatesFor(false).length) return { kind: 'waiting_on_admin' };
    return { kind: 'ready', reason: 'no_questions_left' };
  }

  // Weakest dimension first, then round-robin so one batch spans dimensions; never exceed a dimension's room.
  const budget = Math.min(p.maxQuestions, QUESTION_BUDGET - p.questionsAsked);
  const dims = [...DIMENSIONS].sort((a, b) => p.scores[a] - p.scores[b] || DIMENSIONS.indexOf(a) - DIMENSIONS.indexOf(b));
  const queues = new Map(dims.map((d) => [d, forCaller.filter((q) => q.dimension === d)]));
  const taken: Record<string, number> = {};
  const picked: QuestionDef[] = [];
  while (picked.length < budget) {
    let progressed = false;
    for (const d of dims) {
      if (picked.length >= budget) break;
      const q = queues.get(d)!;
      if (q.length && (taken[d] ?? 0) < callerRoom(d, true)) { picked.push(q.shift()!); taken[d] = (taken[d] ?? 0) + 1; progressed = true; }
    }
    if (!progressed) break;
  }
  return { kind: 'new', questions: picked };
}
