// io.modelcontextprotocol/tasks (V2) backed by mcp_tasks. Task ids are 256-bit random and bound to the
// calling workspace member: another member (or workspace) asking for the id gets "not found", never a hint.
import { and, eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { randomToken } from '../db/crypto';
import type { TaskStatus } from '../db/schema';
import type { MemberContext } from '../audit/members';

export const TASK_TTL_MS = 24 * 60 * 60 * 1000;
export const TERMINAL: ReadonlySet<TaskStatus> = new Set(['completed', 'failed', 'cancelled']);

const ALLOWED: Record<TaskStatus, TaskStatus[]> = {
  working: ['input_required', 'completed', 'failed', 'cancelled'],
  input_required: ['working', 'completed', 'failed', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: [],
};

export const canTransition = (from: TaskStatus, to: TaskStatus) => ALLOWED[from].includes(to);

export class TaskError extends Error {
  constructor(public code: number, message: string) { super(message); }
}
const notFound = () => new TaskError(-32602, 'Task not found');

type Row = typeof schema.mcpTasks.$inferSelect;

/** The wire shape of a task per the V2 schemas (DetailedTask). */
export function toWireTask(r: Row): Record<string, unknown> {
  const base: Record<string, unknown> = {
    taskId: r.taskId,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    lastUpdatedAt: r.updatedAt.toISOString(),
    ttlMs: Math.max(0, r.expiresAt.getTime() - r.createdAt.getTime()),
    pollIntervalMs: r.pollIntervalMs,
  };
  if (r.statusMessage) base.statusMessage = r.statusMessage;
  if (r.status === 'input_required') base.inputRequests = r.inputRequests ?? {};
  if (r.status === 'completed') base.result = r.resultPayload ?? {};
  if (r.status === 'failed') base.error = r.errorPayload ?? { code: -32603, message: 'Task failed' };
  return base;
}

export async function createTask(ctx: MemberContext, auditRunId: string, toolName: string, statusMessage?: string) {
  const now = new Date();
  const [row] = await db().insert(schema.mcpTasks).values({
    taskId: randomToken(32), workspaceId: ctx.workspaceId, memberId: ctx.memberId, auditRunId, toolName,
    status: 'working', statusMessage: statusMessage ?? null, expiresAt: new Date(now.getTime() + TASK_TTL_MS), createdAt: now, updatedAt: now,
  }).returning();
  return row;
}

async function loadOwned(ctx: MemberContext, taskId: string): Promise<Row> {
  const [row] = await db().select().from(schema.mcpTasks)
    .where(and(eq(schema.mcpTasks.taskId, taskId), eq(schema.mcpTasks.memberId, ctx.memberId), eq(schema.mcpTasks.workspaceId, ctx.workspaceId)));
  if (!row || row.expiresAt.getTime() < Date.now()) throw notFound();
  return row;
}

/** Moves a task to a new status. Rejects illegal transitions (e.g. anything out of a terminal state). */
export async function transitionTask(taskId: string, to: TaskStatus, patch: {
  statusMessage?: string | null; inputRequests?: Record<string, unknown> | null;
  result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown };
} = {}) {
  return db().transaction(async (tx) => {
    const [row] = await tx.select().from(schema.mcpTasks).where(eq(schema.mcpTasks.taskId, taskId)).for('update');
    if (!row) throw notFound();
    if (!canTransition(row.status, to)) throw new TaskError(-32602, `Task is ${row.status} and cannot move to ${to}`);
    const [next] = await tx.update(schema.mcpTasks).set({
      status: to,
      statusMessage: patch.statusMessage === undefined ? row.statusMessage : patch.statusMessage,
      inputRequests: to === 'input_required' ? (patch.inputRequests ?? row.inputRequests ?? {}) : null,
      resultPayload: to === 'completed' ? (patch.result ?? {}) : row.resultPayload,
      errorPayload: to === 'failed' ? (patch.error ?? { code: -32603, message: 'Task failed' }) : row.errorPayload,
      updatedAt: new Date(),
    }).where(eq(schema.mcpTasks.taskId, taskId)).returning();
    return next;
  });
}

/** Hook for tools that resume when input arrives (connector scans in Milestone 3). */
export type InputResponder = (task: Row, inputResponses: Record<string, unknown>) => Promise<void>;
const responders = new Map<string, InputResponder>();
export const registerInputResponder = (toolName: string, fn: InputResponder) => responders.set(toolName, fn);

export async function getTask(ctx: MemberContext, taskId: string) {
  return toWireTask(await loadOwned(ctx, taskId));
}

export async function updateTask(ctx: MemberContext, taskId: string, inputResponses: Record<string, unknown>) {
  const row = await loadOwned(ctx, taskId);
  if (row.status !== 'input_required') throw new TaskError(-32602, `Task is ${row.status}; it is not waiting for input`);
  const expected = Object.keys(row.inputRequests ?? {});
  const unknown = Object.keys(inputResponses).filter((k) => !expected.includes(k));
  if (unknown.length) throw new TaskError(-32602, `Unknown input keys: ${unknown.join(', ')}`);
  await transitionTask(taskId, 'working', { statusMessage: 'Input received, resuming' });
  const responder = responders.get(row.toolName);
  if (responder) await responder(row, inputResponses);
  return {};
}

export async function cancelTask(ctx: MemberContext, taskId: string) {
  const row = await loadOwned(ctx, taskId);
  if (TERMINAL.has(row.status)) throw new TaskError(-32602, `Task is already ${row.status}`);
  await transitionTask(taskId, 'cancelled', { statusMessage: 'Cancelled by request' });
  return {};
}
