// Child process: analyze a large export and report peak RSS. Run with tsx.
import { analyzeExport } from '../../lib/scanners/chatgpt-export';
const catalog = [
  { slug: 'quickbooks', name: 'QuickBooks', category: 'accounting', vendorDomains: ['intuit.com'] },
  { slug: 'hubspot', name: 'HubSpot', category: 'crm', vendorDomains: ['hubspot.com'] },
  { slug: 'slack', name: 'Slack', category: 'communication', vendorDomains: ['slack.com'] },
] as any;
const r = await analyzeExport(process.argv[2], catalog);
process.stdout.write(JSON.stringify({ maxRssMb: process.resourceUsage().maxRSS / 1024, conversations: r.conversations, clusters: r.clusters.length }));
