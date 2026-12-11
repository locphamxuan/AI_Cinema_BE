import { BadRequestException } from '@nestjs/common';
import { assertNewOffer, commissionOf, defaultCommission, describeOffer } from './contract-share';

const SETTINGS = { defaultCommissionPercent: 25 };

describe('contract commission', () => {
  it('reads the default commission from the settings', () => {
    expect(defaultCommission(SETTINGS)).toEqual({ defaultCommissionPercent: 25 });
  });

  it('prints the default on a round without a commission and its own one otherwise', () => {
    expect(commissionOf({ commissionPercent: null }, SETTINGS)).toBe(25);
    expect(commissionOf({ commissionPercent: 0 }, SETTINGS)).toBe(0);
    expect(commissionOf({ commissionPercent: 80 }, SETTINGS)).toBe(80);
  });

  it('refuses a counter-offer equal to the round, accepts one changing the cost or the commission', () => {
    const round = { costVnd: 150_000_000n, commissionPercent: 25 };
    const same = { costVnd: 150_000_000, commissionPercent: 25 };
    expect(() => assertNewOffer(round, same)).toThrow(BadRequestException);
    expect(() => assertNewOffer(round, { ...same, costVnd: 140_000_000 })).not.toThrow();
    expect(() => assertNewOffer(round, { ...same, commissionPercent: 70 })).not.toThrow();
    expect(() => assertNewOffer({ costVnd: null, commissionPercent: null }, same)).not.toThrow();
  });

  it('words an offer for the notifications', () => {
    expect(describeOffer({ costVnd: 150_000_000, commissionPercent: 25 })).toBe(
      `${new Intl.NumberFormat('vi-VN').format(150_000_000)} VND, hoa hồng 25% doanh thu mở khóa tập`,
    );
  });
});
