import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import yazl from 'yazl';

const WEEK = 7 * 86400;
const PROMPTS = [
  'Draft a follow-up email for unpaid QuickBooks invoices',
  'Summarize new HubSpot leads for the morning huddle',
  'Write the weekly Slack update for the crew',
];

/** One ChatGPT-export conversation with a few user turns. */
export function conversation(i: number, base: number, filler = 0) {
  const prompt = PROMPTS[i % PROMPTS.length];
  const t = base + Math.floor(i / PROMPTS.length) * WEEK;
  const mapping: Record<string, unknown> = {
    root: { id: 'root', message: null, children: ['u1'] },
    u1: { id: 'u1', message: { author: { role: 'user' }, create_time: t, content: { content_type: 'text', parts: [prompt] } } },
    a1: { id: 'a1', message: { author: { role: 'assistant' }, create_time: t + 5, content: { content_type: 'text', parts: ['Sure. '.repeat(10) + 'x'.repeat(filler)] } } },
  };
  return { title: `Chat ${i}`, create_time: t, mapping };
}

/** Writes a ZIP holding conversations.json, generated as a stream (never in memory as a whole). */
export async function writeExportZip(file: string, count: number, opts: { base?: number; filler?: number } = {}) {
  const base = opts.base ?? Math.floor(Date.now() / 1000) - 30 * WEEK;
  let i = -1;
  const src = Readable.from((function* () {
    yield '[';
    for (i = 0; i < count; i++) yield (i ? ',' : '') + JSON.stringify(conversation(i, base, opts.filler ?? 0));
    yield ']';
  })());
  const zip = new yazl.ZipFile();
  zip.addReadStream(src, 'export-2026/conversations.json');
  zip.addBuffer(Buffer.from('<html></html>'), 'export-2026/chat.html');
  zip.end();
  const out = createWriteStream(file);
  zip.outputStream.pipe(out);
  await finished(out);
}
