import { articles, episodeCount, money, type ContractDraft } from './contract-clauses';
import { DRAFT } from './template.fixtures';

const article3 = (draft: ContractDraft) => articles(draft).find(([heading]) => heading.startsWith('Điều 3'))![1];

describe('contract clauses', () => {
  it('has the 15 articles and fills in the project and the court place', () => {
    const all = articles(DRAFT);
    expect(all).toHaveLength(15);
    expect(all[0][1][0]).toContain('"Giấc Mơ Số" thể loại Tâm lý, phân loại T13, gồm 2 tập');
    expect(all[13][1][1]).toContain('Thành phố Hồ Chí Minh');
  });

  it('prices the contract the studio receives at the offered value and says another price may be proposed', () => {
    const lines = article3(DRAFT);
    expect(lines[0]).toContain(`${money(200_000_000)}, bằng giá trị Bên A đề nghị`);
    expect(lines[1]).toContain(`Giá trị Bên A đề nghị khi gửi Hợp đồng là ${money(200_000_000)}`);
    expect(lines[1]).toContain('đề xuất mức giá khác');
  });

  it('pays the whole contract value once, after the last episode is accepted, without an advance', () => {
    const payment = article3(DRAFT).find((line) => line.startsWith('3.3.'));
    expect(payment).toContain(`một lần toàn bộ giá trị Hợp đồng (${money(200_000_000)})`);
    expect(payment).toContain('nghiệm thu tập cuối cùng');
    expect(article3(DRAFT).join('\n')).not.toContain('Đợt');
  });

  it('states another agreed cost with its words, without calling it the offered value', () => {
    const lines = article3({ ...DRAFT, costVnd: 170_000_000, costInWords: 'Một trăm bảy mươi triệu đồng' });
    expect(lines[0]).toContain(`${money(170_000_000)} (Bằng chữ: Một trăm bảy mươi triệu đồng), là chi phí`);
    expect(lines[0]).not.toContain('bằng giá trị Bên A đề nghị');
  });

  it('prints the commission of the round on episode unlocks, reconciled every month outside the system', () => {
    const text = article3({ ...DRAFT, commissionPercent: 35 }).join('\n');
    expect(text).toContain(
      '3.6. Ngoài giá trị Hợp đồng, Bên B được hưởng hoa hồng 35% doanh thu mở khóa từng tập phim',
    );
    expect(text).toContain('kể từ ngày tập phim được phát hành');
    expect(text).toContain('Doanh thu gói Tháng thuộc về Bên A, không tính hoa hồng');
    expect(text).toContain('không trừ phí cổng thanh toán');
    expect(text).toContain('Trước ngày 10 hằng tháng, hai bên đối soát hoa hồng của tháng trước');
    expect(text).not.toContain('số đã thanh toán');
    expect(text).not.toContain('bảng kê');
  });

  it('covers the script and AI assets, the contract term and the film after an early end', () => {
    const all = articles(DRAFT);
    const text = (n: number) => all.find(([heading]) => heading.startsWith(`Điều ${n}.`))![1].join('\n');
    expect(text(7)).toContain('7.4. Kịch bản Final');
    expect(text(7)).toContain('công cụ trí tuệ nhân tạo');
    expect(text(12)).toContain('Thời hạn khai thác');
    expect(text(13)).toContain('13.5. Khi Hợp đồng chấm dứt trước hạn');
    expect(text(15)).toContain('Hợp đồng gồm 15 điều');
  });

  it('counts seasons too when the film has them (annex grouped by season)', () => {
    expect(episodeCount(DRAFT.episodes)).toBe('2 tập');
    const seasons = [
      { ...DRAFT.episodes[0], season: 1 },
      { ...DRAFT.episodes[1], season: 2, number: 1 },
    ];
    expect(episodeCount(seasons)).toBe('2 mùa, 2 tập');
    const definition = articles({ ...DRAFT, episodes: seasons })[0][1][0];
    expect(definition).toContain('gồm 2 mùa, 2 tập do Bên B');
  });
});
