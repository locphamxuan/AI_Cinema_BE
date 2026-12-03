import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { EpisodeStatus, ProjectStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { ProjectAccessService, type ProjectRole } from 'src/modules/production/project-access/project-access.service';
import { assertProjectStatus, OPEN_PROJECT_STATUSES } from 'src/modules/production/project-access/project-rules';

/**
 * MF-1 (2026-11-28): the Content Manager of the project prices each episode and flags which ones are free before
 * publishing (BR-29, BR-03/BR-19). The price must sit inside the Coin range the Admin sets (BR-47); a later change of
 * the range leaves the prices already set alone. Free access is only defined for signed-in Members.
 */
const RELEASED: EpisodeStatus[] = [EpisodeStatus.PUBLISHED, EpisodeStatus.SCHEDULED];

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
    if (coinPrice < rangeMin || coinPrice > rangeMax) {
      throw new BadRequestException({
        message: `The price must be between ${rangeMin} and ${rangeMax} Coins`,
        details: { reason: 'PRICE_OUT_OF_RANGE', rangeMin, rangeMax },
      });
    }

    await this.prisma.$transaction(async (tx) => {
      // A price means the episode is no longer free (owner, 2026-12-01).
      await tx.episode.update({
        where: { id: episodeId },
        data: { coinPrice, isFreeForMember: false },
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
   * The Content Manager ticks "Miễn phí cho thành viên chưa mua gói" (owner, 2026-12-01): the episode is free for every
   * signed-in member and carries no price; unticked, it waits for a price in the Admin range before it can be
   * released. Free access is a Member-only choice.
   */
  async setAccessFlags(
    episodeId: string,
    flags: { isFreeForMember: boolean },
    user: AuthenticatedUser,
    role: ProjectRole = 'manager',
  ) {
    const episode = await this.access.episode(episodeId, user, role);
    assertProjectStatus(
      episode.project.status,
      [...OPEN_PROJECT_STATUSES, ProjectStatus.COMPLETED, ProjectStatus.UNDER_REVISION],
      'flag an episode',
    );
    const { isFreeForMember } = flags;
    // A released episode is never left without a price: it becomes paid again by setting a price instead.
    if (!isFreeForMember && RELEASED.includes(episode.status)) {
      throw new ConflictException({
        message: 'A released episode becomes paid again by setting its Coin price',
        details: { reason: 'PRICE_REQUIRED' },
      });
    }
    const coinPrice = isFreeForMember ? 0 : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.episode.update({
        where: { id: episodeId },
        data: { isFreeForMember, coinPrice },
      });
      await this.auditLog.record(
        {
          action: CONTENT_EVENT.EPISODE_FLAGS_SET,
          entityType: 'Episode',
          entityId: episodeId,
          projectId: episode.movieId,
          actorId: user.id,
          payload: {
            previous: { isFreeForMember: episode.isFreeForMember, coinPrice: episode.coinPrice },
            isFreeForMember,
            coinPrice,
          },
        },
        tx,
      );
    });
    return { episodeId, isFreeForMember, coinPrice };
  }
}
