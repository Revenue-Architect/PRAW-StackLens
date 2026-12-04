# StackLens release QA

## Local checks

`pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm build` and `pnpm build:chatgpt-plugin` passed. PostgreSQL 16 and Chromium were enabled for the test run. Vitest reported `Test Files 27 passed (27)` and `Tests 153 passed (153)`.

The production build completed a local audit over MCP 2026-07-28. The audit used local sign-in and a fixture-backed Make API. It connected the source, found an automation, confirmed HubSpot in the stack, used 9 of 10 interview questions, and produced the roadmap and handoff. The Chromium panel test also clicked **Build this** and downloaded the roadmap.

The baseline Windows run failed twice. The exporter comparison reported `AssertionError: expected '{\n  "name": "StackLens: Move Sales P…' to be '{\r\n  "name": "StackLens: Move Sales…' // Object.is equality`. The upload memory test reported `Error: spawn …\node_modules\.bin\tsx ENOENT`. Golden files now check out with LF. The memory test launches Node with the `tsx` loader and keeps the original 150 MB ceiling.

## Live run in ChatGPT

On 2026-12-04 a fictional repair shop (Sage 50, an Excel jobs list, a shared Outlook inbox, a paper job book) went through the whole audit in ChatGPT against the live server: start, work recorded from conversation, the stuck stage, the interview, the roadmap with costs, and the first job's instructions. The run found three faults, now covered by tests: the open panel never caught up with later tool calls, "Shared Outlook inbox" was stored as an app with no connection, and the question-cap review case could not be enforced when ChatGPT writes its own questions. A second run on the new version, recorded as `apps/web/public/demo.mp4`, found three more, also fixed: ChatGPT kept showing the old panel until its address changed, the panel opened on the tool list when the roadmap opened it, and "Sage 50 (older accounting program)" became a second tool. The password, payment and unrelated-request cases behaved as listed in `plugin.json`.

## Vendor scopes

These apply only when a server has vendor credentials set. The launch server has none.


The table records the scopes used by the 15 implemented scanners. Google and Microsoft have separate personal and organization grants. Intercom and Pipedrive take permissions from the vendor app registration. Make and n8n use API keys.

