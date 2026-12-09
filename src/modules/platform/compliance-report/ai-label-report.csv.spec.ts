import { aiLabelReportCsv, vietnamTime } from './ai-label-report.csv';
import type { AiLabelReportEvent } from './ai-label-events';

const event: AiLabelReportEvent = {
  id: 'log-1',
  at: new Date('2026-12-05T17:30:00Z'),
  action: 'AI_LABEL_APPLIED',
  actionLabel: 'Gắn / đổi nhãn AI',
  actorName: null,
  actorRole: null,
  movieId: 'movie-1',
  movieTitle: 'Phim "A", phần 2',
  episodeId: 'ep-1',
  episodeNumber: 3,
  labelType: 'AI_GENERATED',
  labelText: '=HYPERLINK("x") AI',
  policyVersion: '1.0',
  legalBasis: null,
  detail: null,
};

describe('aiLabelReportCsv', () => {
  it('reads the time in Vietnam', () => {
    expect(vietnamTime(event.at)).toBe('2026-12-06 00:30:00');
  });

  it('writes a BOM, a Vietnamese header and one escaped line per event', () => {
    const csv = aiLabelReportCsv([event]);
    expect(csv.startsWith('\uFEFFThời điểm (giờ Việt Nam),Sự kiện,')).toBe(true);
    const line = csv.split('\r\n')[1];
    expect(line).toContain('2026-12-06 00:30:00,Gắn / đổi nhãn AI,AI_LABEL_APPLIED,Hệ thống,,"Phim ""A"", phần 2",3,');
    // A label starting like a formula is kept as text.
    expect(line).toContain(`"'=HYPERLINK(""x"") AI"`);
    expect(csv.endsWith('\r\n')).toBe(true);
  });
});
