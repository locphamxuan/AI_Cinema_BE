import PDFDocument from 'pdfkit';
import { pdfText } from 'src/infrastructure/pdf/unicode-font';

interface BriefEpisode {
  episodeNumber: number;
  seasonNumber: number;
  title: string;
  targetDurationSeconds: number;
  dueDate: Date | null;
}

export interface BriefContent {
  movieTitle: string;
  /** What is handed off: the whole project or one season. */
  scope: string;
  studioName: string;
  studioContact: string | null;
  contactName: string;
  contactEmail: string;
  ideaDescription: string;
  genres: string[];
  /** Contract value offered, in VND; the commission on episode unlocks comes on top. */
  offeredFeeVnd: number;
  episodes: BriefEpisode[];
  issuedAt: Date;
}

export const formatVnd = (amount: number) => `${new Intl.NumberFormat('vi-VN').format(amount)} VND`;
const minutes = (seconds: number) => `${Math.round((seconds / 60) * 10) / 10} phút`;
const day = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : '-');

/** The brief PDF sent to the studio (BR-11): the order, its fee in VND, and every episode deadline. */
export function renderBriefPdf(brief: BriefContent, fontPath: string | null): Promise<Buffer> {
  const text = pdfText(fontPath);
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Brief - ${brief.movieTitle}` } });
  if (fontPath) doc.font(fontPath);

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  doc.fontSize(18).text(text(`ĐƠN ĐẶT HÀNG SẢN XUẤT PHIM - ${brief.movieTitle}`));
  doc
    .moveDown(0.5)
    .fontSize(10)
    .text(text(`Ngày phát hành brief: ${day(brief.issuedAt)}`));
  doc.moveDown();
  doc.fontSize(12).text(text(`Studio: ${brief.studioName}${brief.studioContact ? ` (${brief.studioContact})` : ''}`));
  doc.text(text(`Phạm vi bàn giao: ${brief.scope}`));
  doc.text(text(`Đầu mối AI Cinema: ${brief.contactName} - ${brief.contactEmail}`));
  doc.text(text(`Thể loại: ${brief.genres.join(', ')}`));
  doc.text(
    text(
      `Giá trị hợp đồng đề xuất: ${formatVnd(brief.offeredFeeVnd)} (trọn gói, cộng hoa hồng mở khóa tập theo hợp đồng)`,
    ),
  );
  doc.moveDown().fontSize(13).text(text('Ý tưởng phim'));
  doc.fontSize(11).text(text(brief.ideaDescription), { align: 'justify' });

  doc.moveDown().fontSize(13).text(text('Danh sách tập và hạn giao'));
  doc.fontSize(11);
  for (const episode of brief.episodes) {
    doc.text(
      text(
        `Mùa ${episode.seasonNumber} · Tập ${episode.episodeNumber}: ${episode.title} - ${minutes(episode.targetDurationSeconds)} - hạn ${day(episode.dueDate)}`,
      ),
    );
  }

  doc
    .moveDown()
    .fontSize(9)
    .text(
      text(
        'Yêu cầu bàn giao: mỗi tập kèm khai báo AI (công cụ, phần do AI tạo, cam kết không mô phỏng người thật và không dùng tác phẩm có bản quyền).',
      ),
    );
  doc.end();
  return done;
}
