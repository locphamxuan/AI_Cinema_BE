import { ConflictException } from '@nestjs/common';
import { PriceAlertStatus, ProjectStatus, UserRole } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import type { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import type { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import { PricingService } from './pricing.service';

const ADMIN = { id: 'admin', role: UserRole.ADMIN };
const EPISODE = {
  id: 'e1',
  episodeNumber: 3,
  movieId: 'p1',
  coinPrice: 10,
  isFreeForGuest: false,
  isFreeForMember: false,
  movie: { title: 'Phim' },
  project: { status: ProjectStatus.IN_PRODUCTION, managerId: 'rev' },
};

describe('PricingService', () => {
  const db = {
    episode: { update: jest.fn() },
    priceAlert: { updateMany: jest.fn(), create: jest.fn(), findUnique: jest.fn(), findUniqueOrThrow: jest.fn() },
  };
  const prisma = { ...db, $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(db)) };
  const access = { episode: jest.fn() };
  const settings = { get: jest.fn() };
  const auditLog = { record: jest.fn() };
  const service = new PricingService(
    prisma as unknown as PrismaService,
    access as unknown as ProjectAccessService,
    settings as unknown as PlatformSettingService,
    auditLog as unknown as AuditLogService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    access.episode.mockResolvedValue(EPISODE);
    settings.get.mockResolvedValue({ episodeCoinPriceMin: 5, episodeCoinPriceMax: 50 });
    db.priceAlert.create.mockResolvedValue({ id: 'a1' });
    db.priceAlert.updateMany.mockResolvedValue({ count: 1 });
    db.priceAlert.findUniqueOrThrow.mockResolvedValue({ id: 'a1' });
  });

  it('saves a price inside the range, settles older alerts and raises none', async () => {
    await expect(service.setPrice('e1', 20, ADMIN)).resolves.toEqual({
      episodeId: 'e1',
      coinPrice: 20,
      inRange: true,
      rangeMin: 5,
      rangeMax: 50,
      alert: null,
    });
    expect(access.episode).toHaveBeenCalledWith('e1', ADMIN, 'manager');
    expect(db.episode.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { coinPrice: 20 } });
    expect(db.priceAlert.updateMany).toHaveBeenCalledWith({
      where: { episodeId: 'e1', status: { in: [PriceAlertStatus.OPEN, PriceAlertStatus.CHANGE_REQUESTED] } },
      data: expect.objectContaining({ status: PriceAlertStatus.RESOLVED }),
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: CONTENT_EVENT.EPISODE_PRICED,
        payload: { previousPrice: 10, coinPrice: 20, rangeMin: 5, rangeMax: 50 },
      }),
      db,
    );
    expect(db.priceAlert.create).not.toHaveBeenCalled();
  });

  it('refuses a price outside the Admin range and saves nothing (BR-47)', async () => {
    for (const price of [4, 80]) {
      await expect(service.setPrice('e1', price, ADMIN)).rejects.toMatchObject({
        response: { details: { reason: 'PRICE_OUT_OF_RANGE', rangeMin: 5, rangeMax: 50 } },
      });
    }
    expect(db.episode.update).not.toHaveBeenCalled();
    expect(db.priceAlert.create).not.toHaveBeenCalled();
  });

  it('accepts the bounds themselves as in range', async () => {
    await expect(service.setPrice('e1', 5, ADMIN)).resolves.toMatchObject({ inRange: true });
    await expect(service.setPrice('e1', 50, ADMIN)).resolves.toMatchObject({ inRange: true });
  });

  it('refuses to price an episode of a cancelled project', async () => {
    access.episode.mockResolvedValue({ ...EPISODE, project: { ...EPISODE.project, status: ProjectStatus.CANCELLED } });
    await expect(service.setPrice('e1', 20, ADMIN)).rejects.toBeInstanceOf(ConflictException);
    expect(db.episode.update).not.toHaveBeenCalled();
  });

  it('flags an episode free for Guests and raises the Member flag along (BR-03)', async () => {
    await expect(service.setAccessFlags('e1', { isFreeForGuest: true }, ADMIN)).resolves.toEqual({
      episodeId: 'e1',
      isFreeForGuest: true,
      isFreeForMember: true,
    });
    expect(db.episode.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: { isFreeForGuest: true, isFreeForMember: true },
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: CONTENT_EVENT.EPISODE_FLAGS_SET, actorId: 'admin' }),
      db,
    );
  });

  it('never lets the Member flag sit below the Guest flag', async () => {
    access.episode.mockResolvedValue({ ...EPISODE, isFreeForGuest: true, isFreeForMember: true });
    await expect(service.setAccessFlags('e1', { isFreeForMember: false }, ADMIN)).resolves.toEqual({
      episodeId: 'e1',
      isFreeForGuest: true,
      isFreeForMember: true,
    });
  });

  it('locks an episode again for Members alone while the Guest flag is off', async () => {
    access.episode.mockResolvedValue({ ...EPISODE, isFreeForGuest: false, isFreeForMember: true });
    await expect(service.setAccessFlags('e1', { isFreeForMember: false }, ADMIN)).resolves.toEqual({
      episodeId: 'e1',
      isFreeForGuest: false,
      isFreeForMember: false,
    });
  });

  it('refuses a request that sends no flag at all', async () => {
    await expect(service.setAccessFlags('e1', {}, ADMIN)).rejects.toMatchObject({
      response: { details: { reason: 'NO_ACCESS_FLAG' } },
    });
    expect(db.episode.update).not.toHaveBeenCalled();
  });

  it('refuses to flag an episode of a cancelled project', async () => {
    access.episode.mockResolvedValue({ ...EPISODE, project: { ...EPISODE.project, status: ProjectStatus.CANCELLED } });
    await expect(service.setAccessFlags('e1', { isFreeForGuest: true }, ADMIN)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(db.episode.update).not.toHaveBeenCalled();
  });
});
