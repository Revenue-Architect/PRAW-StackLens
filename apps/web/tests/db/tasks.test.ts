import { describe, expect, it } from 'vitest';
import { canTransition, cancelTask, createTask, getTask, registerInputResponder, transitionTask, updateTask, TaskError } from '../../lib/mcp/tasks';
import { createInvite, resolveMember, acceptInvite } from '../../lib/audit/members';
import { startOrResumeRun } from '../../lib/audit/runs';
import { newUser } from '../helpers';

async function owner() {
  const u = await newUser('owner');
  const { ctx } = await resolveMember(u.sub);
  const { run } = await startOrResumeRun(ctx, {});
  return { ctx, run };
}

describe('task state machine', () => {
  it('allows only legal transitions', () => {
    expect(canTransition('working', 'input_required')).toBe(true);
    expect(canTransition('input_required', 'working')).toBe(true);
    expect(canTransition('working', 'completed')).toBe(true);
    for (const t of ['completed', 'failed', 'cancelled'] as const) {
      for (const to of ['working', 'input_required', 'completed', 'failed', 'cancelled'] as const) expect(canTransition(t, to)).toBe(false);
    }
  });
});

describe('mcp_tasks lifecycle', () => {
  it('creates 256-bit ids and walks working -> input_required -> working -> completed', async () => {
    const { ctx, run } = await owner();
    const t = await createTask(ctx, run.id, 'probe_tool');
    expect(Buffer.from(t.taskId, 'base64url')).toHaveLength(32);
    expect(await getTask(ctx, t.taskId)).toMatchObject({ taskId: t.taskId, status: 'working', ttlMs: 86400000, pollIntervalMs: 2500 });

    await transitionTask(t.taskId, 'input_required', { inputRequests: { connect_google: { method: 'elicitation/create', params: { mode: 'url' } } } });
    expect(await getTask(ctx, t.taskId)).toMatchObject({ status: 'input_required', inputRequests: { connect_google: expect.any(Object) } });

    const seen: unknown[] = [];
    registerInputResponder('probe_tool', async (_row, responses) => { seen.push(responses); });
    await expect(updateTask(ctx, t.taskId, { other: {} })).rejects.toThrow(/Unknown input keys/);
    await updateTask(ctx, t.taskId, { connect_google: { action: 'accept' } });
    expect(seen).toEqual([{ connect_google: { action: 'accept' } }]);
    expect((await getTask(ctx, t.taskId)).status).toBe('working');

    await transitionTask(t.taskId, 'completed', { result: { content: [], resultType: 'complete' } });
    expect(await getTask(ctx, t.taskId)).toMatchObject({ status: 'completed', result: { resultType: 'complete' } });
    await expect(cancelTask(ctx, t.taskId)).rejects.toThrow(/already completed/);
    await expect(transitionTask(t.taskId, 'working')).rejects.toBeInstanceOf(TaskError);
  });

  it('cancels a working task and records failures', async () => {
    const { ctx, run } = await owner();
    const a = await createTask(ctx, run.id, 'x');
    await cancelTask(ctx, a.taskId);
    expect((await getTask(ctx, a.taskId)).status).toBe('cancelled');
    const b = await createTask(ctx, run.id, 'x');
    await transitionTask(b.taskId, 'failed', { error: { code: -32603, message: 'scan failed' } });
    expect(await getTask(ctx, b.taskId)).toMatchObject({ status: 'failed', error: { message: 'scan failed' } });
  });

  it('binds tasks to the calling member: teammates and other workspaces see "not found"', async () => {
    const { ctx, run } = await owner();
    const t = await createTask(ctx, run.id, 'x');
    const inv = await createInvite(ctx, { role: 'admin' });
    const mate = await newUser('mate');
    const mateCtx = await acceptInvite(mate.sub, inv.token);
    await expect(getTask(mateCtx, t.taskId)).rejects.toThrow('Task not found');
    const stranger = await owner();
    await expect(getTask(stranger.ctx, t.taskId)).rejects.toThrow('Task not found');
    await expect(cancelTask(stranger.ctx, t.taskId)).rejects.toThrow('Task not found');
  });
});
