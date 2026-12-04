import { handleUploadPost } from '@/lib/uploads/routes';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export const POST = (req: Request) => handleUploadPost(req);
