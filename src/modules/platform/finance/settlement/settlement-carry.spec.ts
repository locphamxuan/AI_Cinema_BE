import { AdjustmentKind, RevenueSource, SettlementPeriodStatus } from '@prisma/client';
import { systemAdjustments } from './settlement-carry';

const FINALIZED_AT = new Date('2026-11-05T00:00:00.000Z');

function tx() {
  return {
    studioStatement: { findMany: jest.fn().mockResolvedValue([]) },
    settlementPeriod: { findMany: jest.fn().mockResolvedValue([]) },
    revenueAllocation: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
    statementLine: { findMany: jest.fn().mockResolvedValue([]) },
    statementAdjustment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountVnd: null } }) },
  };
}

const svodLine = (over: Record<string, unknown> = {}) => ({
  id: 'l1',
  movieId: 'm1',
  sharePercent: 50,
  watchSeconds: 300n,
  totalWatchSeconds: 400n,
  statement: { id: 'st-oct', studioId: 's1', number: 'SK-202610-S1', svodShareVnd: 300n },
  source: RevenueSource.SVOD,
  ...over,
});

describe('systemAdjustments', () => {
  it('carries a negative finalized statement forward once', async () => {
    const db = tx();
    db.studioStatement.findMany.mockResolvedValue([
      { id: 'st-oct', studioId: 's1', number: 'SK-202610-S1', totalDueVnd: -1_200n },
    ]);
    await expect(systemAdjustments(db as never, '2026-11')).resolves.toEqual([
      {
        studioId: 's1',
        kind: AdjustmentKind.CARRY_OVER,
        amountVnd: -1_200n,
        reason: 'Chuyển số âm của bảng kê SK-202610-S1 sang kỳ sau',
        sourceStatementId: 'st-oct',
      },
    ]);
    const [{ where }] = db.studioStatement.findMany.mock.calls[0] as [{ where: Record<string, unknown> }];
    expect(where).toMatchObject({ period: { lt: '2026-11' }, totalDueVnd: { lt: 0 } });
  });

  it('leaves a finalized month alone while BR-48 did not share it again', async () => {
    const db = tx();
    db.settlementPeriod.findMany.mockResolvedValue([{ period: '2026-10', finalizedAt: FINALIZED_AT }]);
    await expect(systemAdjustments(db as never, '2026-11')).resolves.toEqual([]);
    expect(db.revenueAllocation.count).toHaveBeenCalledWith({
      where: { period: '2026-10', createdAt: { gt: FINALIZED_AT } },
    });
    expect(db.statementLine.findMany).not.toHaveBeenCalled();
  });

  it('adjusts by the difference when a finalized month was shared again, net of earlier corrections', async () => {
    const db = tx();
    db.settlementPeriod.findMany.mockResolvedValue([{ period: '2026-10', finalizedAt: FINALIZED_AT }]);
    db.revenueAllocation.count.mockResolvedValue(1);
    db.statementLine.findMany.mockResolvedValue([svodLine()]);
    // The film's share fell from 800 to 400 after a refund: the studio's 3/4 at 50% falls from 300 to 150.
    db.revenueAllocation.findMany.mockResolvedValue([{ movieId: 'm1', allocatedVnd: 400n }]);
    db.statementAdjustment.aggregate.mockResolvedValue({ _sum: { amountVnd: -50n } });

    await expect(systemAdjustments(db as never, '2026-11')).resolves.toEqual([
      expect.objectContaining({
        studioId: 's1',
        kind: AdjustmentKind.SVOD_RECALCULATION,
        amountVnd: -100n,
        sourceStatementId: 'st-oct',
      }),
    ]);
    expect(db.settlementPeriod.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { period: { lt: '2026-11' }, status: SettlementPeriodStatus.FINALIZED } }),
    );
  });

  it('adds nothing when the recalculated share is what was already settled', async () => {
    const db = tx();
    db.settlementPeriod.findMany.mockResolvedValue([{ period: '2026-10', finalizedAt: FINALIZED_AT }]);
    db.revenueAllocation.count.mockResolvedValue(1);
    db.statementLine.findMany.mockResolvedValue([svodLine()]);
    db.revenueAllocation.findMany.mockResolvedValue([{ movieId: 'm1', allocatedVnd: 800n }]);
    await expect(systemAdjustments(db as never, '2026-11')).resolves.toEqual([]);
  });
});
