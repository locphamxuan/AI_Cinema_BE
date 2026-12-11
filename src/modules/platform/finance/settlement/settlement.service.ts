import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AdjustmentKind, SettlementPeriodStatus, StatementStatus } from '@prisma/client';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import { NotificationService } from 'src/modules/platform/notification/notification.service';
import { periodOf, periodRange } from '../finance-period';
import {
  ACKNOWLEDGE_WINDOW_MS,
  statementNumber,
  statementTotals,
  svodLines,
  tvodLine,
  type LineDraft,
} from './settlement-calc';
import { systemAdjustments, type SystemAdjustment } from './settlement-carry';
import { SettlementSource } from './settlement-source';

/**
 * The monthly studio statements (RS-05 to RS-11): once a month is over its drafts are worked out from the Coin ledger
 * and BR-48 — by the job after BR-48, or on demand — as often as needed, keeping the Admin's manual adjustments. The
 * Admin then finalizes the month, months in order; a finalized statement never changes and the studio has 7 days to
 * acknowledge or dispute it.
 */
@Injectable()
export class SettlementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly source: SettlementSource,
    private readonly notifications: NotificationService,
    private readonly audit: AuditLogService,
  ) {}

  /** Works out the drafts of a finished month that is not finalized; returns how many statements it holds. */
  async recalculate(period: string, actorId: string | null, now = new Date()): Promise<{ statements: number }> {
    const range = periodRange(period);
    if (period >= periodOf(now)) {
      throw new ConflictException({
        message: 'Only a month that is over is settled',
        details: { reason: 'PERIOD_NOT_OVER' },
      });
    }
    const [sales, shares, watches] = await Promise.all([
      this.source.episodeSales(range),
      this.source.movieShares(period),
      this.source.contractWatches(range),
    ]);
    const lines = [
      ...sales.map(tvodLine),
      ...shares.flatMap((movie) => svodLines(movie, watches.get(movie.movieId) ?? [])),
    ].filter((line) => line.sharePercent > 0); // 0% excludes the source (RS-02)
    return this.prisma.$transaction(async (tx) => {
      const adjustments = await systemAdjustments(tx, period);
      const opened = await tx.settlementPeriod.count({ where: { period } });
      // A month nobody earned in is not opened: it would only hold up finalizing the next ones in order.
      if (!opened && !lines.length && !adjustments.length) return { statements: 0 };
      await this.lockDraftPeriod(tx, period, now);
      const statements = await this.store(tx, period, lines, adjustments);
      await this.record(tx, CONTENT_EVENT.SETTLEMENT_CALCULATED, actorId, { period, statements });
      return { statements };
    });
  }

  /** The job: the month just over is kept worked out until the Admin finalizes it. */
  async recalculateIfOpen(period: string, now = new Date()): Promise<boolean> {
    const row = await this.prisma.settlementPeriod.findUnique({ where: { period }, select: { status: true } });
    if (row?.status === SettlementPeriodStatus.FINALIZED) return false;
    await this.recalculate(period, null, now);
    return true;
  }

  /** Admin: finalizes a worked-out month, every earlier month first; the studios are told and their 7 days start. */
  async finalize(period: string, adminId: string, now = new Date()): Promise<{ statements: number }> {
    periodRange(period);
    const studios = await this.prisma.$transaction(async (tx) => {
      const row = await this.lockedPeriod(tx, period);
      if (!row) throw new NotFoundException('Work the month out before finalizing it');
      if (row.status === SettlementPeriodStatus.FINALIZED) throw this.finalized();
      const earlier = await tx.settlementPeriod.count({
        where: { period: { lt: period }, status: SettlementPeriodStatus.DRAFT },
      });
      if (earlier) {
        throw new ConflictException({
          message: 'Finalize the earlier months first',
          details: { reason: 'EARLIER_PERIOD_OPEN' },
        });
      }
      const drafts = await tx.studioStatement.findMany({ where: { period }, select: { studioId: true } });
      await tx.studioStatement.updateMany({
        where: { period },
        data: {
          status: StatementStatus.FINALIZED,
          finalizedAt: now,
          acknowledgeBy: new Date(now.getTime() + ACKNOWLEDGE_WINDOW_MS),
        },
      });
      await tx.settlementPeriod.update({
        where: { period },
        data: { status: SettlementPeriodStatus.FINALIZED, finalizedAt: now, finalizedById: adminId },
      });
      for (const { studioId } of drafts) {
        await this.notifications.notify(
          await this.notifications.studioAccountIds(studioId, tx),
          {
            type: NOTIFICATION_TYPE.STATEMENT_FINALIZED,
            title: `Bảng kê doanh thu tháng ${period}`,
            body: 'AI Cinema đã chốt bảng kê doanh thu được chia; vui lòng xác nhận hoặc khiếu nại trong 7 ngày.',
            link: '/finance',
            payload: { period },
          },
          tx,
        );
      }
      await this.record(tx, CONTENT_EVENT.SETTLEMENT_FINALIZED, adminId, { period, statements: drafts.length });
      return drafts.length;
    });
    return { statements: studios };
  }

  /** Statements nobody answered within 7 days are acknowledged (contract clause 3.7). */
  async acknowledgeOverdue(now = new Date()): Promise<number> {
    const { count } = await this.prisma.studioStatement.updateMany({
      where: { status: StatementStatus.FINALIZED, acknowledgeBy: { lt: now } },
      data: { status: StatementStatus.ACKNOWLEDGED, acknowledgedAt: now },
    });
    return count;
  }

  /** Every month worked out so far, newest first, with its totals. */
  async periods(now = new Date()) {
    const [rows, sums] = await Promise.all([
      this.prisma.settlementPeriod.findMany({
        orderBy: { period: 'desc' },
        include: { finalizedBy: { select: { id: true, fullName: true } } },
      }),
      this.prisma.studioStatement.groupBy({
        by: ['period'],
        _sum: { totalDueVnd: true, paidVnd: true },
        _count: { _all: true },
      }),
    ]);
    const byPeriod = new Map(sums.map((s) => [s.period, s]));
    return {
      currentPeriod: periodOf(now),
      periods: rows.map((row) => ({
        ...row,
        statements: byPeriod.get(row.period)?._count._all ?? 0,
        totalDueVnd: byPeriod.get(row.period)?._sum.totalDueVnd ?? 0n,
        paidVnd: byPeriod.get(row.period)?._sum.paidVnd ?? 0n,
      })),
    };
  }

  /** Locks the month's row, creating it as a draft; a finalized month is never worked out again. */
  private async lockDraftPeriod(tx: PrismaTx, period: string, now: Date): Promise<void> {
    await tx.settlementPeriod.upsert({ where: { period }, create: { period, calculatedAt: now }, update: {} });
    const row = await this.lockedPeriod(tx, period);
    if (row?.status === SettlementPeriodStatus.FINALIZED) throw this.finalized();
    await tx.settlementPeriod.update({ where: { period }, data: { calculatedAt: now } });
  }

  private async lockedPeriod(tx: PrismaTx, period: string) {
    await tx.$queryRaw`SELECT period FROM settlement_periods WHERE period = ${period} FOR UPDATE`;
    return tx.settlementPeriod.findUnique({ where: { period }, select: { status: true } });
  }

  /** Replaces the lines and system adjustments of each studio's draft; a draft left with nothing at all goes. */
  private async store(tx: PrismaTx, period: string, lines: LineDraft[], adjustments: SystemAdjustment[]) {
    const manual = await tx.studioStatement.findMany({
      where: { period, adjustments: { some: { kind: AdjustmentKind.MANUAL } } },
      select: { studioId: true },
    });
    const studioIds = new Set([
      ...lines.map((l) => l.studioId),
      ...adjustments.map((a) => a.studioId),
      ...manual.map((m) => m.studioId),
    ]);
    await tx.studioStatement.deleteMany({ where: { period, studioId: { notIn: [...studioIds] } } });
    for (const studioId of studioIds) {
      const statement = await tx.studioStatement.upsert({
        where: { period_studioId: { period, studioId } },
        create: { period, studioId, number: statementNumber(period, studioId) },
        update: {},
        select: { id: true },
      });
      const own = lines.filter((l) => l.studioId === studioId);
      await tx.statementLine.deleteMany({ where: { statementId: statement.id } });
      await tx.statementAdjustment.deleteMany({
        where: { statementId: statement.id, kind: { not: AdjustmentKind.MANUAL } },
      });
      await tx.statementLine.createMany({
        data: own.map(({ studioId: _studio, ...line }) => ({ ...line, statementId: statement.id })),
      });
      await tx.statementAdjustment.createMany({
        data: adjustments
          .filter((a) => a.studioId === studioId)
          .map(({ studioId: _studio, ...adjustment }) => ({ ...adjustment, statementId: statement.id })),
      });
      await refreshTotals(tx, statement.id);
    }
    return studioIds.size;
  }

  private finalized() {
    return new ConflictException({
      message: 'This month is already finalized',
      details: { reason: 'PERIOD_FINALIZED' },
    });
  }

  private record(
    tx: PrismaTx,
    action: typeof CONTENT_EVENT.SETTLEMENT_CALCULATED | typeof CONTENT_EVENT.SETTLEMENT_FINALIZED,
    actorId: string | null,
    payload: Record<string, unknown>,
  ) {
    // audit_logs.entity_id is a UUID: each run gets its own id, the month travels in the payload (as BR-48 does).
    return this.audit.record(
      { action, entityType: 'SettlementPeriod', entityId: randomUUID(), projectId: null, actorId, payload },
      tx,
    );
  }
}

/** Totals of a draft statement from its lines and every adjustment it holds, manual ones included. */
export async function refreshTotals(tx: PrismaTx, statementId: string): Promise<void> {
  const [lines, adjustments] = await Promise.all([
    tx.statementLine.findMany({ where: { statementId }, select: { source: true, studioShareVnd: true } }),
    tx.statementAdjustment.findMany({ where: { statementId }, select: { amountVnd: true } }),
  ]);
  await tx.studioStatement.update({ where: { id: statementId }, data: statementTotals(lines, adjustments) });
}
