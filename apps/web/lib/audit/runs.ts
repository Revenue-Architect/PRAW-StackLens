import { and, desc, eq, ne } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { UserFacingError } from './errors';
import { canAdminister, type MemberContext } from './members';
import { isProvider, providerConfig } from '../connectors/registry';

export const QUESTION_BUDGET = 10;

export async function startOrResumeRun(ctx: MemberContext, opts: { forceNew?: boolean; scope?: 'business' | 'personal' }) {
  if (opts.forceNew && !canAdminister(ctx.role)) throw new UserFacingError('Only the workspace owner or an admin can start a new audit.', 'forbidden');
  if (!opts.forceNew) {
    const [latest] = await db().select().from(schema.auditRuns)
      .where(and(eq(schema.auditRuns.workspaceId, ctx.workspaceId), ne(schema.auditRuns.status, 'failed')))
      .orderBy(desc(schema.auditRuns.createdAt)).limit(1);
    if (latest) return { run: latest, resumed: true };
  }
  const [run] = await db().insert(schema.auditRuns).values({ workspaceId: ctx.workspaceId, scope: opts.scope ?? 'business' }).returning();
  return { run, resumed: false };
}

/** Loads a run the caller's workspace owns; never reveals whether other workspaces' runs exist. */
export async function requireRun(ctx: MemberContext, auditRunId: string) {
  const [run] = await db().select().from(schema.auditRuns)
    .where(and(eq(schema.auditRuns.id, auditRunId), eq(schema.auditRuns.workspaceId, ctx.workspaceId)));
  if (!run) throw new UserFacingError('Audit not found for your workspace. Call start_or_resume_audit to get the current audit_run_id.', 'not_found');
  return run;
}

export async function visibleConnectorGrants(ctx: MemberContext) {
  const grants = schema.connectorGrants;
  const rows = await db().select({ provider: grants.provider, member: grants.grantedByMemberId, level: grants.scanLevel,
    scanned: grants.lastScannedAt }).from(grants).where(eq(grants.workspaceId, ctx.workspaceId));
  return rows.filter((g) => {
    if (!isProvider(g.provider)) return false;
    if (g.level === 'admin') return canAdminister(ctx.role) && g.member === ctx.memberId;
    return g.member === ctx.memberId || providerConfig(g.provider).reach === 'business';
  });
}

