import { ConflictException, NotFoundException } from '@nestjs/common';
import { AdjustmentKind, RevenueSource, SettlementPeriodStatus, StatementStatus } from '@prisma/client';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { SettlementService } from './settlement.service';

const NOW = new Date('2026-12-02T03:00:00.000Z');
const SALES = {
  studioId: 's1',
  contractId: 'c1',
  sharePercent: 25,
  movieId: 'm1',
  episodeId: 'e1',
  unlockCount: 2,
  grossVnd: 8_000n,
  refundVnd: 0n,
};

function setup() {
  const tx = {
    $queryRaw: jest.fn(),
    settlementPeriod: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({ status: SettlementPeriodStatus.DRAFT }),
      upsert: jest.fn(),
      update: jest.fn(),
    },
    studioStatement: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
      upsert: jest.fn().mockResolvedValue({ id: 'st1' }),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    statementLine: { deleteMany: jest.fn(), createMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    statementAdjustment: { deleteMany: jest.fn(), createMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    revenueAllocation: { count: jest.fn() },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  const source = {
    episodeSales: jest.fn().mockResolvedValue([]),
    movieShares: jest.fn().mockResolvedValue([]),
    contractWatches: jest.fn().mockResolvedValue(new Map()),
  };
  const notifications = { notify: jest.fn(), studioAccountIds: jest.fn().mockResolvedValue(['u-studio']) };
  const audit = { record: jest.fn() };
  const service = new SettlementService(prisma as never, source as never, notifications as never, audit as never);
  return { tx, prisma, source, notifications, audit, service };
}

describe('SettlementService.recalculate', () => {
  it('only settles a month that is over', async () => {
    const { service, source } = setup();
    await expect(service.recalculate('2026-12', 'admin', NOW)).rejects.toMatchObject({
      response: { details: { reason: 'PERIOD_NOT_OVER' } },
    });
    expect(source.episodeSales).not.toHaveBeenCalled();
  });

  it('does not open a month nobody earned in', async () => {
    const { service, tx } = setup();
    await expect(service.recalculate('2026-11', null, NOW)).resolves.toEqual({ statements: 0 });
    expect(tx.settlementPeriod.upsert).not.toHaveBeenCalled();
  });

  it("stores each studio's lines, leaves a 0% source out and refreshes the totals", async () => {
    const { service, tx, source, audit } = setup();
    source.episodeSales.mockResolvedValue([SALES, { ...SALES, episodeId: 'e2', sharePercent: 0 }]);
    tx.statementLine.findMany.mockResolvedValue([{ source: RevenueSource.TVOD, studioShareVnd: 2_000n }]);

    await expect(service.recalculate('2026-11', 'admin', NOW)).resolves.toEqual({ statements: 1 });

    expect(tx.settlementPeriod.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { period: '2026-11' } }));
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.studioStatement.deleteMany).toHaveBeenCalledWith({
      where: { period: '2026-11', studioId: { notIn: ['s1'] } },
    });
    expect(tx.studioStatement.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ period: '2026-11', studioId: 's1', number: 'SK-202611-S1' }),
      }),
    );
    const [{ data }] = tx.statementLine.createMany.mock.calls[0] as [{ data: { episodeId: string }[] }];
    expect(data.map((l) => l.episodeId)).toEqual(['e1']);
    expect(tx.statementAdjustment.deleteMany).toHaveBeenCalledWith({
      where: { statementId: 'st1', kind: { not: AdjustmentKind.MANUAL } },
    });
    expect(tx.studioStatement.update).toHaveBeenCalledWith({
      where: { id: 'st1' },
      data: { svodShareVnd: 0n, tvodShareVnd: 2_000n, adjustmentVnd: 0n, totalDueVnd: 2_000n },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: CONTENT_EVENT.SETTLEMENT_CALCULATED,
        payload: { period: '2026-11', statements: 1 },
      }),
      tx,
    );
  });

  it('keeps the draft of a studio that only has manual adjustments', async () => {
    const { service, tx } = setup();
    tx.settlementPeriod.count.mockResolvedValue(1);
    tx.studioStatement.findMany.mockResolvedValue([{ studioId: 's9' }]);
    await expect(service.recalculate('2026-11', null, NOW)).resolves.toEqual({ statements: 1 });
    expect(tx.studioStatement.deleteMany).toHaveBeenCalledWith({
      where: { period: '2026-11', studioId: { notIn: ['s9'] } },
    });
  });

  it('never works a finalized month out again', async () => {
    const { service, tx, source } = setup();
    source.episodeSales.mockResolvedValue([SALES]);
    tx.settlementPeriod.findUnique.mockResolvedValue({ status: SettlementPeriodStatus.FINALIZED });
    await expect(service.recalculate('2026-11', null, NOW)).rejects.toMatchObject({
      response: { details: { reason: 'PERIOD_FINALIZED' } },
    });
    expect(tx.statementLine.createMany).not.toHaveBeenCalled();
  });

  it('lets the job skip a finalized month and work an open one out', async () => {
    const { service, prisma, source } = setup();
    prisma.settlementPeriod.findUnique.mockResolvedValueOnce({ status: SettlementPeriodStatus.FINALIZED });
    await expect(service.recalculateIfOpen('2026-11', NOW)).resolves.toBe(false);
    expect(source.episodeSales).not.toHaveBeenCalled();
    prisma.settlementPeriod.findUnique.mockResolvedValueOnce(null);
    await expect(service.recalculateIfOpen('2026-11', NOW)).resolves.toBe(true);
    expect(source.episodeSales).toHaveBeenCalled();
  });
});

