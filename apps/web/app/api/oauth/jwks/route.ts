import { signingKeys } from '@/lib/auth/keys';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const { publicJwk } = await signingKeys();
  return Response.json({ keys: [publicJwk] }, { headers: { 'cache-control': 'public, max-age=300' } });
}
