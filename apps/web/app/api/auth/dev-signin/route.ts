import { handleDevSignIn } from '@/lib/auth/signin';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = (req: Request) => handleDevSignIn(req);
