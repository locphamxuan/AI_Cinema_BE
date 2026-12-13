import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';

/** How many months the studio's finance overview draws, the current one last. */
export const COMMISSION_MONTHS = 12;

export interface CommissionMonth {
  /** "2026-12", the month in Vietnam time. */
  period: string;
  unlockCount: number;
  /** Main Coins paid for the unlocks of that month, less the refunds made that month, at the purchase rate. */
  netVnd: number;
  commissionVnd: number;
}

interface MonthRow {
  period: string;
  unlocks: number;
  net_vnd: bigint;
  commission_vnd: bigint;
}

/** "2026-12" of `months` months back from `now` in Vietnam time, oldest first, the current month last. */
export function lastMonths(now: Date, months = COMMISSION_MONTHS): string[] {
  const [year, month] = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
  })
    .format(now)
    .split('-')
    .map(Number);
  return Array.from({ length: months }, (_, i) => {
    const d = new Date(Date.UTC(year, month - 1 - (months - 1 - i), 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

/**
 * The studio's commission month by month (owner, 14/12/2026), for the charts of its finance overview. The same episodes
 * and rules as CommissionSource: an episode counts for the signed contract that delivered it; an unlock adds to the
 * month it was paid in, a refund takes off in the month it was made; each month's commission is rounded down on its own,
 * so the months may add up to a few đồng less than the film totals. Every month of the window is listed, an empty one
 * at zero.
 */
@Injectable()
export class CommissionMonths {
  constructor(private readonly prisma: PrismaService) {}

  async of(studioId: string, now = new Date()): Promise<CommissionMonth[]> {
    const periods = lastMonths(now);
    const rows = await this.prisma.$queryRaw<MonthRow[]>(Prisma.sql`
      WITH attributed AS (
        SELECT e.id AS episode_id, c.commission_percent
        FROM episodes e
        JOIN movie_projects mp ON mp.id = e.movie_id AND mp.status NOT IN ('REMOVED', 'DELETED')
        JOIN media_assets ma ON ma.id = e.approved_media_asset_id
        JOIN LATERAL (
          SELECT studio_id, commission_percent FROM contracts
          WHERE handoff_id = ma.studio_handoff_id AND status = 'SIGNED' AND commission_percent IS NOT NULL
          ORDER BY created_at DESC LIMIT 1
        ) c ON true
        WHERE c.studio_id = ${studioId}::uuid
      ), moves AS (
        SELECT ea.episode_id, p.created_at AS at, 1 AS unlocks, ABS(p.main_amount)::bigint * p.rate_vnd AS vnd
        FROM episode_accesses ea
        JOIN coin_transactions p ON p.id = ea.coin_transaction_id AND p.entry_type = 'EPISODE_PURCHASE'
        WHERE ea.episode_id IN (SELECT episode_id FROM attributed)
        UNION ALL
        SELECT ea.episode_id, r.created_at, 0, -(ABS(r.main_amount)::bigint * p.rate_vnd)
        FROM coin_transactions r
        JOIN episode_accesses ea ON r.reference_type = 'EPISODE_ACCESS' AND r.reference_id = ea.id
        JOIN coin_transactions p ON p.id = ea.coin_transaction_id AND p.entry_type = 'EPISODE_PURCHASE'
        WHERE r.entry_type = 'REFUND' AND ea.episode_id IN (SELECT episode_id FROM attributed)
      ), per_episode AS (
        SELECT to_char(m.at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM') AS period, m.episode_id,
          SUM(m.unlocks)::int AS unlocks, SUM(m.vnd)::bigint AS net_vnd
        FROM moves m
        GROUP BY 1, 2
      )
      SELECT pe.period, SUM(pe.unlocks)::int AS unlocks, SUM(pe.net_vnd)::bigint AS net_vnd,
        SUM((pe.net_vnd * a.commission_percent) / 100)::bigint AS commission_vnd
      FROM per_episode pe
      JOIN attributed a ON a.episode_id = pe.episode_id
      WHERE pe.period >= ${periods[0]}
      GROUP BY pe.period`);
    const byPeriod = new Map(rows.map((r) => [r.period, r]));
    return periods.map((period) => {
      const row = byPeriod.get(period);
      return {
        period,
        unlockCount: row?.unlocks ?? 0,
        netVnd: Number(row?.net_vnd ?? 0n),
        commissionVnd: Number(row?.commission_vnd ?? 0n),
      };
    });
  }
}
