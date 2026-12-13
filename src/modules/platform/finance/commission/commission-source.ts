import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import type { EpisodeSales } from './commission-calc';

/** Narrows the ledger to one film, one studio, or both. */
export interface CommissionScope {
  movieId?: string;
  studioId?: string;
}

interface SalesRow {
  studio_id: string;
  studio_name: string;
  contract_id: string;
  commission_percent: number;
  movie_id: string;
  movie_title: string;
  episode_id: string;
  episode_number: number;
  season_number: number;
  season_episode_number: number;
  multi_season: boolean;
  episode_title: string;
  unlocks: number;
  gross_vnd: bigint;
  refund_vnd: bigint;
}

/**
 * The raw figures of the studio commissions, read from the Coin ledger (11/12/2026). Each episode belongs to the signed
 * contract that delivered it: its approved version was uploaded under a hand-off, whose signed round sets the studio and
 * the commission (a contract signed before commissions existed has none and earns nothing, owner 11/12/2026). Films
 * taken off for good or deleted are left out, as on the profit dashboard. Per episode, every unlock
 * since it was published: the main Coins spent and the main Coins refunded, both at the purchase's rate (BR-49, BR-50),
 * the same sums the profit dashboard counts.
 */
@Injectable()
export class CommissionSource {
  constructor(private readonly prisma: PrismaService) {}

  async episodes(scope: CommissionScope = {}, db: PrismaService | PrismaTx = this.prisma): Promise<EpisodeSales[]> {
    const movie = scope.movieId ? Prisma.sql`AND e.movie_id = ${scope.movieId}::uuid` : Prisma.empty;
    const studio = scope.studioId ? Prisma.sql`AND c.studio_id = ${scope.studioId}::uuid` : Prisma.empty;
    const rows = await db.$queryRaw<SalesRow[]>(Prisma.sql`
      WITH attributed AS (
        SELECT e.id AS episode_id, e.movie_id, e.episode_number, e.title AS episode_title,
          c.id AS contract_id, c.studio_id, c.commission_percent, se.season_number,
          -- 13/12/2026: the place of the episode in its season, as Studio Web and the web portal number them.
          (SELECT COUNT(*)::int FROM episodes o WHERE o.season_id = e.season_id AND o.episode_number <= e.episode_number)
            AS season_episode_number,
          (mp.project_type = 'MULTI_SEASON' OR (SELECT COUNT(*) FROM seasons x WHERE x.movie_id = e.movie_id) > 1)
            AS multi_season
        FROM episodes e
        JOIN seasons se ON se.id = e.season_id
        -- Owner, 11/12/2026: a film taken off the platform for good, or deleted, leaves every finance screen.
        JOIN movie_projects mp ON mp.id = e.movie_id AND mp.status NOT IN ('REMOVED', 'DELETED')
        JOIN media_assets ma ON ma.id = e.approved_media_asset_id
        JOIN LATERAL (
          SELECT id, studio_id, commission_percent FROM contracts
          WHERE handoff_id = ma.studio_handoff_id AND status = 'SIGNED' AND commission_percent IS NOT NULL
          ORDER BY created_at DESC LIMIT 1
        ) c ON true
        WHERE true ${movie} ${studio}
      ), sales AS (
        SELECT ea.episode_id, COUNT(*)::int AS unlocks, SUM(ABS(p.main_amount)::bigint * p.rate_vnd)::bigint AS vnd
        FROM episode_accesses ea
        JOIN coin_transactions p ON p.id = ea.coin_transaction_id AND p.entry_type = 'EPISODE_PURCHASE'
        WHERE ea.episode_id IN (SELECT episode_id FROM attributed)
        GROUP BY ea.episode_id
      ), refunds AS (
        SELECT ea.episode_id, SUM(ABS(r.main_amount)::bigint * p.rate_vnd)::bigint AS vnd
        FROM coin_transactions r
        JOIN episode_accesses ea ON r.reference_type = 'EPISODE_ACCESS' AND r.reference_id = ea.id
        JOIN coin_transactions p ON p.id = ea.coin_transaction_id AND p.entry_type = 'EPISODE_PURCHASE'
        WHERE r.entry_type = 'REFUND' AND ea.episode_id IN (SELECT episode_id FROM attributed)
        GROUP BY ea.episode_id
      )
      SELECT a.studio_id, st.name AS studio_name, a.contract_id, a.commission_percent, a.movie_id,
        m.title AS movie_title, a.episode_id, a.episode_number, a.season_number, a.season_episode_number,
        COALESCE(a.multi_season, false) AS multi_season, a.episode_title, s.unlocks,
        s.vnd AS gross_vnd, COALESCE(r.vnd, 0)::bigint AS refund_vnd
      FROM attributed a
      JOIN sales s ON s.episode_id = a.episode_id
      LEFT JOIN refunds r ON r.episode_id = a.episode_id
      JOIN studios st ON st.id = a.studio_id
      JOIN movies m ON m.id = a.movie_id
      ORDER BY m.title, a.movie_id, st.name, a.studio_id, a.episode_number`);
    return rows.map((r) => ({
      studioId: r.studio_id,
      studioName: r.studio_name,
      contractId: r.contract_id,
      commissionPercent: r.commission_percent,
      movieId: r.movie_id,
      movieTitle: r.movie_title,
      episodeId: r.episode_id,
      episodeNumber: r.episode_number,
      seasonNumber: r.season_number,
      seasonEpisodeNumber: r.season_episode_number,
      multiSeason: r.multi_season,
      episodeTitle: r.episode_title,
      unlockCount: r.unlocks,
      grossVnd: r.gross_vnd,
      refundVnd: r.refund_vnd,
    }));
  }
}
