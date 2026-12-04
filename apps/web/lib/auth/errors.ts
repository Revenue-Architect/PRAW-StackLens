export class OAuthHttpError extends Error {
  constructor(public status: number, public error: string, public description?: string) { super(description ?? error); }
  toResponse(headers: Record<string, string> = {}) {
    return Response.json({ error: this.error, ...(this.description ? { error_description: this.description } : {}) },
      { status: this.status, headers: { 'cache-control': 'no-store', ...headers } });
  }
}
export const invalidRequest = (d: string) => new OAuthHttpError(400, 'invalid_request', d);
export const invalidClient = (d: string) => new OAuthHttpError(401, 'invalid_client', d);
export const invalidGrant = (d: string) => new OAuthHttpError(400, 'invalid_grant', d);
export const invalidClientMetadata = (d: string) => new OAuthHttpError(400, 'invalid_client_metadata', d);
export const invalidRedirectUri = (d: string) => new OAuthHttpError(400, 'invalid_redirect_uri', d);
