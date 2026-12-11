import { NotFoundException } from '@nestjs/common';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { CommissionService } from './commission.service';

const INPUT = { studioId: 's1', amountVnd: 4_000, paidOn: '2026-12-10', reference: 'FT26344' };
const SALES = {
  studioId: 's1',
  studioName: 'Studio A',
  contractId: 'c1',
  commissionPercent: 20,
  movieId: 'm1',
  movieTitle: 'Mưa Sài Gòn',
  episodeId: 'e1',
  episodeNumber: 1,
  episodeTitle: 'Tập 1',
  unlockCount: 5,
  grossVnd: 50_000n,
  refundVnd: 0n,
};
const PAID = {
  id: 'p0',
  movieId: 'm1',
  studioId: 's1',
  amountVnd: 5_000n,
  paidOn: new Date('2026-12-01'),
  reference: 'FT0',
  method: 'Chuyển khoản ngân hàng',
  note: null,
  movie: { title: 'Mưa Sài Gòn' },
  studio: { name: 'Studio A' },
};

function setup() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ title: 'Mưa Sài Gòn' }]),
    studioPayment: { findMany: jest.fn().mockResolvedValue([PAID]), create: jest.fn().mockResolvedValue({ id: 'p1' }) },
  };
  const prisma = {
    studioPayment: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  };
  const source = { episodes: jest.fn().mockResolvedValue([SALES]) };
  const fees = {
    fees: jest.fn().mockResolvedValue([
      { payableVnd: 1_000n, paidVnd: 400n, outstandingVnd: 600n },
      { payableVnd: 500n, paidVnd: 500n, outstandingVnd: 0n },
    ]),
  };
  const notifications = { notify: jest.fn(), studioAccountIds: jest.fn().mockResolvedValue(['u-studio']) };
  const audit = { record: jest.fn() };
  const service = new CommissionService(
    prisma as never,
    source as never,
    fees as never,
    notifications as never,
    audit as never,
  );
  return { tx, prisma, source, fees, notifications, audit, service };
}

describe('CommissionService', () => {
  it('reads every commission payment for the Admin, one studio or one film for the others', async () => {
    const { service, prisma, source } = setup();

    await service.ledgers();
    await service.ledgers({ studioId: 's1' });
    await service.ledgers({ movieId: 'm1' });

    expect(source.episodes).toHaveBeenNthCalledWith(1, {}, prisma);
    const wheres = prisma.studioPayment.findMany.mock.calls.map(([args]) => (args as { where: unknown }).where);
    const shown = { movie: { project: { status: { notIn: ['REMOVED', 'DELETED'] } } } };
    expect(wheres).toEqual([
      { movieId: { not: null }, ...shown },
      { movieId: { not: null }, ...shown, studioId: 's1' },
      { movieId: 'm1', ...shown },
    ]);
  });

  it("sums the studio's commissions and fixed fees for its overview", async () => {
    const { service, prisma } = setup();
    prisma.studioPayment.findMany.mockResolvedValue([PAID]);

    await expect(service.summary('s1')).resolves.toEqual({
      commission: { netVnd: 50_000n, commissionVnd: 10_000n, paidVnd: 5_000n, outstandingVnd: 5_000n },
      fixedFees: { payableVnd: 1_500n, paidVnd: 900n, outstandingVnd: 600n },
    });
  });

  it("lists the studio's fees and its payments, newest first", async () => {
    const { service, prisma, fees } = setup();

    await service.payments('s1');

    expect(fees.fees).toHaveBeenCalledWith('s1');
    expect(prisma.studioPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { studioId: 's1' }, orderBy: [{ paidOn: 'desc' }, { createdAt: 'desc' }] }),
    );
  });

  it("records a commission payment under the film's lock, tells the studio and audits it", async () => {
    const { service, tx, source, notifications, audit } = setup();

    await expect(service.recordPayment('m1', INPUT, 'admin')).resolves.toEqual({ id: 'p1' });

    const [lock] = tx.$queryRaw.mock.calls[0] as [{ sql?: string; strings?: string[] }];
    expect(JSON.stringify(lock)).toContain('FOR UPDATE');
    expect(source.episodes).toHaveBeenCalledWith({ movieId: 'm1', studioId: 's1' }, tx);
    expect(tx.studioPayment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ studioId: 's1', movieId: 'm1', amountVnd: 4_000n, recordedById: 'admin' }),
    });
    expect(notifications.notify).toHaveBeenCalledWith(
      ['u-studio'],
      expect.objectContaining({
        type: NOTIFICATION_TYPE.STUDIO_PAYMENT_RECORDED,
        body: expect.stringContaining('Hoa hồng phim "Mưa Sài Gòn"'),
      }),
      tx,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: CONTENT_EVENT.STUDIO_PAYMENT_RECORDED,
        entityId: 'p1',
        payload: expect.objectContaining({ movieId: 'm1', studioId: 's1', amountVnd: 4_000 }),
      }),
      tx,
    );
  });

  it('refuses more than is still owed on the film, and anything when the studio earned nothing on it', async () => {
    const { service, tx, source } = setup();

    await expect(service.recordPayment('m1', { ...INPUT, amountVnd: 5_001 }, 'admin')).rejects.toMatchObject({
      response: { details: { reason: 'MORE_THAN_OWED', owedVnd: 5_000 } },
    });
    source.episodes.mockResolvedValue([]);
    tx.studioPayment.findMany.mockResolvedValue([]);
    await expect(service.recordPayment('m1', INPUT, 'admin')).rejects.toMatchObject({
      response: { details: { reason: 'MORE_THAN_OWED', owedVnd: 0 } },
    });
    expect(tx.studioPayment.create).not.toHaveBeenCalled();
  });

  it('answers 404 for a film that does not exist or left the finance screens', async () => {
    const { service, tx } = setup();
    tx.$queryRaw.mockResolvedValue([]);

    await expect(service.recordPayment('nope', INPUT, 'admin')).rejects.toBeInstanceOf(NotFoundException);
  });
});
