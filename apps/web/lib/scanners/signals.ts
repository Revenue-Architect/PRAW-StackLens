// Normalized scanner output, shared by every provider scanner.
import type { MailHeader } from './fingerprinter';

export type Frequency = 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'ad_hoc';
export type ScanSignals = {
  mail: MailHeader[];                       // already filtered to billing/welcome subjects; never persisted raw
  messagesScanned: number;
  recurringMeetings: { title: string; frequency: Frequency }[];
  trackerFiles: { name: string; kind: 'spreadsheet' | 'document' | 'other' }[];
  vendorTools: { name: string; transactions: number }[];  // accounting vendor list (QuickBooks)
  warnings: string[];
};
export const emptySignals = (): ScanSignals => ({ mail: [], messagesScanned: 0, recurringMeetings: [], trackerFiles: [], vendorTools: [], warnings: [] });

export const MAX_MESSAGES = 5000;
export const TRACKER_WORDS = ['sop', 'tracker', 'checklist', 'process', 'procedure', 'log', 'template', 'pipeline', 'schedule', 'intake'];
const PERSONAL = /\b(lunch|gym|birthday|holiday|vacation|ooo|out of office|focus time|commute|dentist|doctor|pickup|school)\b/i;

export const isWorkMeeting = (title: string) => !!title.trim() && !PERSONAL.test(title);
export const isTrackerName = (name: string) => TRACKER_WORDS.some((w) => new RegExp(`\\b${w}s?\\b`, 'i').test(name));

export function rruleFrequency(rule: string | undefined): Frequency | null {
  if (!rule) return null;
  const freq = /FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/i.exec(rule)?.[1]?.toUpperCase();
  const interval = Number(/INTERVAL=(\d+)/i.exec(rule)?.[1] ?? 1);
  if (freq === 'DAILY') return 'daily';
  if (freq === 'WEEKLY') return interval >= 2 ? 'biweekly' : 'weekly';
  if (freq === 'MONTHLY') return 'monthly';
  return null;
}
