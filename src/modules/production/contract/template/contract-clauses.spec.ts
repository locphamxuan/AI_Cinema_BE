import { articles, episodeCount, money, type ContractDraft } from './contract-clauses';
import { DRAFT } from './template.fixtures';

const article3 = (draft: ContractDraft) => articles(draft).find(([heading]) => heading.startsWith('Điều 3'))![1];

describe('contract clauses', () => {
  it('has the 14 articles and fills in the project and the court place', () => {
    const all = articles(DRAFT);
    expect(all).toHaveLength(14);
    expect(all[0][1][0]).toContain('"Giấc Mơ Số" thể loại Tâm lý, phân loại T13, gồm 2 tập');
    expect(all[12][1][1]).toContain('Thành phố Hồ Chí Minh');
  });

  it('prices the contract the studio receives at the offered value and says another price may be proposed', () => {
    const lines = article3(DRAFT);
    expect(lines[0]).toContain(`${money(200_000_000)}, bằng giá trị Bên A đề nghị`);
    expect(lines[1]).toContain(`Giá trị Bên A đề nghị khi gửi Hợp đồng là ${money(200_000_000)}`);
    expect(lines[1]).toContain('đề xuất mức giá khác');
    expect(lines.filter((line) => line.includes('Đợt'))).toEqual([
      expect.stringContaining(`Đợt 1: 30% giá trị Hợp đồng, tương đương ${money(60_000_000)}`),
      expect.stringContaining(`Đợt 2: 40% giá trị Hợp đồng, tương đương ${money(80_000_000)}`),
      expect.stringContaining(`Đợt 3: 30% giá trị Hợp đồng, tương đương ${money(60_000_000)}`),
    ]);
  });

  it('states another agreed cost with its words, without calling it the offered value', () => {
    const lines = article3({ ...DRAFT, costVnd: 170_000_000, costInWords: 'Một trăm bảy mươi triệu đồng' });
    expect(lines[0]).toContain(`${money(170_000_000)} (Bằng chữ: Một trăm bảy mươi triệu đồng), là chi phí`);
    expect(lines[0]).not.toContain('bằng giá trị Bên A đề nghị');
  });

  it('prints the revenue shares of the round, from the publish date, settled monthly with 7 days to answer', () => {
    const lines = article3({ ...DRAFT, svodSharePercent: 15, tvodSharePercent: 0 });
    const share = lines.join('\n');
    expect(share).toContain('3.6. Ngoài giá trị Hợp đồng, Bên B được chia doanh thu');
    expect(share).toContain('kể từ ngày tập phim được phát hành');
    expect(share).toContain('15% phần doanh thu gói Tháng');
    expect(share).toContain('0% doanh thu mở khóa từng tập');
    expect(share).toContain('không trừ phí cổng thanh toán');
    expect(share).toContain('3.7. Doanh thu được chia quyết toán hằng tháng');
    expect(share).toContain('trong 07 ngày');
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
