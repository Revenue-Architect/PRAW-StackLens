import { handleMcpPost, methodNotAllowed } from '@/lib/mcp/http';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = (req: Request) => handleMcpPost(req);
export const GET = () => methodNotAllowed();
export const DELETE = () => methodNotAllowed();
