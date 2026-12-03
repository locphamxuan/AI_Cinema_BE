import { firstFreeCode, planCodeFrom } from './plan-code';

describe('plan code from its name (Admin types the name only)', () => {
  it('drops accents, spaces and signs', () => {
    expect(planCodeFrom('Gói Tháng Đặc Biệt')).toBe('goi_thang_dac_biet');
    expect(planCodeFrom('  Premium  +  4K!! ')).toBe('premium_4k');
  });

  it('always gives a code the API accepts, even from a name of signs only', () => {
    expect(planCodeFrom('!!!')).toBe('goi_thang');
    expect(planCodeFrom('A')).toBe('goi_a');
    expect(planCodeFrom('x'.repeat(80))).toHaveLength(40);
    expect(planCodeFrom('Gói Tháng Đặc Biệt')).toMatch(/^[A-Za-z0-9_-]{2,50}$/);
  });

  it('adds a number when the code is taken', () => {
    expect(firstFreeCode('goi_thang', [])).toBe('goi_thang');
    expect(firstFreeCode('goi_thang', ['goi_thang', 'goi_thang_2'])).toBe('goi_thang_3');
  });
});
