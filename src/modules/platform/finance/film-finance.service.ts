import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { periodOf } from './finance-period';

interface FinanceRow {
  movie_id: string;
  title: string;
  studio_name: string | null;
  created_at: Date;
  cost_vnd: bigint;
  sales_vnd: bigint;
  refund_vnd: bigint;
  plan_vnd: bigint;
  share_vnd: bigint;
}

export interface FilmFinance {
  movieId: string;
  title: string;
  /** Studio and creation date tell apart two films with the same title. */
  studioName: string | null;
  createdAt: Date;
  productionCostVnd: number;
  /** Main Coins spent unlocking its episodes, refunds already taken off (BR-49, BR-52). */
  episodeSalesVnd: number;
  /** The refunds taken off `episodeSalesVnd`. */
  refundedVnd: number;
  /** Its share of the Monthly-plan revenue of the months already shared (BR-48). */
  planShareVnd: number;
  revenueVnd: number;
  /** Revenue share owed to its studios on the statements already finalized (11/12/2026). */
  studioShareVnd: number;
  profitVnd: number;
}

/** Profit of one film from its raw sums: Lợi nhuận = Doanh thu − Phí sản xuất − Phần chia hãng phim. */
export function financeOf(row: FinanceRow): FilmFinance {
  const cost = Number(row.cost_vnd);
  const refunded = Number(row.refund_vnd);
  const sales = Number(row.sales_vnd) - refunded;
  const plan = Number(row.plan_vnd);
  const revenue = sales + plan;
  const share = Number(row.share_vnd);
  const profit = revenue - cost - share;
  return {
    movieId: row.movie_id,
    title: row.title,
    studioName: row.studio_name,
    createdAt: row.created_at,
    productionCostVnd: cost,
    episodeSalesVnd: sales,
    refundedVnd: refunded,
    planShareVnd: plan,
    revenueVnd: revenue,
    studioShareVnd: share,
    profitVnd: profit,
  };
}

/** Sums of every film. */
export function totalsOf(films: FilmFinance[]) {
  const sum = (pick: (f: FilmFinance) => number) => films.reduce((total, f) => total + pick(f), 0);
  const cost = sum((f) => f.productionCostVnd);
  const revenue = sum((f) => f.revenueVnd);
  const profit = sum((f) => f.profitVnd);
  return {
    productionCostVnd: cost,
    episodeSalesVnd: sum((f) => f.episodeSalesVnd),
    planShareVnd: sum((f) => f.planShareVnd),
    revenueVnd: revenue,
    studioShareVnd: sum((f) => f.studioShareVnd),
    profitVnd: profit,
    costedMovies: films.filter((f) => f.productionCostVnd > 0).length,
  };
}

/**
 * MF-5 Financial Dashboard, Admin only: per film, the production cost (production_cost_entries) against its revenue
 * from two sources: (a) main Coins spent unlocking its episodes, less the main Coins refunded when an episode was
 * taken down (BR-49, BR-52; bonus Coins are promotion cost, never revenue), both at the rate of the purchase
 * (BR-50); (b) its share of the Monthly-plan revenue (BR-48), which the monthly job shares once a month is over,
 * so the running month is not in it yet (`currentPeriod`, `lastSharedPeriod`). Films taken off the platform for
 * good (REMOVED) or deleted are left out.
 */
@Injectable()
export class FilmFinanceService {
  constructor(private readonly prisma: PrismaService) {}

  async films(now = new Date()) {
    const [rows, last] = await Promise.all([
      this.rows(Prisma.empty),
      this.prisma.revenueAllocation.findFirst({ orderBy: { period: 'desc' }, select: { period: true } }),
    ]);
    const films = rows.map(financeOf);
    return {
      currentPeriod: periodOf(now),
      lastSharedPeriod: last?.period ?? null,
      totals: totalsOf(films),
      films,
    };
  }

  /** One film as the dashboard shows it; null once it left the finance tab (taken down for good, deleted). */
  async film(movieId: string): Promise<FilmFinance | null> {
    const [row] = await this.rows(Prisma.sql`AND m.id = ${movieId}::uuid`);
    return row ? financeOf(row) : null;
  }

  private rows(filter: Prisma.Sql): Promise<FinanceRow[]> {
    return this.prisma.$queryRaw<FinanceRow[]>(Prisma.sql`
      WITH cost AS (
        SELECT project_id AS movie_id, SUM(amount_vnd)::bigint AS vnd FROM production_cost_entries GROUP BY project_id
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
      ), plan AS (
        SELECT movie_id, SUM(allocated_vnd)::bigint AS vnd FROM revenue_allocations GROUP BY movie_id
      ), share AS (
        -- Studio revenue share of the statements already finalized; a draft may still change.
        SELECT sl.movie_id, SUM(sl.studio_share_vnd)::bigint AS vnd
        FROM statement_lines sl
        JOIN studio_statements st ON st.id = sl.statement_id AND st.status <> 'DRAFT'
        GROUP BY sl.movie_id
      )
      SELECT m.id AS movie_id, m.title, s.name AS studio_name, m.created_at,
        COALESCE(cost.vnd, 0)::bigint AS cost_vnd, COALESCE(sales.vnd, 0)::bigint AS sales_vnd,
        COALESCE(refund.vnd, 0)::bigint AS refund_vnd, COALESCE(plan.vnd, 0)::bigint AS plan_vnd,
        COALESCE(share.vnd, 0)::bigint AS share_vnd
      FROM movies m
      JOIN movie_projects mp ON mp.id = m.id
        -- Owner, 03/12/2026: a film taken off the platform for good, or deleted, leaves the finance tab.
        AND mp.status NOT IN ('REMOVED', 'DELETED')
      LEFT JOIN studios s ON s.id = mp.studio_id
      LEFT JOIN cost ON cost.movie_id = m.id
      LEFT JOIN sales ON sales.movie_id = m.id
      LEFT JOIN refund ON refund.movie_id = m.id
      LEFT JOIN plan ON plan.movie_id = m.id
      LEFT JOIN share ON share.movie_id = m.id
      WHERE true ${filter}
      ORDER BY m.title, m.created_at`);
  }
}
