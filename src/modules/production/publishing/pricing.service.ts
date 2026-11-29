import { BadRequestException, Injectable } from '@nestjs/common';
import { ProjectStatus, PriceAlertStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import { assertProjectStatus, OPEN_PROJECT_STATUSES } from 'src/modules/production/project-access/project-rules';

const UNRESOLVED: PriceAlertStatus[] = [PriceAlertStatus.OPEN, PriceAlertStatus.CHANGE_REQUESTED];

/**
 * MF-1 (2026-11-28): the Content Manager of the project prices each episode and flags which ones are free before
 * publishing (BR-29, BR-03/BR-19). The price must sit inside the Coin range the Admin sets (BR-47); a later change of
 * the range leaves the prices already set alone. A free-for-Guest episode is always free for Members too.
 */
@Injectable()
export class PricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly settings: PlatformSettingService,
    private readonly auditLog: AuditLogService,
  ) {}

  async setPrice(episodeId: string, coinPrice: number, user: AuthenticatedUser) {
    const episode = await this.access.episode(episodeId, user, 'manager');
    assertProjectStatus(
      episode.project.status,
      [...OPEN_PROJECT_STATUSES, ProjectStatus.COMPLETED, ProjectStatus.UNDER_REVISION],
      'price an episode',
    );
    const { episodeCoinPriceMin: rangeMin, episodeCoinPriceMax: rangeMax } = await this.settings.get();
    if (coinPrice < rangeMin || coinPrice > rangeMax) {
      throw new BadRequestException({
        message: `The price must be between ${rangeMin} and ${rangeMax} Coins`,
        details: { reason: 'PRICE_OUT_OF_RANGE', rangeMin, rangeMax },
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.episode.update({ where: { id: episodeId }, data: { coinPrice } });
      // A new price settles any alert left from before the range became binding.
      await tx.priceAlert.updateMany({
        where: { episodeId, status: { in: UNRESOLVED } },
        data: { status: PriceAlertStatus.RESOLVED, handledAt: new Date() },
      });
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.EPISODE_PRICED,
          entityType: 'Episode',
          entityId: episodeId,
          projectId: episode.movieId,
          actorId: user.id,
          payload: { previousPrice: episode.coinPrice, coinPrice, rangeMin, rangeMax },
        },
        tx,
      );
    });
    return { episodeId, coinPrice, inRange: true, rangeMin, rangeMax, alert: null };
  }

  /**
   * BR-03/BR-19 — before publishing, the Admin says which episodes are open: free for Guests,
   * free for Members, or paid. A free-for-Guest episode is free for Members too (the inheritance
   * rule), so `isFreeForMember` is raised along with `isFreeForGuest` and can never sit below it.
   */
  async setAccessFlags(
    episodeId: string,
    flags: { isFreeForGuest?: boolean; isFreeForMember?: boolean },
    user: AuthenticatedUser,
  ) {
    if (flags.isFreeForGuest == null && flags.isFreeForMember == null) {
      throw new BadRequestException({
        message: 'Send isFreeForGuest, isFreeForMember or both',
        details: { reason: 'NO_ACCESS_FLAG' },
      });
    }
    const episode = await this.access.episode(episodeId, user, 'manager');
    assertProjectStatus(
      episode.project.status,
      [...OPEN_PROJECT_STATUSES, ProjectStatus.COMPLETED, ProjectStatus.UNDER_REVISION],
      'flag an episode',
    );
    const isFreeForGuest = flags.isFreeForGuest ?? episode.isFreeForGuest;
    const isFreeForMember = isFreeForGuest || (flags.isFreeForMember ?? episode.isFreeForMember);
    await this.prisma.$transaction(async (tx) => {
      await tx.episode.update({ where: { id: episodeId }, data: { isFreeForGuest, isFreeForMember } });
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.EPISODE_FLAGS_SET,
          entityType: 'Episode',
          entityId: episodeId,
          projectId: episode.movieId,
          actorId: user.id,
          payload: {
            previous: { isFreeForGuest: episode.isFreeForGuest, isFreeForMember: episode.isFreeForMember },
            isFreeForGuest,
            isFreeForMember,
          },
        },
        tx,
      );
    });
    return { episodeId, isFreeForGuest, isFreeForMember };
  }
}
