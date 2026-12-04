import { handleConnectStart } from '@/lib/connectors/oauth-flow';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  return handleConnectStart(req, (await params).provider);
}

export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { handleConnectForm } = await import('@/lib/connectors/oauth-flow');
  return handleConnectForm(req, (await params).provider);
}
