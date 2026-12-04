import { handleJoinGet, handleJoinPost } from '@/lib/audit/join';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = (req: Request) => handleJoinGet(req);
export const POST = (req: Request) => handleJoinPost(req);
