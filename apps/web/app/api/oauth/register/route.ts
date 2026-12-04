import { registerDcrClient } from '@/lib/auth/clients';
import { OAuthHttpError, invalidClientMetadata } from '@/lib/auth/errors';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    let body: unknown;
    try { body = await req.json(); } catch { throw invalidClientMetadata('body must be JSON'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalidClientMetadata('body must be a JSON object');
    return Response.json(await registerDcrClient(body as Record<string, unknown>), { status: 201, headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    if (e instanceof OAuthHttpError) return e.toResponse();
    throw e;
  }
}
