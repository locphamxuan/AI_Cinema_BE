import { ConflictException, NotFoundException } from '@nestjs/common';
import { ContractStatus } from '@prisma/client';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { ContractFeeService } from './contract-fee.service';

const INPUT = { amountVnd: 300, paidOn: '2026-12-05', reference: 'FT123' };
const SIGNED = {
  status: ContractStatus.SIGNED,
  costVnd: 1000n,
  studioId: 's1',
  project: { movie: { title: 'Phim A' } },
};

function setup() {
  const tx = {
    $queryRaw: jest.fn(),
    contract: { findUnique: jest.fn().mockResolvedValue(SIGNED) },
    studioPayment: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountVnd: 600n } }),
      create: jest.fn().mockResolvedValue({ id: 'p1' }),
    },
  };
  const prisma = {
    contract: { findMany: jest.fn() },
    $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  const notifications = { notify: jest.fn(), studioAccountIds: jest.fn().mockResolvedValue(['u-studio']) };
  const audit = { record: jest.fn() };
  const service = new ContractFeeService(prisma as never, notifications as never, audit as never);
  return { tx, prisma, notifications, audit, service };
}

describe('ContractFeeService', () => {
  it('tracks the fee of each signed contract as one payable', async () => {
    const { service, prisma } = setup();
    prisma.contract.findMany.mockResolvedValue([
      { id: 'c1', costVnd: 1000n, payments: [{ amountVnd: 300n }, { amountVnd: 200n }] },
      { id: 'c2', costVnd: 500n, payments: [{ amountVnd: 500n }] },
      { id: 'c3', costVnd: null, payments: [] },
    ]);

    const fees = await service.fees('s1');

    expect(fees.map((f) => [f.costVnd, f.paidVnd, f.outstandingVnd])).toEqual([
      [1000n, 500n, 500n],
      [500n, 500n, 0n],
      [0n, 0n, 0n],
    ]);
    expect(prisma.contract.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: ContractStatus.SIGNED, studioId: 's1' } }),
    );
  });

  it('lists every studio when none is named', async () => {
    const { service, prisma } = setup();
    prisma.contract.findMany.mockResolvedValue([]);
    await service.fees();
    expect(prisma.contract.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: ContractStatus.SIGNED } }),
    );
  });

  it('records a transfer against the fee, tells the studio and audits it', async () => {
    const { service, tx, notifications, audit } = setup();

    await expect(service.recordPayment('c1', INPUT, 'admin')).resolves.toEqual({ id: 'p1' });

    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.studioPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amountVnd: 300n,
        paidOn: new Date('2026-12-05T00:00:00.000Z'),
        reference: 'FT123',
        method: 'Chuyển khoản ngân hàng',
        note: null,
        recordedById: 'admin',
        studioId: 's1',
        contractId: 'c1',
      }),
    });
    expect(notifications.notify).toHaveBeenCalledWith(
      ['u-studio'],
      expect.objectContaining({ type: NOTIFICATION_TYPE.STUDIO_PAYMENT_RECORDED, link: '/finance' }),
      tx,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: CONTENT_EVENT.STUDIO_PAYMENT_RECORDED, entityId: 'p1', actorId: 'admin' }),
      tx,
    );
  });

  it('refuses to pay more than is still owed', async () => {
    const { service, tx } = setup();
    await expect(service.recordPayment('c1', { ...INPUT, amountVnd: 401 }, 'admin')).rejects.toMatchObject({
      response: { details: { reason: 'MORE_THAN_OWED', owedVnd: 400 } },
    });
    expect(tx.studioPayment.create).not.toHaveBeenCalled();
  });

  it('pays only the fee of a signed contract that exists', async () => {
    const { service, tx } = setup();
    tx.contract.findUnique.mockResolvedValueOnce(null);
    await expect(service.recordPayment('c9', INPUT, 'admin')).rejects.toBeInstanceOf(NotFoundException);
    tx.contract.findUnique.mockResolvedValueOnce({ ...SIGNED, status: ContractStatus.SENT });
    await expect(service.recordPayment('c1', INPUT, 'admin')).rejects.toBeInstanceOf(ConflictException);
  });
});
