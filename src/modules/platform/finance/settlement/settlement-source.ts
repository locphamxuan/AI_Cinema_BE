import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { PeriodRange } from '../finance-period';
import type { ContractWatch, EpisodeSales } from './settlement-calc';

/**
 * Each episode with the signed contract that delivered it: its approved version was uploaded under a hand-off, and
 * that hand-off's signed round sets the studio and the shares (RS-07). A contract signed before revenue sharing
 * existed carries no shares and is left out (RS-02).
 */
const ATTRIBUTED = Prisma.sql`
  attributed AS (
    SELECT e.id AS episode_id, e.movie_id, c.id AS contract_id, c.studio_id,
      c.svod_share_percent AS svod, c.tvod_share_percent AS tvod
    FROM episodes e
    JOIN media_assets ma ON ma.id = e.approved_media_asset_id
    JOIN LATERAL (
      SELECT id, studio_id, svod_share_percent, tvod_share_percent FROM contracts
      WHERE handoff_id = ma.studio_handoff_id AND status = 'SIGNED' AND svod_share_percent IS NOT NULL
      ORDER BY created_at DESC LIMIT 1
    ) c ON true
  )`;

interface SalesRow {
  studio_id: string;
  contract_id: string;
  tvod: number;
  movie_id: string;
  episode_id: string;
  unlocks: number;
  gross_vnd: bigint;
  refund_vnd: bigint;
}

interface WatchRow {
  movie_id: string;
  studio_id: string;
  contract_id: string;
  svod: number;
  seconds: bigint;
}

/** One film's BR-48 share of a month and the plan members' watch seconds it was split by. */
export interface MovieShare {
  movieId: string;
  movieShareVnd: bigint;
  totalSeconds: bigint;
}

/** The raw figures of a month the statements are worked out from, read from the Coin ledger and BR-48. */
@Injectable()
export class SettlementSource {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * TVOD per episode: main Coins spent unlocking it in the month and main Coins refunded in the month, both at the
   * purchase's rate (BR-49, BR-50), the same sums the profit dashboard uses. A refund counts in the month it is made,
   * so a month already settled is never reopened.
   */
  async episodeSales({ from, to }: PeriodRange): Promise<EpisodeSales[]> {
    const rows = await this.prisma.$queryRaw<SalesRow[]>(Prisma.sql`
      WITH ${ATTRIBUTED}, sales AS (
        SELECT ea.episode_id, COUNT(*)::int AS unlocks, SUM(ABS(p.main_amount)::bigint * p.rate_vnd)::bigint AS vnd
        FROM episode_accesses ea
        JOIN coin_transactions p ON p.id = ea.coin_transaction_id AND p.entry_type = 'EPISODE_PURCHASE'
        WHERE p.created_at >= ${from} AND p.created_at < ${to}
        GROUP BY ea.episode_id
      ), refunds AS (
        SELECT ea.episode_id, SUM(ABS(r.main_amount)::bigint * p.rate_vnd)::bigint AS vnd
        FROM coin_transactions r
        JOIN episode_accesses ea ON r.reference_type = 'EPISODE_ACCESS' AND r.reference_id = ea.id
        JOIN coin_transactions p ON p.id = ea.coin_transaction_id AND p.entry_type = 'EPISODE_PURCHASE'
        WHERE r.entry_type = 'REFUND' AND r.created_at >= ${from} AND r.created_at < ${to}
        GROUP BY ea.episode_id
      )
      SELECT a.studio_id, a.contract_id, a.tvod, a.movie_id, a.episode_id,
        COALESCE(s.unlocks, 0)::int AS unlocks, COALESCE(s.vnd, 0)::bigint AS gross_vnd,
        COALESCE(r.vnd, 0)::bigint AS refund_vnd
      FROM attributed a
      LEFT JOIN sales s ON s.episode_id = a.episode_id
      LEFT JOIN refunds r ON r.episode_id = a.episode_id
      WHERE s.episode_id IS NOT NULL OR r.episode_id IS NOT NULL`);
    return rows.map((r) => ({
      studioId: r.studio_id,
      contractId: r.contract_id,
      sharePercent: r.tvod,
      movieId: r.movie_id,
      episodeId: r.episode_id,
      unlockCount: r.unlocks,
      grossVnd: r.gross_vnd,
      refundVnd: r.refund_vnd,
    }));
  }

  /** The films' BR-48 shares of the month, with the watch seconds each film was given its share for. */
  async movieShares(period: string): Promise<MovieShare[]> {
    const rows = await this.prisma.revenueAllocation.findMany({
      where: { period, allocatedVnd: { gt: 0 } },
      select: { movieId: true, allocatedVnd: true, movieWatchSeconds: true },
    });
    return rows.map((r) => ({ movieId: r.movieId, movieShareVnd: r.allocatedVnd, totalSeconds: r.movieWatchSeconds }));
  }

  /** SVOD basis: plan members' watch seconds of each contract's episodes, per film, the sessions BR-48 counts. */
  async contractWatches({ from, to }: PeriodRange): Promise<Map<string, ContractWatch[]>> {
    const rows = await this.prisma.$queryRaw<WatchRow[]>(Prisma.sql`
      WITH ${ATTRIBUTED}
      SELECT a.movie_id, a.studio_id, a.contract_id, a.svod, SUM(ss.total_watched_seconds)::bigint AS seconds
      FROM streaming_sessions ss
      JOIN attributed a ON a.episode_id = ss.episode_id
      WHERE ss.access_type = 'SUBSCRIPTION' AND ss.user_id IS NOT NULL
        AND ss.started_at >= ${from} AND ss.started_at < ${to}
      GROUP BY a.movie_id, a.studio_id, a.contract_id, a.svod
      HAVING SUM(ss.total_watched_seconds) > 0
      ORDER BY a.movie_id, a.contract_id`);
    const byMovie = new Map<string, ContractWatch[]>();
    for (const r of rows) {
      const list = byMovie.get(r.movie_id) ?? [];
      list.push({ studioId: r.studio_id, contractId: r.contract_id, sharePercent: r.svod, seconds: r.seconds });
      byMovie.set(r.movie_id, list);
    }
    return byMovie;
  }
}
