import { BadRequestException } from '@nestjs/common';
import {
  assertNewOffer,
  assertSharesWithinCeiling,
  describeOffer,
  sameShares,
  shareLimits,
  sharesOf,
} from './contract-share';

const SETTINGS = {
  defaultSvodSharePercent: 20,
  defaultTvodSharePercent: 25,
  maxSvodSharePercent: 40,
  maxTvodSharePercent: 50,
};

describe('contract revenue shares', () => {
  it('reads the defaults and ceilings from the settings', () => {
    expect(shareLimits(SETTINGS)).toEqual({
      defaults: { svodSharePercent: 20, tvodSharePercent: 25 },
      max: { svodSharePercent: 40, tvodSharePercent: 50 },
    });
  });

  it('prints the defaults on a round without shares and its own shares otherwise', () => {
    expect(sharesOf({ svodSharePercent: null, tvodSharePercent: null }, SETTINGS)).toEqual({
      svodSharePercent: 20,
      tvodSharePercent: 25,
    });
    expect(sharesOf({ svodSharePercent: 0, tvodSharePercent: 35 }, SETTINGS)).toEqual({
      svodSharePercent: 0,
      tvodSharePercent: 35,
    });
  });

  it('compares two pairs of shares', () => {
    expect(sameShares({ svodSharePercent: 1, tvodSharePercent: 2 }, { svodSharePercent: 1, tvodSharePercent: 2 })).toBe(
      true,
    );
    expect(sameShares({ svodSharePercent: 1, tvodSharePercent: 2 }, { svodSharePercent: 1, tvodSharePercent: 3 })).toBe(
      false,
    );
  });

  it('refuses a share above its ceiling, with the ceilings in the details', () => {
    expect(() => assertSharesWithinCeiling({ svodSharePercent: 40, tvodSharePercent: 50 }, SETTINGS)).not.toThrow();
    for (const shares of [
      { svodSharePercent: 41, tvodSharePercent: 0 },
      { svodSharePercent: 0, tvodSharePercent: 51 },
    ]) {
      try {
        assertSharesWithinCeiling(shares, SETTINGS);
        throw new Error('expected a refusal');
      } catch (error) {
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getResponse()).toMatchObject({
          details: { reason: 'SHARE_ABOVE_CEILING', max: { svodSharePercent: 40, tvodSharePercent: 50 } },
        });
      }
    }
  });

  it('refuses a counter-offer equal to the round, accepts one changing the cost or a share', () => {
    const round = { costVnd: 150_000_000n, svodSharePercent: 20, tvodSharePercent: 25 };
    const same = { costVnd: 150_000_000, svodSharePercent: 20, tvodSharePercent: 25 };
    expect(() => assertNewOffer(round, same)).toThrow(BadRequestException);
    expect(() => assertNewOffer(round, { ...same, costVnd: 140_000_000 })).not.toThrow();
    expect(() => assertNewOffer(round, { ...same, svodSharePercent: 30 })).not.toThrow();
    expect(() => assertNewOffer(round, { ...same, tvodSharePercent: 10 })).not.toThrow();
    expect(() => assertNewOffer({ costVnd: null, svodSharePercent: null, tvodSharePercent: null }, same)).not.toThrow();
  });

  it('words an offer for the notifications', () => {
    expect(describeOffer({ costVnd: 150_000_000, svodSharePercent: 20, tvodSharePercent: 25 })).toBe(
      `${new Intl.NumberFormat('vi-VN').format(150_000_000)} VND, chia 20% gói Tháng và 25% mở khóa tập`,
    );
  });
});
