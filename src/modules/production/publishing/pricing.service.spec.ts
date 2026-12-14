import { ConflictException } from '@nestjs/common';
import { ProjectStatus, UserRole } from '@prisma/client';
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
  movie: { title: 'Phim' },
  project: { status: ProjectStatus.IN_PRODUCTION, managerId: 'rev' },
};

describe('PricingService', () => {
  const db = {
    episode: { update: jest.fn() },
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
  });

  it('saves a price inside the range', async () => {
    await expect(service.setPrice('e1', 20, ADMIN)).resolves.toEqual({
      episodeId: 'e1',
      coinPrice: 20,
      inRange: true,
      rangeMin: 5,
      rangeMax: 50,
      alert: null,
    });
    expect(access.episode).toHaveBeenCalledWith('e1', ADMIN, 'manager');
    expect(db.episode.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: { coinPrice: 20 },
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: CONTENT_EVENT.EPISODE_PRICED,
        payload: { previousPrice: 10, coinPrice: 20, rangeMin: 5, rangeMax: 50 },
      }),
      db,
    );
  });

  it('refuses a price outside the Admin range and saves nothing (BR-42)', async () => {
    for (const price of [4, 80]) {
      await expect(service.setPrice('e1', price, ADMIN)).rejects.toMatchObject({
        response: { details: { reason: 'PRICE_OUT_OF_RANGE', rangeMin: 5, rangeMax: 50 } },
      });
    }
    expect(db.episode.update).not.toHaveBeenCalled();
  });

  it('accepts the bounds themselves as in range', async () => {
    await expect(service.setPrice('e1', 5, ADMIN)).resolves.toMatchObject({ inRange: true });
    await expect(service.setPrice('e1', 50, ADMIN)).resolves.toMatchObject({ inRange: true });
  });

  it('refuses to price an episode of a stopped project', async () => {
    access.episode.mockResolvedValue({ ...EPISODE, project: { ...EPISODE.project, status: ProjectStatus.STOPPED } });
    await expect(service.setPrice('e1', 20, ADMIN)).rejects.toBeInstanceOf(ConflictException);
    expect(db.episode.update).not.toHaveBeenCalled();
  });

  it('never prices an episode at zero, even when the Admin range starts at zero (14/12/2026)', async () => {
    settings.get.mockResolvedValueOnce({ episodeCoinPriceMin: 0, episodeCoinPriceMax: 50 });
    await expect(service.setPrice('e1', 0, ADMIN)).rejects.toMatchObject({
      response: { details: { reason: 'PRICE_OUT_OF_RANGE' } },
    });
    expect(db.episode.update).not.toHaveBeenCalled();
  });

  it('lets the Admin reprice a released episode from the film list', async () => {
    access.episode.mockResolvedValue({ ...EPISODE, status: 'PUBLISHED', coinPrice: 5 });
    await service.setPrice('e1', 8, ADMIN, 'read');
    expect(access.episode).toHaveBeenLastCalledWith('e1', ADMIN, 'read');
    expect(db.episode.update).toHaveBeenCalledWith({ where: { id: 'e1' }, data: { coinPrice: 8 } });
  });
});
