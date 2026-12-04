// Business workspace membership: owner on first use, teammates join by single-use invite.
import { and, desc, eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { randomToken, sha256Hex } from '../db/crypto';
import { env } from '../env';
import { UserFacingError } from './errors';
import type { MemberRole } from '../db/schema';

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type MemberContext = {
  workspaceId: string;
  memberId: string;
  role: MemberRole;
  sub: string;
};

export async function findMembership(sub: string): Promise<MemberContext | null> {
  const [m] = await db().select().from(schema.workspaceMembers)
    .where(eq(schema.workspaceMembers.memberSub, sub))
    .orderBy(desc(schema.workspaceMembers.joinedAt)).limit(1);
  return m ? { workspaceId: m.workspaceId, memberId: m.id, role: m.role, sub } : null;
}

/** Binds an invite to this person. Idempotent for the same person; refuses expired or already-used invites. */
export async function acceptInvite(sub: string, token: string): Promise<MemberContext> {
  const hash = sha256Hex(token);
  return db().transaction(async (tx) => {
    const [inv] = await tx.select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.inviteTokenHash, hash)).for('update');
    if (!inv) throw new UserFacingError('That invite link is not valid. Ask your teammate for a new one.', 'not_found');
    if (inv.memberSub && inv.memberSub !== sub) throw new UserFacingError('That invite link was already used.', 'conflict');
    if (inv.memberSub === sub) return { workspaceId: inv.workspaceId, memberId: inv.id, role: inv.role, sub };
    if (Date.now() - inv.invitedAt.getTime() > INVITE_TTL_MS) throw new UserFacingError('That invite link expired. Ask your teammate for a new one.', 'invalid');
    const [existing] = await tx.select().from(schema.workspaceMembers)
      .where(and(eq(schema.workspaceMembers.workspaceId, inv.workspaceId), eq(schema.workspaceMembers.memberSub, sub)));
    if (existing) return { workspaceId: existing.workspaceId, memberId: existing.id, role: existing.role, sub };
    await tx.update(schema.workspaceMembers).set({ memberSub: sub, joinedAt: new Date() }).where(eq(schema.workspaceMembers.id, inv.id));
    return { workspaceId: inv.workspaceId, memberId: inv.id, role: inv.role, sub };
  });
}

/** The caller's membership, creating their own business workspace (as owner) on first use. */
export async function resolveMember(sub: string, opts: { inviteToken?: string; workspaceLabel?: string } = {}): Promise<{ ctx: MemberContext; created: boolean }> {
  if (opts.inviteToken) return { ctx: await acceptInvite(sub, opts.inviteToken), created: false };
  const found = await findMembership(sub);
  if (found) return { ctx: found, created: false };
  return db().transaction(async (tx) => {
    const [ws] = await tx.insert(schema.workspaces).values({ ownerSub: sub, displayName: opts.workspaceLabel ?? null })
      .onConflictDoNothing().returning();
    const workspaceId = ws?.id ?? (await tx.select().from(schema.workspaces).where(eq(schema.workspaces.ownerSub, sub)))[0].id;
    const [m] = await tx.insert(schema.workspaceMembers).values({ workspaceId, memberSub: sub, role: 'owner', joinedAt: new Date() })
      .onConflictDoNothing().returning();
    const member = m ?? (await tx.select().from(schema.workspaceMembers)
      .where(and(eq(schema.workspaceMembers.workspaceId, workspaceId), eq(schema.workspaceMembers.memberSub, sub))))[0];
    return { ctx: { workspaceId, memberId: member.id, role: member.role, sub }, created: !!ws };
  });
}

/** The caller's membership, or a clear error telling them how to start. */
export async function requireMember(sub: string): Promise<MemberContext> {
  const m = await findMembership(sub);
  if (!m) throw new UserFacingError('No audit yet. Call start_or_resume_audit first.', 'not_found');
  return m;
}

export const canAdminister = (role: MemberRole) => role === 'owner' || role === 'admin';

export async function createInvite(ctx: MemberContext, input: { role: 'admin' | 'member'; displayName?: string; department?: string }) {
  if (!canAdminister(ctx.role)) throw new UserFacingError('Only the workspace owner or an admin can invite teammates.', 'forbidden');
  const token = randomToken();
  const invitedAt = new Date();
  await db().insert(schema.workspaceMembers).values({
    workspaceId: ctx.workspaceId, inviteTokenHash: sha256Hex(token), role: input.role,
    displayName: input.displayName ?? null, department: input.department ?? null, invitedAt,
  });
  return {
    invite_url: `${env().PUBLIC_BASE_URL}/join?token=${encodeURIComponent(token)}`,
    expires_at: new Date(invitedAt.getTime() + INVITE_TTL_MS).toISOString(),
    token,
  };
}

export async function memberCount(workspaceId: string): Promise<number> {
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.workspaceMembers)
    .where(and(eq(schema.workspaceMembers.workspaceId, workspaceId), sql`${schema.workspaceMembers.memberSub} is not null`));
  return r.n;
}

