// Zapier task-history CSV -> automation_inventory (runs and failures over the last 30 days per Zap).
// Streamed; only Zap ids, names, statuses and timestamps are read. Header names vary by export, so columns are matched by synonym.
import { createReadStream } from 'node:fs';

export class CsvFormatError extends Error {}

/** Minimal RFC 4180 streaming parser (quoted fields, escaped quotes, newlines inside quotes). */
export async function* csvRows(file: string): AsyncGenerator<string[]> {
  let field = '', row: string[] = [], quoted = false, pendingQuote = false;
  for await (const chunk of createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 16 })) {
    for (const ch of chunk as string) {
      if (quoted) {
        if (pendingQuote) { pendingQuote = false; if (ch === '"') { field += '"'; continue; } quoted = false; }
        else if (ch === '"') { pendingQuote = true; continue; }
        else { field += ch; continue; }
      }
      if (ch === '"' && field === '') { quoted = true; continue; }
      if (ch === ',') { row.push(field); field = ''; continue; }
      if (ch === '\n') { row.push(field.replace(/\r$/, '')); yield row; row = []; field = ''; continue; }
      field += ch;
      if (field.length > 100_000) throw new CsvFormatError('A CSV field is too long.');
    }
  }
  if (pendingQuote) quoted = false;
  if (field || row.length) { row.push(field.replace(/\r$/, '')); yield row; }
}

const COLS = {
  id: ['zap id', 'zap_id', 'zapid', 'root id', 'zap'],
  name: ['zap name', 'zap title', 'zap_title', 'title', 'name'],
  status: ['status', 'task status', 'run status'],
  date: ['date', 'start time', 'started at', 'created at', 'timestamp', 'date (utc)', 'end time'],
};
const find = (header: string[], names: string[]) => header.findIndex((h) => names.includes(h.trim().toLowerCase().replace(/^﻿/, '')));
const FAIL = /error|fail|halt|stopped/i;

export type ZapHistory = { externalId: string; name: string; runs30d: number; failedRuns30d: number; lastRunAt: Date | null };

export async function parseZapierHistory(file: string, now = new Date()): Promise<ZapHistory[]> {
  const from = now.getTime() - 30 * 86400000;
  let idx: Record<keyof typeof COLS, number> | null = null;
  const zaps = new Map<string, ZapHistory>();
  let rows = 0;
  for await (const r of csvRows(file)) {
    if (!idx) {
      idx = { id: find(r, COLS.id), name: find(r, COLS.name), status: find(r, COLS.status), date: find(r, COLS.date) };
      if ((idx.id < 0 && idx.name < 0) || idx.status < 0 || idx.date < 0) throw new CsvFormatError('This CSV is not a Zapier task history export (it needs Zap, status and date columns).');
      continue;
    }
    if (++rows > 2_000_000) break;
    const t = Date.parse(r[idx.date] ?? '');
    if (!Number.isFinite(t) || t < from || t > now.getTime() + 86400000) continue;
    const name = (idx.name >= 0 ? r[idx.name] : '')?.trim() || 'Untitled Zap';
    const id = (idx.id >= 0 ? r[idx.id] : '')?.trim() || `name:${name.toLowerCase()}`;
    const z = zaps.get(id) ?? { externalId: id, name, runs30d: 0, failedRuns30d: 0, lastRunAt: null };
    z.runs30d++;
    if (FAIL.test(r[idx.status] ?? '')) z.failedRuns30d++;
    if (!z.lastRunAt || t > z.lastRunAt.getTime()) z.lastRunAt = new Date(t);
    zaps.set(id, z);
  }
  if (!idx) throw new CsvFormatError('The CSV is empty.');
  return [...zaps.values()].sort((a, b) => b.runs30d - a.runs30d);
}
