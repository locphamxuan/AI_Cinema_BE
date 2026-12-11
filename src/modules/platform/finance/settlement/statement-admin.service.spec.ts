import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AdjustmentKind, DisputeStatus, SettlementPeriodStatus, StatementStatus } from '@prisma/client';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { PAYMENT_STATUS } from './settlement-calc';
import { StatementAdminService } from './statement-admin.service';

const NOW = new Date('2026-12-10T02:00:00.000Z');
const PAYMENT = { amountVnd: 400_000, paidOn: '2026-12-09', reference: 'FT123' };

function setup() {
  const tx = {
    $queryRaw: jest.fn(),
    settlementPeriod: { findUnique: jest.fn().mockResolvedValue({ status: SettlementPeriodStatus.DRAFT }) },
    studio: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 's1' }) },
    studioStatement: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      upsert: jest.fn().mockResolvedValue({ id: 'st1' }),
      update: jest.fn(),
    },
    statementLine: { findMany: jest.fn().mockResolvedValue([]) },
    statementAdjustment: {
      create: jest.fn().mockResolvedValue({ id: 'a1' }),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([{ amountVnd: -500n }]),
      delete: jest.fn(),
    },
    studioPayment: { create: jest.fn().mockResolvedValue({ id: 'pay1' }) },
    statementDispute: { findUnique: jest.fn(), update: jest.fn().mockResolvedValue({ id: 'd1' }) },
  };
  const prisma = { ...tx, $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)) };
  const notifications = { notify: jest.fn(), studioAccountIds: jest.fn().mockResolvedValue(['u-studio']) };
  const audit = { record: jest.fn() };
  const service = new StatementAdminService(prisma as never, notifications as never, audit as never);
  return { tx, prisma, notifications, audit, service };
}

