import { handleToken } from '@/lib/auth/token-endpoint';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = (req: Request) => handleToken(req);
