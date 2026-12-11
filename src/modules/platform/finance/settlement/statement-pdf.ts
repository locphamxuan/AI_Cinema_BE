import PDFDocument from 'pdfkit';
import { pdfText } from 'src/infrastructure/pdf/unicode-font';
import type { detailView } from './statement-view';

type Statement = ReturnType<typeof detailView>;

const LEFT = 50;
const WIDTH = 495;
const VN_DATE = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const money = (amount: bigint) => `${new Intl.NumberFormat('vi-VN').format(amount)} VND`;

const SOURCE_LABEL = { SVOD: 'Gói Tháng', TVOD: 'Mở khóa tập' } as const;

/** One statement line as the PDF table prints it: film/episode, source, basis, net, share, studio part. */
function lineCells(line: Statement['lines'][number]): string[] {
  const what = line.episode ? `${line.movie.title} - Tập ${line.episode.episodeNumber}` : line.movie.title;
  const basis =
    line.source === 'SVOD'
      ? `${line.watchSeconds ?? 0n}/${line.totalWatchSeconds ?? 0n} giây xem`
      : `${line.unlockCount ?? 0} lượt mở khóa`;
  return [
    what,
    SOURCE_LABEL[line.source],
    basis,
    money(line.netVnd),
    `${line.sharePercent}%`,
    money(line.studioShareVnd),
  ];
}

const COLS = [LEFT, LEFT + 150, LEFT + 220, LEFT + 310, LEFT + 390, LEFT + 425];

/**
 * The statement the studio downloads (contract clause 3.7): every line with its basis and contract round, the
 * adjustments, the payments recorded and the totals. No member data is on it.
 */
export function renderStatementPdf(statement: Statement, fontPath: string | null): Promise<Buffer> {
  const text = pdfText(fontPath);
  const doc = new PDFDocument({ size: 'A4', margins: { top: 50, bottom: 50, left: LEFT, right: LEFT } });
  if (fontPath) doc.font(fontPath);
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  doc.fontSize(15).text(text('BẢNG KÊ DOANH THU ĐƯỢC CHIA'), { align: 'center' });
  doc.fontSize(10).text(text(`Số: ${statement.number} — Kỳ: tháng ${statement.period}`), { align: 'center' });
  doc.moveDown().text(text(`Hãng phim: ${statement.studio.name}`));
  if (statement.finalizedAt) doc.text(text(`Ngày chốt: ${VN_DATE.format(statement.finalizedAt)}`));

  doc.moveDown().fontSize(11).text(text('1. Chi tiết theo phim và tập'));
  doc.fontSize(8);
  const row = (cells: string[]) => {
    const y = doc.y;
    cells.forEach((cell, i) =>
      doc.text(text(cell), COLS[i], y, { width: (COLS[i + 1] ?? LEFT + WIDTH) - COLS[i] - 4 }),
    );
    doc.x = LEFT;
    doc.moveDown(0.4);
  };
  row(['Phim / tập', 'Nguồn', 'Căn cứ', 'Doanh thu thuần', 'Tỷ lệ', 'Phần hãng phim']);
  for (const line of statement.lines) row(lineCells(line));
  if (!statement.lines.length) doc.text(text('Không có doanh thu trong kỳ.'), LEFT);
  const contracts = [...new Set(statement.lines.map((l) => l.contract.contractNo))];
  if (contracts.length) doc.text(text(`Hợp đồng áp dụng: ${contracts.join(', ')}`), LEFT);

  doc.moveDown().fontSize(11).text(text('2. Điều chỉnh'), LEFT);
  doc.fontSize(9);
  for (const a of statement.adjustments) doc.text(text(`${money(a.amountVnd)} — ${a.reason}`), { indent: 10 });
  if (!statement.adjustments.length) doc.text(text('Không có.'), { indent: 10 });

  doc.moveDown().fontSize(11).text(text('3. Tổng hợp'));
  doc.fontSize(10);
  for (const [label, amount] of [
    ['Phần chia gói Tháng', statement.svodShareVnd],
    ['Phần chia mở khóa tập', statement.tvodShareVnd],
    ['Điều chỉnh', statement.adjustmentVnd],
    ['Tổng phải trả', statement.totalDueVnd],
    ['Đã thanh toán', statement.paidVnd],
    ['Còn lại', statement.outstandingVnd],
  ] as const) {
    doc.text(text(`${label}: ${money(amount)}`), { indent: 10 });
  }

  doc.moveDown().fontSize(11).text(text('4. Thanh toán đã ghi nhận'));
  doc.fontSize(9);
  for (const p of statement.payments) {
    doc.text(text(`${VN_DATE.format(p.paidOn)} — ${money(p.amountVnd)} — ${p.method}, mã ${p.reference}`), {
      indent: 10,
    });
  }
  if (!statement.payments.length) doc.text(text('Chưa có.'), { indent: 10 });

  doc
    .moveDown()
    .fontSize(8)
    .text(
      text(
        'Doanh thu là giá trị Xu chính thành viên đã chi theo tỷ giá tại thời điểm chi, trừ phần hoàn trả; Xu thưởng không là doanh thu. ' +
          'Bảng kê do Hệ thống AI Cinema lập; việc thanh toán thực hiện bằng chuyển khoản ngoài hệ thống.',
      ),
      { align: 'justify' },
    );
  doc.end();
  return done;
}
