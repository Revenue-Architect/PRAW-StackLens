import { protectedResourceMetadata } from '@/lib/auth/metadata';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = () => Response.json(protectedResourceMetadata(), { headers: { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' } });
