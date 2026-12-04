import { env } from '@/lib/env';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET() {
  const token = env().OPENAI_APPS_CHALLENGE_TOKEN;
  if (!token) return new Response('Not configured', { status: 404, headers: { 'content-type': 'text/plain' } });
  return new Response(token, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}