describe('SettlementService.finalize', () => {
  it('needs the month worked out, not finalized, and every earlier month finalized', async () => {
    const { service, tx } = setup();
    tx.settlementPeriod.findUnique.mockResolvedValueOnce(null);
    await expect(service.finalize('2026-11', 'admin', NOW)).rejects.toBeInstanceOf(NotFoundException);
    tx.settlementPeriod.findUnique.mockResolvedValueOnce({ status: SettlementPeriodStatus.FINALIZED });
    await expect(service.finalize('2026-11', 'admin', NOW)).rejects.toBeInstanceOf(ConflictException);
    tx.settlementPeriod.count.mockResolvedValueOnce(1);
    await expect(service.finalize('2026-11', 'admin', NOW)).rejects.toMatchObject({
      response: { details: { reason: 'EARLIER_PERIOD_OPEN' } },
    });
    expect(tx.studioStatement.updateMany).not.toHaveBeenCalled();
  });

  it('finalizes the statements with a 7-day window and tells each studio', async () => {
    const { service, tx, notifications } = setup();
    tx.studioStatement.findMany.mockResolvedValue([{ studioId: 's1' }, { studioId: 's2' }]);

    await expect(service.finalize('2026-11', 'admin', NOW)).resolves.toEqual({ statements: 2 });

    expect(tx.studioStatement.updateMany).toHaveBeenCalledWith({
      where: { period: '2026-11' },
      data: {
        status: StatementStatus.FINALIZED,
        finalizedAt: NOW,
        acknowledgeBy: new Date('2026-12-09T03:00:00.000Z'),
      },
    });
    expect(tx.settlementPeriod.update).toHaveBeenCalledWith({
      where: { period: '2026-11' },
      data: { status: SettlementPeriodStatus.FINALIZED, finalizedAt: NOW, finalizedById: 'admin' },
    });
    expect(notifications.notify).toHaveBeenCalledTimes(2);
    expect(notifications.notify).toHaveBeenCalledWith(
      ['u-studio'],
      expect.objectContaining({ type: NOTIFICATION_TYPE.STATEMENT_FINALIZED, link: '/finance' }),
      tx,
    );
  });
});

describe('SettlementService upkeep', () => {
  it('acknowledges the statements left unanswered past their 7 days', async () => {
    const { service, prisma } = setup();
    prisma.studioStatement.updateMany.mockResolvedValue({ count: 3 });
    await expect(service.acknowledgeOverdue(NOW)).resolves.toBe(3);
    expect(prisma.studioStatement.updateMany).toHaveBeenCalledWith({
      where: { status: StatementStatus.FINALIZED, acknowledgeBy: { lt: NOW } },
      data: { status: StatementStatus.ACKNOWLEDGED, acknowledgedAt: NOW },
    });
  });

  it('lists the months with their totals', async () => {
    const { service, prisma } = setup();
    Object.assign(prisma.settlementPeriod, {
      findMany: jest.fn().mockResolvedValue([
        { period: '2026-11', status: 'DRAFT' },
        { period: '2026-10', status: 'FINALIZED' },
      ]),
    });
    Object.assign(prisma.studioStatement, {
      groupBy: jest
        .fn()
        .mockResolvedValue([{ period: '2026-11', _sum: { totalDueVnd: 5n, paidVnd: 0n }, _count: { _all: 2 } }]),
    });
    const report = await service.periods(NOW);
    expect(report.currentPeriod).toBe('2026-12');
    expect(report.periods).toEqual([
      expect.objectContaining({ period: '2026-11', statements: 2, totalDueVnd: 5n, paidVnd: 0n }),
      expect.objectContaining({ period: '2026-10', statements: 0, totalDueVnd: 0n }),
    ]);
  });
});
