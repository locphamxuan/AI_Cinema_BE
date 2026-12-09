import type { AiLabelReportEvent } from './ai-label-events';

const COLUMNS: [string, (e: AiLabelReportEvent) => string | number | null][] = [
  ['Thời điểm (giờ Việt Nam)', (e) => vietnamTime(e.at)],
  ['Sự kiện', (e) => e.actionLabel],
  ['Mã sự kiện', (e) => e.action],
  ['Người thực hiện', (e) => e.actorName ?? 'Hệ thống'],
  ['Vai trò', (e) => e.actorRole],
  ['Phim', (e) => e.movieTitle],
  ['Tập', (e) => e.episodeNumber],
  ['Loại nhãn', (e) => e.labelType],
  ['Nội dung nhãn', (e) => e.labelText],
  ['Phiên bản chính sách', (e) => e.policyVersion],
  ['Căn cứ pháp lý', (e) => e.legalBasis],
  ['Chi tiết', (e) => e.detail],
  ['Mã nhật ký', (e) => e.id],
];

/** `YYYY-MM-DD HH:mm:ss` in Vietnam (UTC+7, no daylight saving), the time a regulator reads. */
export function vietnamTime(at: Date): string {
  return new Date(at.getTime() + 7 * 3_600_000).toISOString().replace('T', ' ').slice(0, 19);
}

/** RFC 4180 field; a leading formula character is neutralised so a spreadsheet never runs a label as a formula. */
function field(value: string | number | null): string {
  if (value === null) return '';
  let out = String(value);
  if (/^[=+\-@\t\r]/.test(out)) out = `'${out}`;
  return /[",\r\n]/.test(out) ? `"${out.replace(/"/g, '""')}"` : out;
}

/** The report as CSV, with a BOM so Excel opens the Vietnamese text as UTF-8. */
export function aiLabelReportCsv(events: AiLabelReportEvent[]): string {
  const lines = [COLUMNS.map(([name]) => field(name)).join(',')];
  for (const event of events) lines.push(COLUMNS.map(([, read]) => field(read(event))).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
