import { authorizationServerMetadata } from '@/lib/auth/metadata';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = () => Response.json(authorizationServerMetadata(), { headers: { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' } });
