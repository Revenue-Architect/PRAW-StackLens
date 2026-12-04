import { env, mcpResourceUrl } from '../env';

export const SCOPES = ['stacklens.audit'] as const;

export const issuer = () => env().PUBLIC_BASE_URL;

/** RFC 8414 authorization server metadata (+ CIMD and RFC 9207 flags). */
export function authorizationServerMetadata() {
  const base = issuer();
  return {
    issuer: base,
    authorization_endpoint: `${base}/api/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    jwks_uri: `${base}/api/oauth/jwks`,
    scopes_supported: [...SCOPES],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

/** RFC 9728 protected resource metadata for the MCP endpoint. */
export function protectedResourceMetadata() {
  return {
    resource: mcpResourceUrl(),
    authorization_servers: [issuer()],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'StackLens',
  };
}

export const protectedResourceMetadataUrl = () => `${issuer()}/.well-known/oauth-protected-resource/mcp`;
