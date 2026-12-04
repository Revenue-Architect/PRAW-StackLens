import { handleOidcCallback } from '@/lib/auth/signin';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = (req: Request) => handleOidcCallback(req);
