import { ConflictException, NotFoundException } from '@nestjs/common';
import { StatementStatus } from '@prisma/client';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { ContractFeeService } from './contract-fee.service';
import { StatementStudioService } from './statement-studio.service';

const ACCOUNT = { studioId: 's1', userId: 'u-studio' };
const NOW = new Date('2026-12-10T02:00:00.000Z');

const detailed = (over: Record<string, unknown> = {}) => ({
  id: 'st1',
  number: 'SK-202611-S1',
  period: '2026-11',
  status: StatementStatus.FINALIZED,
  svodShareVnd: 100n,
  tvodShareVnd: 50n,
  adjustmentVnd: 0n,
  totalDueVnd: 150n,
  paidVnd: 0n,
  finalizedAt: NOW,
  studio: { id: 's1', name: 'Studio A' },
  lines: [
    {
      source: 'TVOD',
      movie: { id: 'm1', title: 'Phim' },
      episode: { id: 'e1', episodeNumber: 1, title: 'Tập 1' },
      contract: { id: 'c1', round: 2, createdAt: new Date('2026-10-01T00:00:00Z') },
      netVnd: 200n,
      sharePercent: 25,
      studioShareVnd: 50n,
      unlockCount: 4,
      watchSeconds: null,
      totalWatchSeconds: null,
    },
  ],
  adjustments: [],
  payments: [],
  disputes: [],
  ...over,
});