describe('StatementAdminService', () => {
  it('lists the statements of a month with their payment status', async () => {
    const { service, prisma } = setup();
    prisma.studioStatement.findMany.mockResolvedValue([
      { id: 'st1', status: StatementStatus.FINALIZED, totalDueVnd: 1_000n, paidVnd: 250n },
    ]);
    await expect(service.ofPeriod('2026-11')).resolves.toEqual([
      expect.objectContaining({ outstandingVnd: 750n, paymentStatus: PAYMENT_STATUS.PARTIALLY_PAID }),
    ]);
  });

  it('404s an unknown statement', async () => {
    const { service, prisma } = setup();
    prisma.studioStatement.findUnique.mockResolvedValue(null);
    await expect(service.detail('x')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('adds a manual adjustment to a draft and refreshes its totals', async () => {
    const { service, tx, audit } = setup();
    await service.addAdjustment('2026-11', { studioId: 's1', amountVnd: -500, reason: 'Trừ phần chia sai' }, 'admin');
    expect(tx.statementAdjustment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        statementId: 'st1',
        kind: AdjustmentKind.MANUAL,
        amountVnd: -500n,
        createdById: 'admin',
      }),
    });
    expect(tx.studioStatement.update).toHaveBeenCalledWith({
      where: { id: 'st1' },
      data: { svodShareVnd: 0n, tvodShareVnd: 0n, adjustmentVnd: -500n, totalDueVnd: -500n },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: CONTENT_EVENT.STATEMENT_ADJUSTED, entityType: 'StudioStatement' }),
      tx,
    );
  });

  it('refuses to adjust a finalized or unknown month, or to correct a statement of another studio', async () => {
    const { service, tx } = setup();
    const input = { studioId: 's1', amountVnd: 1_000, reason: 'Bù phần chia' };
    tx.settlementPeriod.findUnique.mockResolvedValueOnce(null);
    await expect(service.addAdjustment('2026-11', input, 'admin')).rejects.toBeInstanceOf(NotFoundException);
    tx.settlementPeriod.findUnique.mockResolvedValueOnce({ status: SettlementPeriodStatus.FINALIZED });
    await expect(service.addAdjustment('2026-11', input, 'admin')).rejects.toBeInstanceOf(ConflictException);
    tx.studioStatement.findUnique.mockResolvedValueOnce({ status: StatementStatus.FINALIZED, studioId: 'other' });
    await expect(
      service.addAdjustment('2026-11', { ...input, sourceStatementId: 'st-old' }, 'admin'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.statementAdjustment.create).not.toHaveBeenCalled();
  });

  it('takes back a manual adjustment of a draft only', async () => {
    const { service, tx } = setup();
    tx.statementAdjustment.findUnique.mockResolvedValueOnce({
      kind: AdjustmentKind.CARRY_OVER,
      statementId: 'st1',
      statement: { status: StatementStatus.DRAFT },
    });
    await expect(service.removeAdjustment('a1', 'admin')).rejects.toBeInstanceOf(NotFoundException);
    tx.statementAdjustment.findUnique.mockResolvedValueOnce({
      kind: AdjustmentKind.MANUAL,
      statementId: 'st1',
      statement: { status: StatementStatus.FINALIZED },
    });
    await expect(service.removeAdjustment('a1', 'admin')).rejects.toBeInstanceOf(ConflictException);
    tx.statementAdjustment.findUnique.mockResolvedValueOnce({
      kind: AdjustmentKind.MANUAL,
      statementId: 'st1',
      statement: { status: StatementStatus.DRAFT },
    });
    await service.removeAdjustment('a1', 'admin');
    expect(tx.statementAdjustment.delete).toHaveBeenCalledWith({ where: { id: 'a1' } });
    expect(tx.studioStatement.update).toHaveBeenCalled();
  });

  it('records a payment up to what the statement still owes and tells the studio', async () => {
    const { service, tx, notifications } = setup();
    tx.studioStatement.findUnique.mockResolvedValue({
      id: 'st1',
      number: 'SK-1',
      studioId: 's1',
      status: StatementStatus.ACKNOWLEDGED,
      totalDueVnd: 1_000_000n,
      paidVnd: 500_000n,
    });

    await service.recordStatementPayment('st1', { ...PAYMENT, method: '  ', note: ' ghi chú ' }, 'admin');

    expect(tx.studioPayment.create).toHaveBeenCalledWith({
      data: {
        amountVnd: 400_000n,
        paidOn: new Date('2026-12-09T00:00:00.000Z'),
        reference: 'FT123',
        method: 'Chuyển khoản ngân hàng',
        note: 'ghi chú',
        recordedById: 'admin',
        studioId: 's1',
        statementId: 'st1',
      },
    });
    expect(tx.studioStatement.update).toHaveBeenCalledWith({
      where: { id: 'st1' },
      data: { paidVnd: { increment: 400_000n } },
    });
    expect(notifications.notify).toHaveBeenCalledWith(
      ['u-studio'],
      expect.objectContaining({ type: NOTIFICATION_TYPE.STUDIO_PAYMENT_RECORDED }),
      tx,
    );
    await expect(
      service.recordStatementPayment('st1', { ...PAYMENT, amountVnd: 600_000 }, 'admin'),
    ).rejects.toMatchObject({ response: { details: { reason: 'MORE_THAN_OWED', owedVnd: 500_000 } } });
  });

  it('takes no payment on a draft or a disputed statement', async () => {
    const { service, tx } = setup();
    const base = { id: 'st1', studioId: 's1', totalDueVnd: 1_000n, paidVnd: 0n };
    tx.studioStatement.findUnique.mockResolvedValueOnce({ ...base, status: StatementStatus.DISPUTED });
    await expect(service.recordStatementPayment('st1', PAYMENT, 'admin')).rejects.toMatchObject({
      response: { details: { reason: 'ON_HOLD' } },
    });
    tx.studioStatement.findUnique.mockResolvedValueOnce({ ...base, status: StatementStatus.DRAFT });
    await expect(service.recordStatementPayment('st1', PAYMENT, 'admin')).rejects.toMatchObject({
      response: { details: { reason: 'NOT_FINALIZED' } },
    });
    tx.studioStatement.findUnique.mockResolvedValueOnce(null);
    await expect(service.recordStatementPayment('st1', PAYMENT, 'admin')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers a dispute: the statement is the studio’s again with 7 new days', async () => {
    const { service, tx, notifications } = setup();
    tx.statementDispute.findUnique.mockResolvedValue({
      id: 'd1',
      status: DisputeStatus.OPEN,
      statementId: 'st1',
      statement: { id: 'st1', number: 'SK-1', studioId: 's1' },
    });

    await service.resolveDispute('d1', 'Đã kiểm tra lại', 'admin', NOW);

    expect(tx.statementDispute.update).toHaveBeenCalledWith({
      where: { id: 'd1' },
      data: { status: DisputeStatus.RESOLVED, response: 'Đã kiểm tra lại', resolvedById: 'admin', resolvedAt: NOW },
    });
    expect(tx.studioStatement.update).toHaveBeenCalledWith({
      where: { id: 'st1' },
      data: { status: StatementStatus.FINALIZED, acknowledgeBy: new Date('2026-12-17T02:00:00.000Z') },
    });
    expect(notifications.notify).toHaveBeenCalledWith(
      ['u-studio'],
      expect.objectContaining({ type: NOTIFICATION_TYPE.STATEMENT_DISPUTE_RESOLVED }),
      tx,
    );
  });

  it('refuses an unknown or already answered dispute', async () => {
    const { service, tx } = setup();
    tx.statementDispute.findUnique.mockResolvedValueOnce(null);
    await expect(service.resolveDispute('d1', 'ok', 'admin')).rejects.toBeInstanceOf(NotFoundException);
    tx.statementDispute.findUnique.mockResolvedValueOnce({ status: DisputeStatus.RESOLVED });
    await expect(service.resolveDispute('d1', 'ok', 'admin')).rejects.toBeInstanceOf(ConflictException);
  });
});
