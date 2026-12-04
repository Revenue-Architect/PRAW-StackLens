// Google Workspace, read-only: gmail.metadata, calendar.readonly, drive.metadata.readonly.
// gmail.metadata forbids the `q` parameter, so we page newest-first and filter subjects here.
import { mapLimit, providerJson } from '../connectors/http';
import { SUBJECT_FILTER } from './fingerprinter';
import { emptySignals, isTrackerName, isWorkMeeting, MAX_MESSAGES, rruleFrequency, TRACKER_WORDS, type ScanSignals } from './signals';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const PAGE = 500;

export async function scanGoogleWorkspace(accessToken: string, opts: { lookbackDays: number; now?: Date; maxMessages?: number; deadline?: number }): Promise<ScanSignals> {
  const out = emptySignals();
  const now = opts.now ?? new Date();
  const cutoff = now.getTime() - opts.lookbackDays * 86400000;
  const cap = opts.maxMessages ?? MAX_MESSAGES;
  const auth = { headers: { authorization: `Bearer ${accessToken}` } };
  const get = <T>(url: string) => providerJson<T>('google_workspace', url, auth);

  // Mail: ids newest-first, then metadata headers in parallel batches; stop at the lookback date or the cap.
  let pageToken: string | undefined;
  let reachedCutoff = false;
  let outOfTime = false;
  while (!reachedCutoff && out.messagesScanned < cap) {
    if (opts.deadline && Date.now() > opts.deadline) { outOfTime = true; break; }
    const list = await get<{ messages?: { id: string }[]; nextPageToken?: string }>(
      `${GMAIL}/messages?maxResults=${Math.min(PAGE, cap - out.messagesScanned)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
    const ids = (list.messages ?? []).map((m) => m.id);
    if (!ids.length) break;
    const metas = await mapLimit(ids, 10, (id) => get<{ internalDate?: string; payload?: { headers?: { name: string; value: string }[] } }>(
      `${GMAIL}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`));
    for (const m of metas) {
      out.messagesScanned++;
      const t = Number(m.internalDate ?? 0);
      if (t && t < cutoff) { reachedCutoff = true; continue; }
      const h = (n: string) => m.payload?.headers?.find((x) => x.name.toLowerCase() === n)?.value ?? '';
      const subject = h('subject');
      if (!SUBJECT_FILTER.test(subject)) continue; // dropped immediately; never stored
      out.mail.push({ from: h('from'), subject, date: new Date(t || Date.parse(h('date'))) });
    }
    pageToken = list.nextPageToken;
    if (!pageToken) break;
  }
  if (outOfTime) out.warnings.push(`Google: read the newest ${out.messagesScanned.toLocaleString('en-US')} emails before the time limit; older receipts were not checked.`);
  else if (out.messagesScanned >= cap) out.warnings.push(`Google: stopped at the ${cap.toLocaleString('en-US')}-message cap before reaching the lookback date.`);

  // Calendar: recurring series only (titles and frequency, no attendees).
  let calToken: string | undefined;
  const timeMin = new Date(cutoff).toISOString();
  for (let page = 0; page < 10; page++) {
    const cal = await get<{ items?: { summary?: string; recurrence?: string[]; status?: string }[]; nextPageToken?: string }>(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=false&maxResults=250&timeMin=${encodeURIComponent(timeMin)}&fields=items(summary,recurrence,status),nextPageToken${calToken ? `&pageToken=${encodeURIComponent(calToken)}` : ''}`);
    for (const e of cal.items ?? []) {
      if (e.status === 'cancelled' || !e.summary || !isWorkMeeting(e.summary)) continue;
      const f = rruleFrequency(e.recurrence?.find((r) => r.startsWith('RRULE')));
      if (f) out.recurringMeetings.push({ title: e.summary.slice(0, 120), frequency: f });
    }
    calToken = cal.nextPageToken;
    if (!calToken) break;
  }

  // Drive: SOPs and trackers by title (metadata only).
  const nameQ = TRACKER_WORDS.map((w) => `name contains '${w}'`).join(' or ');
  const q = `(${nameQ}) and trashed = false and modifiedTime > '${timeMin}'`;
  const drive = await get<{ files?: { name: string; mimeType: string }[] }>(
    `https://www.googleapis.com/drive/v3/files?pageSize=100&fields=files(name,mimeType)&q=${encodeURIComponent(q)}`);
  for (const f of drive.files ?? []) {
    if (!isTrackerName(f.name)) continue;
    out.trackerFiles.push({ name: f.name.slice(0, 120), kind: f.mimeType.includes('spreadsheet') ? 'spreadsheet' : f.mimeType.includes('document') ? 'document' : 'other' });
  }
  return out;
}