| Source | Scopes or app permissions | Vendor reference |
| --- | --- | --- |
| Google Workspace | Personal scopes use the `https://www.googleapis.com/auth/` prefix with `gmail.metadata`, `calendar.readonly` and `drive.metadata.readonly`. Organization scopes use the same prefix with `admin.directory.user.readonly`, `admin.directory.user.security` and `admin.reports.audit.readonly`. The token inventory scope also grants token revocation. The scanner only lists tokens. | [Scope list](https://developers.google.com/identity/protocols/oauth2/scopes), [Tokens list](https://developers.google.com/workspace/admin/directory/reference/rest/v1/tokens/list) |
| Microsoft 365 | Personal `offline_access`, `User.Read`, `Mail.ReadBasic`, `Calendars.Read`, `Files.Read.All`. Organization `offline_access`, `User.Read`, `Directory.Read.All`, `Application.Read.All`, `AuditLog.Read.All`. | [Microsoft Graph permissions](https://learn.microsoft.com/graph/permissions-reference), [Offline access](https://learn.microsoft.com/en-us/entra/identity-platform/scopes-oidc), [Delegated grant inventory](https://learn.microsoft.com/en-us/graph/api/oauth2permissiongrant-list) |
| QuickBooks | `com.intuit.quickbooks.accounting`. The scanner only queries Vendor, Purchase and Bill. | [Intuit scopes](https://static.developer.intuit.com/output_html/qbo/docs/learn/scopes.html) |
| Xero | `offline_access`, `accounting.invoices.read`, `accounting.contacts.read`. Bills use the invoices scope. | [Xero scopes](https://developer.xero.com/documentation/guides/oauth2/scopes/) |
| HubSpot | `oauth`, `crm.objects.deals.read`, `crm.schemas.deals.read`, and the optional `workflows.all.read`, which HubSpot drops on plans without workflows. All are read-only. | [HubSpot scopes](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/scopes) |
| Salesforce | `api`, `refresh_token`. The scanner limits API calls to its SOQL reads. | [Salesforce OAuth scopes](https://help.salesforce.com/s/articleView?id=remoteaccess_oauth_tokens_scopes.htm&language=en_US&type=5) |
| Pipedrive | `deals:read`, `recents:read`, `users:read`. | [Marketplace scope and endpoint mapping](https://pipedrive.readme.io/docs/marketplace-scopes-and-permissions-explanations) |
| Zendesk | `read`. The Ticketing API supports PKCE. | [Zendesk OAuth tokens](https://developer.zendesk.com/api-reference/ticketing/oauth/grant_type_tokens/), [PKCE](https://developer.zendesk.com/documentation/authentication/oauth-pkce/) |
| Intercom | Enable **Read conversations** and **Read admins** in Developer Hub. | [Intercom OAuth permissions](https://developers.intercom.com/docs/build-an-integration/learn-more/authentication/setting-up-oauth) |
| Jira | `read:jira-work`, `offline_access`. Send JSON to the token endpoint for both code exchange and refresh. | [Jira scopes](https://developer.atlassian.com/cloud/jira/platform/scopes-for-oauth-2-3LO-and-forge-apps/), [3LO token requests](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/) |
| Asana | `tasks:read`, `projects:read`, `workspaces:read`. Approval search uses the tasks scope and a paid Asana workspace. | [Asana OAuth scopes](https://developers.asana.com/docs/oauth-scopes) |
| DocuSign | `signature`, `extended`. The scanner lists envelopes. | [Auth code grant](https://developers.docusign.com/platform/auth/authcode), [Signature scope](https://developers.docusign.com/platform/auth/consent/obtaining-admin-consent-external) |
| Zapier | `zap:account:all`. Run and failure counts come from a task-history CSV. | [List Zaps](https://docs.zapier.com/api-reference/workflow/zaps/get-zaps-v2) |
| Make | `scenarios:read`, `organizations:read`, `teams:read`. The token check uses the same organizations endpoint as the scan. | [Make scopes](https://developers.make.com/api-documentation/authentication/api-scopes-overview), [Organizations](https://developers.make.com/api-documentation/api-reference/organizations) |
| n8n | `workflow:list`, `execution:list` on editions that support scoped API keys. | [n8n API authentication](https://docs.n8n.io/connect/n8n-api/authentication/) |

Slack and Notion appear in the architecture’s source matrix. Phase 1 detects them through other evidence and has no direct scanner or OAuth registration for either.

## Catalog

PostgreSQL seeded all 40 rows. Each primary domain resolved in DNS. Thirty-six returned a successful page. Microsoft, Gusto and Jobber returned HTTP 403, and PandaDoc returned HTTP 429.

| Catalog change | Reference |
| --- | --- |
| Added AnyDB’s remote endpoint and enabled the ChatGPT and Claude entries. | [AnyDB integrations](https://www.anydb.com/integrations/) |
| Removed the Shopify developer MCP URL from the merchant entry. The Shopify ChatGPT plugin is available. | [Shopify merchant MCP status](https://shopify.dev/docs/api/shopify-mcp), [Shopify ChatGPT plugin](https://chatgpt.com/plugins/shopify) |
| Added Salesforce Headless 360 and moved Jira to Rovo v2. Loom uses the same Rovo server. | [Salesforce](https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/headless-360-mcp.html), [Atlassian](https://developer.atlassian.com/cloud/rovo-mcp/) |
| Added remote URLs for Airtable, Mailchimp, Calendly, Zoom, DocuSign and PandaDoc. | [Airtable](https://support.airtable.com/articles/9897799762-Using-the-Airtable-MCP-server), [Mailchimp](https://mailchimp.com/developer/marketing/build/ai-tools/mcp-server/), [Calendly](https://developer.calendly.com/docs/mcp/calendly-mcp-server), [Zoom](https://developers.zoom.us/docs/mcp/faqs/), [DocuSign](https://developers.docusign.com/platform/mcp-server/authentication-scopes), [PandaDoc](https://developers.pandadoc.com/docs/getting-started-with-mcp) |
| Enabled Jobber’s ChatGPT and Claude entries. | [Jobber MCP](https://www.getjobber.com/academy/jobber-mcp-ai-assistants/) |

`verified_at` is unset. The domain and documentation checks establish vendor identity and the listed endpoint changes. They leave account entitlements, fine-grained capabilities and host-specific availability open.

## Workflow exports

| Format | Verification |
| --- | --- |
| n8n workflow JSON | The n8n 2.50.6 CLI imported the golden workflow into a scratch PostgreSQL instance. The workflow is inactive and still needs credentials, operations, field mappings and a model. [Import command](https://docs.n8n.io/hosting/cli-commands/) |
| Make blueprint JSON | Checked the blueprint structure against Make’s scenario blueprint documentation. A Make account is needed to confirm the cloud editor accepts each module and mapper. Connect the webhook and OpenAI account, choose a model, supply vendor URLs, and connect the approval webhook where the spec calls for one. [Make blueprints](https://help.make.com/blueprints) |
| Zapier Markdown | Follow the steps in the Zap editor. Zapier’s native importer expects JSON exported from a Team or Enterprise account. [Zapier import format](https://help.zapier.com/hc/en-us/articles/8496308481933-Import-and-export-Zaps-in-your-Team-or-Enterprise-account) |

## Plugin release values

The attached ZIP matched the six source files under `plugin-chatgpt/` before this review. The development build packages the manifest, OAuth MCP configuration, logo, skill and two skill references. The public submission still needs a live HTTPS MCP endpoint, a verified domain, listing URLs and reviewer access. The MCP endpoint must complete OAuth and tool discovery from ChatGPT. [Plugin packaging](https://developers.openai.com/plugins/build/plugins), [Remote MCP review](https://developers.openai.com/plugins/deploy/app-review), [Submission](https://developers.openai.com/plugins/deploy/submission)

| Where | State |
| --- | --- |
| `plugin-chatgpt/plugin.json` | Listing, support, privacy and terms URLs use `https://stacklens.agenticworks.ca`. `demo_recording_url` is `https://stacklens.agenticworks.ca/demo.mp4`. The developer name is the verified individual. |
| `plugin-chatgpt/mcp.json` | `https://stacklens.agenticworks.ca/mcp`. The portal rejected the upload until `authorizationUrl` and `tokenUrl` were listed, although its docs call them optional. |
| `plugin-chatgpt/assets/logo.png` | Replaced the starter-pack artwork. |
| Server settings | See [DEPLOY.md](DEPLOY.md). |
| `apps/web/lib/handoff/exporters.ts` | Generated templates can contain `api.example.invalid`, `APPROVAL_WEBHOOK_URL`, empty model and email values and an unset Make webhook. Connect and map those fields per workflow. |

## Changes for the plugin guidelines

Checked against the [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines) on 2026-12-04.

| Guideline | Change |
| --- | --- |
| 6.4 bars requesting full conversation histories. | Removed the ChatGPT history upload from the tool, upload page, panel, skill and review cases. `get_export_upload_link` takes an automation history CSV only. |
| 4.2 and 6.4 limit collection to what the task needs. | The skill and `ingest_agent_context` now ask for business facts the user has shared, in place of everything in the host's memory. |
| 6.4 again, for work the agent counts. | `record_business_activity` takes names of stages and tasks, counts and a short description of how the work is done. The skill has the agent ask which apps and files it may use first. |
| 4.2 bars collecting API keys. | Production sets `API_KEY_CONNECTORS=off`, which turns off Make and n8n. |
| 1.2 asks for complete plugins. | With no vendor credentials on the server, `start_connector_scan` and `get_export_upload_link` are not registered and the panel shows no sources or upload. ChatGPT reads apps through its own connections. |
| 1.4 requires reviewer access without MFA or emailed codes. | The login provider needs an email and password account for the reviewer. |
