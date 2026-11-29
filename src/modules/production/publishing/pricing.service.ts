import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ProjectStatus, PriceAlertStatus } from '@prisma/client';
import { paginate, type PaginateQuery } from '@nestarc/pagination';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { assertFilterValues, oneOf } from 'src/common/validation/filter-values';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import {
  assertProjectStatus,
  changedMeanwhile,
  OPEN_PROJECT_STATUSES,
} from 'src/modules/production/project-access/project-rules';
import { liftProject, WITH_PROJECT } from 'src/modules/production/project-access/project-relations';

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
    private readonly notifications: NotificationService,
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

  /** Price alerts for the Admin dashboard, open ones first by default. */
  listAlerts(query: PaginateQuery) {
    assertFilterValues(query, { status: oneOf(Object.values(PriceAlertStatus)) });
    return paginate(query, this.prisma.priceAlert, {
      relations: {
        episode: {
          select: {
            id: true,
            episodeNumber: true,
            title: true,
            coinPrice: true,
            movie: { select: { id: true, title: true } },
          },
        },
        setBy: { select: { id: true, fullName: true } },
        handledBy: { select: { id: true, fullName: true } },
      },
      sortableColumns: ['createdAt', 'status'],
      defaultSortBy: [['createdAt', 'DESC']],
      filterableColumns: { status: ['$eq', '$in'] },
    });
  }

  /**
   * The Admin asks the Reviewer for an opinion on an out-of-range price. Only the Admin sets prices (audit
   * 2026-11-12), so the Reviewer answers with a project note and the Admin re-prices or resolves the alert.
   */
  async requestChange(alertId: string, note: string, admin: AuthenticatedUser) {
    const alert = await this.findAlert(alertId);
    if (alert.status !== PriceAlertStatus.OPEN) throw new ConflictException(`The alert is already ${alert.status}`);
    const { movie, project } = alert.episode;
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.priceAlert.updateMany({
        where: { id: alertId, status: PriceAlertStatus.OPEN },
        data: {
          status: PriceAlertStatus.CHANGE_REQUESTED,
          adminNote: note.trim(),
          handledById: admin.id,
          handledAt: new Date(),
        },
      });
      if (count === 0) throw changedMeanwhile('The alert changed meanwhile; reload it');
      await this.recordAlert(tx, alert, CONTENT_EVENT.PRICE_CHANGE_ASKED, admin.id, { note: note.trim() });
      await this.notifications.notify(
        [project.managerId],
        {
          type: NOTIFICATION_TYPE.PRICE_CHANGE_REQUEST,
          title: `Admin hỏi ý kiến về giá tập ${alert.episode.episodeNumber} của phim "${movie.title}"`,
          body: `${note.trim()} — góp ý bằng ghi chú dự án; Admin sẽ đặt lại giá.`,
          link: `/projects/${movie.id}/episodes/${alert.episodeId}`,
          payload: { projectId: movie.id, episodeId: alert.episodeId, priceAlertId: alertId },
        },
        tx,
      );
      return tx.priceAlert.findUniqueOrThrow({ where: { id: alertId } });
    });
  }

  /** The Admin accepts the out-of-range price as it is. */
  async resolve(alertId: string, admin: AuthenticatedUser) {
    const alert = await this.findAlert(alertId);
    if (!UNRESOLVED.includes(alert.status)) throw new ConflictException('The alert is already resolved');
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.priceAlert.updateMany({
        where: { id: alertId, status: { in: UNRESOLVED } },
        data: { status: PriceAlertStatus.RESOLVED, handledById: admin.id, handledAt: new Date() },
      });
      if (count === 0) throw changedMeanwhile('The alert changed meanwhile; reload it');
      await this.recordAlert(tx, alert, CONTENT_EVENT.PRICE_ALERT_RESOLVED, admin.id, { coinPrice: alert.coinPrice });
      return tx.priceAlert.findUniqueOrThrow({ where: { id: alertId } });
    });
  }

  /** The Admin's answer to a price alert stays in the movie history (§4.1.6). */
  private recordAlert(
    tx: PrismaTx,
    alert: { id: string; episodeId: string; episode: { movieId: string } },
    action: typeof CONTENT_EVENT.PRICE_CHANGE_ASKED | typeof CONTENT_EVENT.PRICE_ALERT_RESOLVED,
    actorId: string,
    payload: Record<string, unknown>,
  ) {
    return this.auditLog.record(
      {
        action,
        entityType: 'PriceAlert',
        entityId: alert.id,
        projectId: alert.episode.movieId,
        actorId,
        payload: { episodeId: alert.episodeId, ...payload },
      },
      tx,
    );
  }

  private async findAlert(alertId: string) {
    const alert = await this.prisma.priceAlert.findUnique({
      where: { id: alertId },
      include: { episode: { include: WITH_PROJECT } },
    });
    if (!alert) throw new NotFoundException('Price alert not found');
    return { ...alert, episode: liftProject(alert.episode) };
  }
}
