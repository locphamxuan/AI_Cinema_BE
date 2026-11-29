import { PolicyType } from '@prisma/client';

/** The platform's three accounts; a new one signs in with SEED_USER_PASSWORD until its owner changes it. */
export const SEED_POLICIES = [
  {
    name: 'Quy định gắn nhãn nội dung do AI tạo',
    type: PolicyType.AI_LABELING,
    version: '1.0.0',
    documentReference: 'Điều 44 Luật số 134/2025/QH15 và Điều 18 Nghị định số 142/2026/NĐ-CP',
    content: [
      'Mọi tập phim có phần do AI tạo hoặc chỉnh sửa phải được gắn nhãn rõ ràng khi phát cho người xem (Điều 44 Luật số 134/2025/QH15).',
      '- Nhãn hiện trên màn hình ở mọi tập đã phát hành.',
      '- Thông tin phim trong danh mục luôn ghi rõ là nội dung do AI tạo.',
      '- Content Manager kiểm tra nhãn trước khi tập được công khai.',
      '- Mọi lần gắn hoặc đổi nhãn đều được ghi lại.',
    ].join('\n'),
  },
  {
    name: 'Thông báo theo Nghị định 142 và người, sự kiện có thật',
    type: PolicyType.LEGAL,
    version: '1.0.0',
    documentReference: 'Nghị định số 142/2026/NĐ-CP',
    content: [
      'Nội dung dễ khiến người xem nhầm với người thật hoặc sự kiện thật phải kèm thông báo rõ ràng (Nghị định số 142/2026/NĐ-CP).',
      '- Không mô phỏng người có danh tính thật.',
      '- Nếu tập có chi tiết dễ gây hiểu nhầm, ghi rõ chỗ đó khi kiểm tra.',
    ].join('\n'),
  },
  {
    name: 'Quy định an toàn nội dung',
    type: PolicyType.CONTENT_POLICY,
    version: '1.0.0',
    documentReference: 'Luật An ninh mạng 2018 và quy định nội dung số',
    content: [
      'Tập phim không được chứa:',
      '- Bạo lực cực đoan.',
      '- Nội dung khiêu dâm.',
      '- Lời lẽ kích động thù hận.',
      '- Nội dung vi phạm pháp luật.',
    ].join('\n'),
  },
];
