import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { episodeCommission } from './commission/commission-calc';
import { CommissionSource } from './commission/commission-source';

interface FinanceRow {
  movie_id: string;
  title: string;
  studio_name: string | null;
  created_at: Date;
  budget_vnd: bigint;
  /** Null while no contract of a studio still on the film is signed. */
  signed_vnd: bigint | null;
  sales_vnd: bigint;
  refund_vnd: bigint;
}

interface PlanRow {
  period: string;
  vnd: bigint;
  payments: number;
}

export interface FilmFinance {
  movieId: string;
  title: string;
  /** Studio and creation date tell apart two films with the same title. */
  studioName: string | null;
  createdAt: Date;
  /**
   * The value of the signed contracts of its studios, plus what was forfeited to replaced studios (BR-59); the
   * production budget while no studio on the film has signed (`costEstimated`).
   */
  productionCostVnd: number;
  costEstimated: boolean;
  /** Main Coins spent unlocking its episodes (BR-49). */
  grossSalesVnd: number;
  /** The main Coins refunded when an episode was taken down (BR-52). */
  refundedVnd: number;
  /** Episode sales less refunds: the film's whole revenue, the Monthly plan belongs to no film (11/12/2026). */
  revenueVnd: number;
  /** Commission its studios earned on those unlocks, paid or not. */
  commissionVnd: number;
  profitVnd: number;
}

/** Profit of one film: Lợi nhuận = Doanh thu mở khóa tập − Chi phí sản xuất − Hoa hồng hãng phim. */
export function financeOf(row: FinanceRow, commissionVnd: bigint): FilmFinance {
  const cost = Number(row.signed_vnd ?? row.budget_vnd);
  const gross = Number(row.sales_vnd);
  const refunded = Number(row.refund_vnd);
  const revenue = gross - refunded;
  const commission = Number(commissionVnd);
  return {
    movieId: row.movie_id,
    title: row.title,
    studioName: row.studio_name,
    createdAt: row.created_at,
    productionCostVnd: cost,
    costEstimated: row.signed_vnd === null,
    grossSalesVnd: gross,
    refundedVnd: refunded,
    revenueVnd: revenue,
    commissionVnd: commission,
    profitVnd: revenue - cost - commission,
  };
}

/** Sums of every film. */
export function totalsOf(films: FilmFinance[]) {
  const sum = (pick: (f: FilmFinance) => number) => films.reduce((total, f) => total + pick(f), 0);
  return {
    productionCostVnd: sum((f) => f.productionCostVnd),
    revenueVnd: sum((f) => f.revenueVnd),
    commissionVnd: sum((f) => f.commissionVnd),
    profitVnd: sum((f) => f.profitVnd),
    costedMovies: films.filter((f) => f.productionCostVnd > 0).length,
  };
}

/**
 * MF-5 Financial Dashboard, Admin only (11/12/2026). Per film: its cost (the signed contracts' value, the budget
 * before), its revenue from episode unlocks (main Coins at the purchase's rate, refunds taken off: BR-49, BR-50,
 * BR-52), the studios' commission on it, and the profit. The Monthly plan belongs to no film: its main Coins are the
 * platform's own revenue, shown month by month. Films taken off the platform for good (REMOVED) or deleted are left out.
 */
