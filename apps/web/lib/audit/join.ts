// /join?token=... : a teammate signs in once and the invite binds to them; ChatGPT then picks up their membership.
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { sha256Hex } from '../db/crypto';
import { consentCsrf, readCookie, SESSION_COOKIE, sessionUser } from '../auth/session';
import { errorPage, esc, page } from '../auth/html';
import { acceptInvite } from './members';
import { UserFacingError } from './errors';

export async function handleJoinGet(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const token = url.searchParams.get('token') ?? '';
  if (!token) return errorPage('This invite link is incomplete. Ask your teammate to send it again.');
  const cookie = readCookie(req, SESSION_COOKIE);
  const user = await sessionUser(cookie);
  if (!user || !cookie) {
    return new Response(null, { status: 302, headers: { location: `/signin?return_to=${encodeURIComponent(`/join?token=${encodeURIComponent(token)}`)}` } });
  }
  const [inv] = await db().select({ role: schema.workspaceMembers.role, ws: schema.workspaces.displayName, used: schema.workspaceMembers.memberSub })
    .from(schema.workspaceMembers).innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.workspaceMembers.workspaceId))
    .where(eq(schema.workspaceMembers.inviteTokenHash, sha256Hex(token)));
  if (!inv) return errorPage('That invite link is not valid. Ask your teammate for a new one.', 404);
  if (inv.used === user.sub) return joined();
  if (inv.used) return errorPage('That invite link was already used.', 409);
  const csrf = consentCsrf(cookie, `join:${token}`);
  return page('Join workspace', `<h1>Join ${esc(inv.ws ?? 'your team')} on StackLens</h1>
<p>You'll join as <strong>${esc(inv.role)}</strong>. Your answers and connected tools add to the team's audit.</p>
<form method="post" action="/join"><input type="hidden" name="token" value="${esc(token)}"><input type="hidden" name="csrf" value="${csrf}">
<div class="row"><button class="primary" type="submit">Join</button></div></form>`);
}

export async function handleJoinPost(req: Request): Promise<Response> {
  const f = await req.formData();
  const token = String(f.get('token') ?? '');
  const cookie = readCookie(req, SESSION_COOKIE);
  const user = await sessionUser(cookie);
  if (!user || !cookie) return errorPage('Your sign-in expired. Open the invite link again.', 401);
  if (String(f.get('csrf') ?? '') !== consentCsrf(cookie, `join:${token}`)) return errorPage('This form expired. Open the invite link again.', 403);
  try {
    await acceptInvite(user.sub, token);
  } catch (e) {
    if (e instanceof UserFacingError) return errorPage(e.message, 400);
    throw e;
  }
  return joined();
}

const joined = () => page('Joined', `<h1>You're in</h1><p>Open ChatGPT and ask StackLens to continue the team audit.</p>
<div class="row"><a class="primary" style="flex:1;text-align:center;padding:12px 16px;border-radius:10px;font-weight:600;text-decoration:none" href="https://chatgpt.com/">Open ChatGPT</a></div>`);
