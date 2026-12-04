import { handleConnectCallback } from '@/lib/connectors/oauth-flow';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  return handleConnectCallback(req, (await params).provider);
}
