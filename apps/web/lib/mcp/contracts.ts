// Tool definitions come straight from docs/MCP-TOOL-CONTRACTS.json so the served surface cannot drift from the contract.
import contracts from '../../../../docs/MCP-TOOL-CONTRACTS.json';
import { SCOPES } from '../auth/metadata';

export type ToolContract = {
  name: string;
  description: string;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
  _meta?: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
};

const byName = new Map<string, ToolContract>((contracts.tools as unknown as ToolContract[]).map((t) => [t.name, t]));

export function toolContract(name: string): ToolContract {
  const t = byName.get(name);
  if (!t) throw new Error(`No contract for tool ${name}`);
  return t;
}

export const allContracts = () => [...byName.values()];
export const contractMeta = contracts as unknown as { server_name: string; server_version: string; ui_resources: { uri: string }[] };

/** Tool _meta with the MCP Apps UI link in both the current (`ui.resourceUri`) and legacy (`ui/resourceUri`) spellings. */
export function toolMeta(c: ToolContract): Record<string, unknown> {
  const uri = (c._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri;
  return {
    ...c._meta,
    securitySchemes: [{ type: 'oauth2', scopes: SCOPES }],
    ...(uri ? { 'ui/resourceUri': uri } : {}),
  };
}
