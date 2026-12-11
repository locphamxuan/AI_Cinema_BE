import { RevenueSource, StatementStatus } from '@prisma/client';
import {
  PAYMENT_STATUS,
  paymentStatus,
  statementNumber,
  statementTotals,
  studioShare,
  svodLines,
  tvodLine,
} from './settlement-calc';

describe('settlement calculation', () => {
  it('rounds the studio share toward zero, so the platform keeps the remainder either way', () => {
    expect(studioShare(1_001n, 33)).toBe(330n);
    expect(studioShare(-1_001n, 33)).toBe(-330n);
    expect(studioShare(5_000n, 0)).toBe(0n);
    expect(studioShare(5_000n, 100)).toBe(5_000n);
  });

  it("splits a film's Monthly-plan share by each contract's watch seconds, the unattributed part staying with the platform", () => {
    const lines = svodLines({ movieId: 'm1', movieShareVnd: 1_000n, totalSeconds: 400n }, [
      { studioId: 's1', contractId: 'c1', sharePercent: 20, seconds: 100n },
      { studioId: 's2', contractId: 'c2', sharePercent: 50, seconds: 200n },
    ]);
    expect(lines).toEqual([
      expect.objectContaining({
        studioId: 's1',
        contractId: 'c1',
        source: RevenueSource.SVOD,
        episodeId: null,
        grossVnd: 250n,
        netVnd: 250n,
        studioShareVnd: 50n,
        watchSeconds: 100n,
        totalWatchSeconds: 400n,
        movieShareVnd: 1_000n,
      }),
      expect.objectContaining({ studioId: 's2', netVnd: 500n, studioShareVnd: 250n }),
    ]);
  });

  it('gives the whole film share to its only contract when every second is attributed, rounding included', () => {
    const lines = svodLines({ movieId: 'm1', movieShareVnd: 100n, totalSeconds: 3n }, [
      { studioId: 's1', contractId: 'c1', sharePercent: 30, seconds: 1n },
      { studioId: 's1', contractId: 'c2', sharePercent: 30, seconds: 2n },
    ]);
    expect(lines.reduce((sum, l) => sum + l.netVnd, 0n)).toBe(100n);
  });

  it('nets the refunds of an episode and shares the rest, even when the month is negative', () => {
    const sales = {
      studioId: 's1',
      contractId: 'c1',
      sharePercent: 25,
      movieId: 'm1',
      episodeId: 'e1',
      unlockCount: 3,
      grossVnd: 9_000n,
      refundVnd: 3_000n,
    };
    expect(tvodLine(sales)).toMatchObject({
      source: RevenueSource.TVOD,
      episodeId: 'e1',
      netVnd: 6_000n,
      studioShareVnd: 1_500n,
      unlockCount: 3,
    });
    expect(tvodLine({ ...sales, grossVnd: 0n, unlockCount: 0 })).toMatchObject({
      netVnd: -3_000n,
      studioShareVnd: -750n,
    });
  });

  it('totals the lines by source and adds the adjustments', () => {
    expect(
      statementTotals(
        [
          { source: RevenueSource.SVOD, studioShareVnd: 100n },
          { source: RevenueSource.TVOD, studioShareVnd: 40n },
          { source: RevenueSource.TVOD, studioShareVnd: -10n },
        ],
        [{ amountVnd: -50n }, { amountVnd: 5n }],
      ),
    ).toEqual({ svodShareVnd: 100n, tvodShareVnd: 30n, adjustmentVnd: -45n, totalDueVnd: 85n });
  });

  it('numbers a statement by month and studio', () => {
    expect(statementNumber('2026-12', '9f2b4c6e-1111-4222-8333-444455556666')).toBe('SK-202612-9F2B4C6E');
  });

  it('derives the payment status, holding a disputed statement', () => {
    const base = { status: StatementStatus.FINALIZED, totalDueVnd: 1_000n, paidVnd: 0n };
    expect(paymentStatus(base)).toBe(PAYMENT_STATUS.UNPAID);
    expect(paymentStatus({ ...base, paidVnd: 400n })).toBe(PAYMENT_STATUS.PARTIALLY_PAID);
    expect(paymentStatus({ ...base, paidVnd: 1_000n })).toBe(PAYMENT_STATUS.PAID);
    expect(paymentStatus({ ...base, status: StatementStatus.DISPUTED })).toBe(PAYMENT_STATUS.ON_HOLD);
    expect(paymentStatus({ ...base, totalDueVnd: -5n })).toBe(PAYMENT_STATUS.NOTHING_DUE);
  });
});