@Injectable()
export class FilmFinanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commissions: CommissionSource,
  ) {}

  async films() {
    const [rows, commission, planMonths] = await Promise.all([
      this.rows(Prisma.empty),
      this.commissionByMovie(),
      this.planMonths(),
    ]);
    const films = rows.map((row) => financeOf(row, commission.get(row.movie_id) ?? 0n));
    const totals = totalsOf(films);
    const planRevenueVnd = planMonths.reduce((total, m) => total + m.revenueVnd, 0);
    return {
      totals: { ...totals, planRevenueVnd, platformProfitVnd: planRevenueVnd + totals.profitVnd },
      planMonths,
      films,
    };
  }

  /** One film as the dashboard shows it; null once it left the finance tab (taken down for good, deleted). */
  async film(movieId: string): Promise<FilmFinance | null> {
    const [[row], commission] = await Promise.all([
      this.rows(Prisma.sql`AND m.id = ${movieId}::uuid`),
      this.commissionByMovie(movieId),
    ]);
    return row ? financeOf(row, commission.get(row.movie_id) ?? 0n) : null;
  }

  private async commissionByMovie(movieId?: string): Promise<Map<string, bigint>> {
    const byMovie = new Map<string, bigint>();
    for (const sales of await this.commissions.episodes({ movieId })) {
      const { commissionVnd } = episodeCommission(sales);
      byMovie.set(sales.movieId, (byMovie.get(sales.movieId) ?? 0n) + commissionVnd);
    }
    return byMovie;
  }

  /** Main Coins paid for Monthly plans per month in Vietnam, newest first; a refunded payment is no longer PAID. */
  private async planMonths() {
    const rows = await this.prisma.$queryRaw<PlanRow[]>(Prisma.sql`
      SELECT to_char(sc.attempted_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') AS period,
        SUM(sc.main_coins_charged::bigint * ct.rate_vnd)::bigint AS vnd, COUNT(*)::int AS payments
      FROM subscription_cycles sc
      JOIN coin_transactions ct ON ct.id = sc.coin_transaction_id
      WHERE sc.status = 'PAID'
      GROUP BY 1
      ORDER BY 1 DESC`);
    return rows.map((r) => ({ period: r.period, revenueVnd: Number(r.vnd), payments: r.payments }));
  }

  private rows(filter: Prisma.Sql): Promise<FinanceRow[]> {
    return this.prisma.$queryRaw<FinanceRow[]>(Prisma.sql`
      WITH budget AS (
        SELECT project_id AS movie_id, SUM(amount_vnd)::bigint AS vnd FROM production_cost_entries GROUP BY project_id
      ), signed AS (
        -- A replaced studio's contract (its hand-off SUPERSEDED) costs only what was forfeited to it, counted below.
        SELECT c.project_id AS movie_id, SUM(c.cost_vnd)::bigint AS vnd
        FROM contracts c
        LEFT JOIN studio_handoffs h ON h.id = c.handoff_id
        WHERE c.status = 'SIGNED' AND c.cost_vnd IS NOT NULL AND h.milestone_status IS DISTINCT FROM 'SUPERSEDED'
        GROUP BY c.project_id
      ), forfeited AS (
        SELECT project_id AS movie_id, SUM(forfeited_vnd)::bigint AS vnd FROM studio_handoffs
        WHERE milestone_status = 'SUPERSEDED' GROUP BY project_id
      ), sales AS (
        SELECT e.movie_id, SUM(ABS(p.main_amount)::bigint * p.rate_vnd)::bigint AS vnd
        FROM episode_accesses ea
        JOIN coin_transactions p ON p.id = ea.coin_transaction_id AND p.entry_type = 'EPISODE_PURCHASE'
        JOIN episodes e ON e.id = ea.episode_id
        GROUP BY e.movie_id
      ), refund AS (
        SELECT e.movie_id, SUM(ABS(r.main_amount)::bigint * p.rate_vnd)::bigint AS vnd
        FROM coin_transactions r
        JOIN episode_accesses ea ON r.reference_type = 'EPISODE_ACCESS' AND r.reference_id = ea.id
        JOIN coin_transactions p ON p.id = ea.coin_transaction_id AND p.entry_type = 'EPISODE_PURCHASE'
        JOIN episodes e ON e.id = ea.episode_id
        WHERE r.entry_type = 'REFUND'
        GROUP BY e.movie_id
      )
      SELECT m.id AS movie_id, m.title, s.name AS studio_name, m.created_at,
        COALESCE(budget.vnd, 0)::bigint AS budget_vnd,
        (signed.vnd + COALESCE(forfeited.vnd, 0))::bigint AS signed_vnd,
        COALESCE(sales.vnd, 0)::bigint AS sales_vnd, COALESCE(refund.vnd, 0)::bigint AS refund_vnd
      FROM movies m
      JOIN movie_projects mp ON mp.id = m.id
        -- Owner, 03/12/2026: a film taken off the platform for good, or deleted, leaves the finance tab.
        AND mp.status NOT IN ('REMOVED', 'DELETED')
      LEFT JOIN studios s ON s.id = mp.studio_id
      LEFT JOIN budget ON budget.movie_id = m.id
      LEFT JOIN signed ON signed.movie_id = m.id
      LEFT JOIN forfeited ON forfeited.movie_id = m.id
      LEFT JOIN sales ON sales.movie_id = m.id
      LEFT JOIN refund ON refund.movie_id = m.id
      WHERE true ${filter}
      ORDER BY m.title, m.created_at`);
  }
}