function setup() {
  const tx = {
    studioStatement: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUniqueOrThrow: jest.fn() },
    statementDispute: { create: jest.fn().mockResolvedValue({ id: 'd1' }) },
  };
  const prisma = {
    ...tx,
    studioStatement: {
      ...tx.studioStatement,
      aggregate: jest.fn(),
      count: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    studioPayment: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  const fees = { fees: jest.fn().mockResolvedValue([]) };
  const notifications = { notify: jest.fn(), adminIds: jest.fn().mockResolvedValue(['admin']) };
  const audit = { record: jest.fn() };
  const service = new StatementStudioService(
    prisma as never,
    fees as unknown as ContractFeeService,
    notifications as never,
    audit as never,
    { briefFontPath: null } as never,
  );
  return { tx, prisma, fees, notifications, audit, service };
}

describe('StatementStudioService', () => {
  it('sums the revenue share and fixed fees of the studio, never a draft', async () => {
    const { service, prisma, fees } = setup();
    prisma.studioStatement.aggregate.mockResolvedValue({
      _sum: { svodShareVnd: 300n, tvodShareVnd: 200n, adjustmentVnd: -50n, totalDueVnd: 450n, paidVnd: 500n },
    });
    prisma.studioStatement.count.mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    fees.fees.mockResolvedValue([
      { costVnd: 100n, paidVnd: 30n, outstandingVnd: 70n },
      { costVnd: 50n, paidVnd: 50n, outstandingVnd: 0n },
    ]);

    const summary = await service.summary('s1');

    expect(summary).toEqual({
      revenueShare: {
        svodShareVnd: 300n,
        tvodShareVnd: 200n,
        adjustmentVnd: -50n,
        totalDueVnd: 450n,
        paidVnd: 500n,
        outstandingVnd: 0n,
      },
      fixedFees: { costVnd: 150n, paidVnd: 80n, outstandingVnd: 70n },
      awaitingAcknowledgement: 2,
      disputed: 1,
    });
    expect(prisma.studioStatement.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { studioId: 's1', status: { not: StatementStatus.DRAFT } } }),
    );
    expect(fees.fees).toHaveBeenCalledWith('s1');
  });

  it('reads only its own finalized statements, naming the contract round of each line', async () => {
    const { service, prisma } = setup();
    prisma.studioStatement.findFirst.mockResolvedValueOnce(detailed()).mockResolvedValueOnce(null);
    const statement = await service.detail('s1', 'st1');
    expect(statement.lines[0].contract).toEqual({ id: 'c1', contractNo: 'AIC-2026-C1-R2' });
    expect(statement.paymentStatus).toBe('UNPAID');
    expect(prisma.studioStatement.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'st1', studioId: 's1', status: { not: StatementStatus.DRAFT } } }),
    );
    await expect(service.detail('s1', 'other')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('downloads the statement as a PDF named after its number', async () => {
    const { service, prisma } = setup();
    prisma.studioStatement.findFirst.mockResolvedValue(detailed());
    const file = await service.pdf('s1', 'st1');
    expect(file.getHeaders()).toMatchObject({
      type: 'application/pdf',
      disposition: 'attachment; filename="bang-ke-SK-202611-S1.pdf"',
    });
  });

  it('acknowledges a statement within its window, then refuses a second answer', async () => {
    const { service, prisma, tx, audit } = setup();
    prisma.studioStatement.findFirst.mockResolvedValue({
      id: 'st1',
      number: 'SK-1',
      status: StatementStatus.FINALIZED,
    });
    tx.studioStatement.findUniqueOrThrow.mockResolvedValue({
      status: StatementStatus.ACKNOWLEDGED,
      totalDueVnd: 10n,
      paidVnd: 0n,
    });

    await service.acknowledge(ACCOUNT, 'st1', NOW);

    expect(tx.studioStatement.updateMany).toHaveBeenCalledWith({
      where: { id: 'st1', status: StatementStatus.FINALIZED },
      data: { status: StatementStatus.ACKNOWLEDGED, acknowledgedAt: NOW, acknowledgedById: 'u-studio' },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: CONTENT_EVENT.STATEMENT_ACKNOWLEDGED, actorId: 'u-studio' }),
      tx,
    );
    prisma.studioStatement.findFirst.mockResolvedValue({ id: 'st1', status: StatementStatus.ACKNOWLEDGED });
    await expect(service.acknowledge(ACCOUNT, 'st1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('loses a race with the overdue sweep instead of answering twice', async () => {
    const { service, prisma, tx } = setup();
    prisma.studioStatement.findFirst.mockResolvedValue({ id: 'st1', status: StatementStatus.FINALIZED });
    tx.studioStatement.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.dispute(ACCOUNT, 'st1', 'Số liệu chưa đúng')).rejects.toMatchObject({
      response: { details: { reason: 'STATEMENT_ANSWERED' } },
    });
    expect(tx.statementDispute.create).not.toHaveBeenCalled();
  });

  it('disputes a statement: payment held, the Admins told', async () => {
    const { service, prisma, tx, notifications } = setup();
    prisma.studioStatement.findFirst.mockResolvedValue({
      id: 'st1',
      number: 'SK-1',
      status: StatementStatus.FINALIZED,
    });

    await service.dispute(ACCOUNT, 'st1', 'Số lượt mở khóa tập 3 thấp hơn');

    expect(tx.studioStatement.updateMany).toHaveBeenCalledWith({
      where: { id: 'st1', status: StatementStatus.FINALIZED },
      data: { status: StatementStatus.DISPUTED },
    });
    expect(tx.statementDispute.create).toHaveBeenCalledWith({
      data: { statementId: 'st1', raisedById: 'u-studio', reason: 'Số lượt mở khóa tập 3 thấp hơn' },
    });
    expect(notifications.notify).toHaveBeenCalledWith(
      ['admin'],
      expect.objectContaining({ type: NOTIFICATION_TYPE.STATEMENT_DISPUTED, link: '/admin/finance' }),
      tx,
    );
  });

  it('lists its statements and its payments', async () => {
    const { service, prisma } = setup();
    prisma.studioStatement.findMany.mockResolvedValue([
      { id: 'st1', status: StatementStatus.ACKNOWLEDGED, totalDueVnd: 100n, paidVnd: 100n },
    ]);
    await expect(service.list('s1')).resolves.toEqual([expect.objectContaining({ paymentStatus: 'PAID' })]);
    await expect(service.payments('s1')).resolves.toEqual({ fees: [], payments: [] });
    expect(prisma.studioPayment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { studioId: 's1' } }));
  });
});
