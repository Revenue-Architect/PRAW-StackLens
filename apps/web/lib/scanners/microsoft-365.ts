// Microsoft 365, read-only: Mail.ReadBasic, Calendars.Read, Files.Read.All (Graph v1.0).
import { providerJson } from '../connectors/http';
import { AllowlistViolation } from '../connectors/allowlist';
import { SUBJECT_FILTER } from './fingerprinter';
import { emptySignals, isTrackerName, isWorkMeeting, MAX_MESSAGES, TRACKER_WORDS, type Frequency, type ScanSignals } from './signals';

const GRAPH = 'https://graph.microsoft.com/v1.0';

export async function scanMicrosoft365(accessToken: string, opts: { lookbackDays: number; now?: Date; maxMessages?: number; deadline?: number }): Promise<ScanSignals> {
  const out = emptySignals();
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - opts.lookbackDays * 86400000).toISOString();
  const cap = opts.maxMessages ?? MAX_MESSAGES;
  const get = <T>(url: string, expectedPath: string) => {
    const u = new URL(url);
    if (u.origin !== 'https://graph.microsoft.com' || u.pathname !== `/v1.0${expectedPath}` || u.username || u.password) {
      throw new AllowlistViolation('Microsoft 365 returned an unexpected pagination URL');
    }
    return providerJson<T>('microsoft_365', u.href, { headers: { authorization: `Bearer ${accessToken}` }, redirect: 'error' });
  };

  let url: string | undefined = `${GRAPH}/me/messages?$select=from,subject,receivedDateTime&$filter=${encodeURIComponent(`receivedDateTime ge ${since}`)}&$orderby=receivedDateTime desc&$top=100`;
  let outOfTime = false;
  while (url && out.messagesScanned < cap) {
    if (opts.deadline && Date.now() > opts.deadline) { outOfTime = true; break; }
    const page: { value?: { from?: { emailAddress?: { name?: string; address?: string } }; subject?: string; receivedDateTime?: string }[]; '@odata.nextLink'?: string } = await get(url, '/me/messages');
    for (const m of page.value ?? []) {
      out.messagesScanned++;
      const subject = m.subject ?? '';
      if (!SUBJECT_FILTER.test(subject)) continue;
      const a = m.from?.emailAddress;
      out.mail.push({ from: a?.name ? `${a.name} <${a.address ?? ''}>` : a?.address ?? '', subject, date: new Date(m.receivedDateTime ?? 0) });
      if (out.messagesScanned >= cap) break;
    }
    url = page['@odata.nextLink'];
  }
  if (outOfTime) out.warnings.push(`Microsoft 365: read the newest ${out.messagesScanned.toLocaleString('en-US')} emails before the time limit; older receipts were not checked.`);
  else if (out.messagesScanned >= cap && url) out.warnings.push(`Microsoft 365: stopped at the ${cap.toLocaleString('en-US')}-message cap before reaching the lookback date.`);

  let ev: string | undefined = `${GRAPH}/me/events?$filter=${encodeURIComponent("type eq 'seriesMaster'")}&$select=subject,recurrence,isCancelled&$top=100`;
  for (let p = 0; ev && p < 10; p++) {
    const page: { value?: { subject?: string; isCancelled?: boolean; recurrence?: { pattern?: { type?: string; interval?: number } } }[]; '@odata.nextLink'?: string } = await get(ev, '/me/events');
    for (const e of page.value ?? []) {
      if (e.isCancelled || !e.subject || !isWorkMeeting(e.subject)) continue;
      const t = e.recurrence?.pattern?.type ?? '';
      const interval = e.recurrence?.pattern?.interval ?? 1;
      const f: Frequency | null = t === 'daily' ? 'daily' : t === 'weekly' ? (interval >= 2 ? 'biweekly' : 'weekly') : t.includes('onthly') ? 'monthly' : null;
      if (f) out.recurringMeetings.push({ title: e.subject.slice(0, 120), frequency: f });
    }
    ev = page['@odata.nextLink'];
  }

  const seen = new Set<string>();
  for (const w of ['sop', 'tracker', 'checklist', 'process', 'template'].filter((x) => TRACKER_WORDS.includes(x))) {
    const path = `/me/drive/root/search(q='${w}')`;
    const page = await get<{ value?: { name: string; file?: { mimeType?: string }; folder?: unknown }[] }>(`${GRAPH}${path}?$select=name,file,folder&$top=50`, path);
    for (const f of page.value ?? []) {
      if (f.folder || seen.has(f.name) || !isTrackerName(f.name)) continue;
      seen.add(f.name);
      const mt = f.file?.mimeType ?? '';
      out.trackerFiles.push({ name: f.name.slice(0, 120), kind: /sheet|excel/.test(mt) || /\.xlsx?$/i.test(f.name) ? 'spreadsheet' : /word|document/.test(mt) || /\.docx?$/i.test(f.name) ? 'document' : 'other' });
    }
  }
  return out;
}
