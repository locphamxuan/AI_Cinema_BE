import { AdjustmentKind, RevenueSource, SettlementPeriodStatus, StatementStatus } from '@prisma/client';
import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { splitPool } from '../revenue-allocation.service';
import { studioShare } from './settlement-calc';

/** An adjustment the system works out for a draft statement; recalculated with the draft, never edited. */
export interface SystemAdjustment {
  studioId: string;
  kind: AdjustmentKind;
  amountVnd: bigint;
  reason: string;
  sourceStatementId: string;
}

/** Adjustments of finalized statements only: those of a draft are worked out again with it. */
const SETTLED = { statement: { status: { not: StatementStatus.DRAFT } } };

/**
 * What a draft of `period` carries from the months already finalized: a negative statement not carried yet (refunds
 * outweighed a month, RS-10), and the difference left by a finalized month whose BR-48 shares were worked out again
 * afterwards (a plan payment of that month refunded). Finalized statements themselves never change.
 */
export async function systemAdjustments(tx: PrismaTx, period: string): Promise<SystemAdjustment[]> {
  return [...(await carryOvers(tx, period)), ...(await svodRecalculations(tx, period))];
}

async function carryOvers(tx: PrismaTx, period: string): Promise<SystemAdjustment[]> {
  const negatives = await tx.studioStatement.findMany({
    where: {
      period: { lt: period },
      status: { not: StatementStatus.DRAFT },
      totalDueVnd: { lt: 0 },
      sourceOf: { none: { kind: AdjustmentKind.CARRY_OVER, ...SETTLED } },
    },
    select: { id: true, studioId: true, number: true, totalDueVnd: true },
  });
  return negatives.map((s) => ({
    studioId: s.studioId,
    kind: AdjustmentKind.CARRY_OVER,
    amountVnd: s.totalDueVnd,
    reason: `Chuyển số âm của bảng kê ${s.number} sang kỳ sau`,
    sourceStatementId: s.id,
  }));
}

async function svodRecalculations(tx: PrismaTx, period: string): Promise<SystemAdjustment[]> {
  const finalized = await tx.settlementPeriod.findMany({
    where: { period: { lt: period }, status: SettlementPeriodStatus.FINALIZED },
    select: { period: true, finalizedAt: true },
  });
  const adjustments: SystemAdjustment[] = [];
  for (const { period: month, finalizedAt } of finalized) {
    // BR-48 replaces a month's rows when it shares it again: only a month shared after it was finalized can differ.
    const reshared = await tx.revenueAllocation.count({ where: { period: month, createdAt: { gt: finalizedAt! } } });
    if (reshared) adjustments.push(...(await recalculate(tx, month)));
  }
  return adjustments;
}

/** A finalized month's SVOD shares worked out again on the stored basis with the films' new BR-48 shares. */
async function recalculate(tx: PrismaTx, month: string): Promise<SystemAdjustment[]> {
  const [lines, allocations] = await Promise.all([
    tx.statementLine.findMany({
      where: { source: RevenueSource.SVOD, statement: { period: month, status: { not: StatementStatus.DRAFT } } },
      select: {
        id: true,
        movieId: true,
        sharePercent: true,
        watchSeconds: true,
        totalWatchSeconds: true,
        statement: { select: { id: true, studioId: true, number: true, svodShareVnd: true } },
      },
    }),
    tx.revenueAllocation.findMany({ where: { period: month }, select: { movieId: true, allocatedVnd: true } }),
  ]);
  const shareOf = new Map(allocations.map((a) => [a.movieId, a.allocatedVnd]));
  const fresh = new Map<string, bigint>();
  for (const movieId of new Set(lines.map((l) => l.movieId))) {
    const movieLines = lines.filter((l) => l.movieId === movieId);
    const total = movieLines[0].totalWatchSeconds ?? 0n;
    const attributed = movieLines.reduce((sum, l) => sum + (l.watchSeconds ?? 0n), 0n);
    const parts = splitPool(shareOf.get(movieId) ?? 0n, [
      ...movieLines.map((l) => ({ line: l, seconds: l.watchSeconds ?? 0n })),
      { seconds: total > attributed ? total - attributed : 0n },
    ]);
    for (const part of parts) {
      if (!('line' in part)) continue;
      const id = part.line.statement.id;
      fresh.set(id, (fresh.get(id) ?? 0n) + studioShare(part.allocatedVnd, part.line.sharePercent));
    }
  }
  const statements = new Map(lines.map((l) => [l.statement.id, l.statement]));
  const adjustments: SystemAdjustment[] = [];
  for (const [id, statement] of statements) {
    const earlier = await tx.statementAdjustment.aggregate({
      where: { sourceStatementId: id, kind: AdjustmentKind.SVOD_RECALCULATION, ...SETTLED },
      _sum: { amountVnd: true },
    });
    const diff = (fresh.get(id) ?? 0n) - statement.svodShareVnd - (earlier._sum.amountVnd ?? 0n);
    if (diff === 0n) continue;
    adjustments.push({
      studioId: statement.studioId,
      kind: AdjustmentKind.SVOD_RECALCULATION,
      amountVnd: diff,
      reason: `Phần chia gói Tháng tháng ${month} (bảng kê ${statement.number}) được tính lại sau khi chốt`,
      sourceStatementId: id,
    });
  }
  return adjustments;
}
