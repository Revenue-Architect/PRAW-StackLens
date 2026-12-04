# Running StackLens in production

Production address: `https://stacklens.agenticworks.ca`. OpenAI does not allow a submitted plugin to change its MCP origin, so keep this hostname.

## Container

The root `Dockerfile` builds the app and listens on port 3000. On start it applies the schema to an empty database, updates the catalog and starts the server with its job workers. Run one container.

## Settings

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | PostgreSQL 16 connection string |
| `PUBLIC_BASE_URL` | `https://stacklens.agenticworks.ca` |
| `TOKEN_ENCRYPTION_KEY`, `JWT_SIGNING_KEY` | Output of `pnpm --filter web exec tsx scripts/dev-keys.ts`. Generate once. Replacing the encryption key makes every connected source unreadable; replacing the signing key signs everyone out. |
| `AUTH_MODE` | `oidc` |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | From the login provider. Redirect URI: `https://stacklens.agenticworks.ca/api/auth/oidc/callback`. Auth0 issuers end in a slash (`https://TENANT.us.auth0.com/`). Leave the secret out when the app is registered as a public client; sign-in uses PKCE. |
| `OPENAI_APPS_CHALLENGE_TOKEN` | Shown by the plugin portal when you connect the MCP server |
| `API_KEY_CONNECTORS` | `off`. OpenAI plugin guideline 4.2 bars collecting API keys, so Make and n8n stay off. |
| `HUBSPOT_CLIENT_ID`, `HUBSPOT_CLIENT_SECRET` | First source at launch. Run `npx @hubspot/cli@latest account auth`, then `npx @hubspot/cli@latest project upload` in `vendor-apps/hubspot`. Copy both values from the app's Auth tab. |

A source appears in the panel and in ChatGPT once its credentials are set. Scopes for each are in [RELEASE-QA.md](RELEASE-QA.md).

## Deleting a person's data

The privacy policy promises this within 30 days of a request, including backups, so keep database backups for less than 30 days. Confirm the request came from the address they sign in with.

```sql
begin;
-- Workspace owners only: removes the business workspace and every audit in it.
delete from workspaces where owner_sub in (select sub from users where email = 'person@example.com');
delete from workspace_members where member_sub in (select sub from users where email = 'person@example.com');
delete from users where email = 'person@example.com';
commit;
```
