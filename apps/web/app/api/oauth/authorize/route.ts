import { handleAuthorizeGet, handleAuthorizePost } from '@/lib/auth/authorize';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = (req: Request) => handleAuthorizeGet(req);
export const POST = (req: Request) => handleAuthorizePost(req);
