import { BadRequestException, Injectable } from '@nestjs/common';
import { ProjectStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { ProjectAccessService, type ProjectRole } from 'src/modules/production/project-access/project-access.service';
import { assertProjectStatus, OPEN_PROJECT_STATUSES } from 'src/modules/production/project-access/project-rules';

/**
 * MF-1 (2026-11-28): the Content Manager of the project prices every episode before publishing (BR-26, BR-16): no
 * episode is free (14/12/2026), so each unlock earns the studio its commission (BR-94). The price must sit inside the
 * Coin range the Admin sets (BR-42); a later change of the range leaves the prices already set alone.
 */
@Injectable()
export class PricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly settings: PlatformSettingService,
    private readonly auditLog: AuditLogService,
  ) {}

  /**
   * The Content Manager in charge prices an episode, also once it is released (the new price applies to the next
   * unlocks); the Admin may reprice any listed episode from the film list (`role` 'read', checked by PROJECT_OVERSEE).
   */
  async setPrice(episodeId: string, coinPrice: number, user: AuthenticatedUser, role: ProjectRole = 'manager') {
    const episode = await this.access.episode(episodeId, user, role);
    assertProjectStatus(
      episode.project.status,
      [...OPEN_PROJECT_STATUSES, ProjectStatus.COMPLETED, ProjectStatus.UNDER_REVISION],
      'price an episode',
    );
    const { episodeCoinPriceMin: rangeMin, episodeCoinPriceMax: rangeMax } = await this.settings.get();
    if (coinPrice < Math.max(rangeMin, 1) || coinPrice > rangeMax) {
      throw new BadRequestException({
        message: `The price must be between ${rangeMin} and ${rangeMax} Coins`,
        details: { reason: 'PRICE_OUT_OF_RANGE', rangeMin, rangeMax },
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.episode.update({ where: { id: episodeId }, data: { coinPrice } });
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
}
