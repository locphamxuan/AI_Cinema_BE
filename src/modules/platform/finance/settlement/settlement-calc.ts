import { RevenueSource, StatementStatus } from '@prisma/client';
import { splitPool } from '../revenue-allocation.service';

/** One statement line before it is stored: a source of a film (SVOD) or of an episode (TVOD) under one contract. */
export interface LineDraft {
  studioId: string;
  contractId: string;
  movieId: string;
  episodeId: string | null;
  source: RevenueSource;
  grossVnd: bigint;
  refundVnd: bigint;
  netVnd: bigint;
  sharePercent: number;
  studioShareVnd: bigint;
  unlockCount: number | null;
  watchSeconds: bigint | null;
  totalWatchSeconds: bigint | null;
  movieShareVnd: bigint | null;
}

/**
 * The studio's part of a net amount, rounded toward zero so the platform keeps the rounding remainder either way:
 * studio share + platform share always equals the net, and a negative month (refunds) is shared the same way.
 */
export function studioShare(netVnd: bigint, percent: number): bigint {
  return (netVnd * BigInt(percent)) / 100n;
}

/** Plan members' watch seconds of one contract's episodes of a film in the month. */
export interface ContractWatch {
  studioId: string;
  contractId: string;
  sharePercent: number;
  seconds: bigint;
}

/**
 * SVOD lines of one film: its BR-48 share is split by the watch seconds of each contract's episodes, largest remainder
 * as for the films themselves. Episodes no contract delivered (or watched outside any) keep their part for the
 * platform, so it takes part in the split but yields no line.
 */
export function svodLines(
  movie: { movieId: string; movieShareVnd: bigint; totalSeconds: bigint },
  watches: ContractWatch[],
): LineDraft[] {
  const attributed = watches.reduce((sum, w) => sum + w.seconds, 0n);
  const unattributed = movie.totalSeconds > attributed ? movie.totalSeconds - attributed : 0n;
  const parts = splitPool(movie.movieShareVnd, [...watches, { seconds: unattributed }]);
  return parts.flatMap((part) => {
    if (!('contractId' in part)) return [];
    return [
      {
        studioId: part.studioId,
        contractId: part.contractId,
        movieId: movie.movieId,
        episodeId: null,
        source: RevenueSource.SVOD,
        grossVnd: part.allocatedVnd,
        refundVnd: 0n,
        netVnd: part.allocatedVnd,
        sharePercent: part.sharePercent,
        studioShareVnd: studioShare(part.allocatedVnd, part.sharePercent),
        unlockCount: null,
        watchSeconds: part.seconds,
        totalWatchSeconds: movie.totalSeconds,
        movieShareVnd: movie.movieShareVnd,
      },
    ];
  });
}

/** One episode's unlocks of the month under the contract that delivered it. */
export interface EpisodeSales {
  studioId: string;
  contractId: string;
  sharePercent: number;
  movieId: string;
  episodeId: string;
  unlockCount: number;
  grossVnd: bigint;
  refundVnd: bigint;
}

export function tvodLine(sales: EpisodeSales): LineDraft {
  const netVnd = sales.grossVnd - sales.refundVnd;
  return {
    studioId: sales.studioId,
    contractId: sales.contractId,
    movieId: sales.movieId,
    episodeId: sales.episodeId,
    source: RevenueSource.TVOD,
    grossVnd: sales.grossVnd,
    refundVnd: sales.refundVnd,
    netVnd,
    sharePercent: sales.sharePercent,
    studioShareVnd: studioShare(netVnd, sales.sharePercent),
    unlockCount: sales.unlockCount,
    watchSeconds: null,
    totalWatchSeconds: null,
    movieShareVnd: null,
  };
}

export interface StatementTotals {
  svodShareVnd: bigint;
  tvodShareVnd: bigint;
  adjustmentVnd: bigint;
  totalDueVnd: bigint;
}

export function statementTotals(
  lines: Pick<LineDraft, 'source' | 'studioShareVnd'>[],
  adjustments: { amountVnd: bigint }[],
): StatementTotals {
  const sum = (source: RevenueSource) =>
    lines.filter((l) => l.source === source).reduce((total, l) => total + l.studioShareVnd, 0n);
  const svodShareVnd = sum(RevenueSource.SVOD);
  const tvodShareVnd = sum(RevenueSource.TVOD);
  const adjustmentVnd = adjustments.reduce((total, a) => total + a.amountVnd, 0n);
  return { svodShareVnd, tvodShareVnd, adjustmentVnd, totalDueVnd: svodShareVnd + tvodShareVnd + adjustmentVnd };
}

/** "SK-202612-9F2B4C6E": the month and the start of the studio id. */
export function statementNumber(period: string, studioId: string): string {
  return `SK-${period.replace('-', '')}-${studioId.slice(0, 8).toUpperCase()}`;
}

export const PAYMENT_STATUS = {
  NOTHING_DUE: 'NOTHING_DUE',
  UNPAID: 'UNPAID',
  PARTIALLY_PAID: 'PARTIALLY_PAID',
  PAID: 'PAID',
  ON_HOLD: 'ON_HOLD',
} as const;
export type PaymentStatus = (typeof PAYMENT_STATUS)[keyof typeof PAYMENT_STATUS];

/** Derived, never stored: a disputed statement is on hold; one owing nothing (zero or carried) has nothing to pay. */
export function paymentStatus(statement: { status: StatementStatus; totalDueVnd: bigint; paidVnd: bigint }) {
  if (statement.status === StatementStatus.DISPUTED) return PAYMENT_STATUS.ON_HOLD;
  if (statement.totalDueVnd <= 0n) return PAYMENT_STATUS.NOTHING_DUE;
  if (statement.paidVnd === 0n) return PAYMENT_STATUS.UNPAID;
  return statement.paidVnd < statement.totalDueVnd ? PAYMENT_STATUS.PARTIALLY_PAID : PAYMENT_STATUS.PAID;
}

/** The studio's window to acknowledge or dispute a statement it was given (contract clause 3.7). */
export const ACKNOWLEDGE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
