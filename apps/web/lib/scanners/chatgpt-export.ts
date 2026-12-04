// Streams a ChatGPT data export (ZIP or bare conversations.json) one conversation at a time.
// Keeps only aggregates: prompt-pattern counts, tool mention counts and dates. No message text leaves this function.
import { createReadStream } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Writable, type Readable } from 'node:stream';
import yauzl from 'yauzl';
import StreamJson from 'stream-json';
import StreamArrayMod from 'stream-json/streamers/StreamArray.js';
import { buildMatcher, type CatalogLite } from '../audit/catalog-match';

const { parser } = StreamJson as unknown as { parser: () => NodeJS.ReadWriteStream };
const { streamArray } = StreamArrayMod as unknown as { streamArray: () => NodeJS.ReadWriteStream };

export type ExportCluster = { signature: string; title: string; count: number; distinctWeeks: number; firstSeen: string; lastSeen: string; tools: string[]; perWeek: number };
export type ExportToolMention = { slug: string; mentions: number; conversations: number; lastSeen: string; abandonedCandidate: boolean };
export type ExportAnalysis = { conversations: number; userMessages: number; months: number; clusters: ExportCluster[]; tools: ExportToolMention[] };

const STOP = new Set('a an the and or but to of for in on at by with from into about as is are be can could would should will please me my i we our us you your it this that these those do does did make give write help need want just some any all new up out get create draft summarize summarise list find check tell show what how why when which who'.split(' ').filter((w) => !['draft', 'summarize', 'summarise', 'write', 'create', 'list', 'check'].includes(w)));
const MIN_CLUSTER = 3;
const MIN_WEEKS = 2;

/** "Can you draft a follow-up email for unpaid invoices from March?" -> "draft follow-up email unpaid invoices". */
export function promptSignature(text: string): string {
  const words = text.toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/[^a-z\s-]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^(january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|yesterday)$/.test(w));
  return words.slice(0, 5).join(' ');
}

type Acc = { count: number; weeks: Set<number>; first: number; last: number; tools: Map<string, number> };

export async function analyzeExport(filePath: string, catalog: CatalogLite[], now = new Date()): Promise<ExportAnalysis> {
  const matcher = buildMatcher(catalog);
  const clusters = new Map<string, Acc>();
  const tools = new Map<string, { mentions: number; convs: number; last: number }>();
  let conversations = 0, userMessages = 0, minT = Infinity, maxT = 0;

  const onConversation = (conv: any) => {
    conversations++;
    const convTools = new Set<string>();
    const mapping = conv?.mapping && typeof conv.mapping === 'object' ? Object.values(conv.mapping) : [];
    for (const node of mapping as any[]) {
      const m = node?.message;
      if (m?.author?.role !== 'user') continue;
      const parts: unknown[] = Array.isArray(m.content?.parts) ? m.content.parts : [];
      const text = parts.filter((x): x is string => typeof x === 'string').join(' ').slice(0, 2000);
      if (!text.trim()) continue;
      userMessages++;
      const t = Math.round(Number(m.create_time ?? conv.create_time ?? 0) * 1000);
      if (t) { minT = Math.min(minT, t); maxT = Math.max(maxT, t); }
      const found = matcher.findIn(text).map((c) => c.slug);
      for (const s of found) {
        const e = tools.get(s) ?? { mentions: 0, convs: 0, last: 0 };
        e.mentions++; e.last = Math.max(e.last, t);
        if (!convTools.has(s)) { e.convs++; convTools.add(s); }
        tools.set(s, e);
      }
      const sig = promptSignature(text);
      if (sig.split(' ').length < 3) continue;
      const c = clusters.get(sig) ?? { count: 0, weeks: new Set<number>(), first: Infinity, last: 0, tools: new Map() };
      c.count++;
      if (t) { c.weeks.add(Math.floor(t / (7 * 86400000))); c.first = Math.min(c.first, t); c.last = Math.max(c.last, t); }
      for (const s of found) c.tools.set(s, (c.tools.get(s) ?? 0) + 1);
      clusters.set(sig, c);
    }
  };

  const json = await jsonStream(filePath);
  await pipeline(json, parser(), streamArray(), new Writable({
    objectMode: true,
    write(chunk: { value: unknown }, _enc, cb) { try { onConversation(chunk.value); cb(); } catch (e) { cb(e as Error); } },
  }));

  const iso = (t: number) => (t && Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : '');
  const outClusters = [...clusters.entries()]
    .filter(([, c]) => c.count >= MIN_CLUSTER && c.weeks.size >= MIN_WEEKS)
    .map(([sig, c]) => {
      const spanWeeks = Math.max(1, (c.last - c.first) / (7 * 86400000));
      return {
        signature: sig, title: sig.charAt(0).toUpperCase() + sig.slice(1), count: c.count, distinctWeeks: c.weeks.size,
        firstSeen: iso(c.first), lastSeen: iso(c.last), tools: [...c.tools.keys()].sort(), perWeek: Math.round((c.count / spanWeeks) * 100) / 100,
      };
    })
    .sort((a, b) => b.count - a.count || a.signature.localeCompare(b.signature)).slice(0, 25);
  const outTools = [...tools.entries()].filter(([, e]) => e.mentions >= 2).map(([slug, e]) => ({
    slug, mentions: e.mentions, conversations: e.convs, lastSeen: iso(e.last),
    abandonedCandidate: e.mentions >= 3 && e.last > 0 && now.getTime() - e.last > 90 * 86400000,
  })).sort((a, b) => b.mentions - a.mentions || a.slug.localeCompare(b.slug));
  const months = maxT ? Math.max(1, Math.round((maxT - minT) / (30 * 86400000))) : 0;
  return { conversations, userMessages, months, clusters: outClusters, tools: outTools };
}

/** A readable stream of conversations.json, whether the upload is the ZIP or the bare JSON file. */
async function jsonStream(filePath: string): Promise<Readable> {
  const fh = await openFile(filePath, 'r');
  const head = Buffer.alloc(4);
  await fh.read(head, 0, 4, 0);
  await fh.close();
  if (head[0] !== 0x50 || head[1] !== 0x4b) return createReadStream(filePath);
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('Not a valid ZIP'));
      let found = false;
      zip.on('entry', (entry: yauzl.Entry) => {
        if (/(^|\/)conversations\.json$/.test(entry.fileName)) {
          found = true;
          zip.openReadStream(entry, (e, s) => (e || !s ? reject(e ?? new Error('Unreadable entry')) : resolve(s)));
        } else zip.readEntry();
      });
      zip.on('end', () => { if (!found) reject(new ExportFormatError('The ZIP has no conversations.json. Upload the export ZIP from ChatGPT Settings > Data controls > Export.')); });
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

export class ExportFormatError extends Error {}
