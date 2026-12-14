import { Injectable } from '@nestjs/common';
import { ContractStatus, ProjectStatus, StudioMilestoneStatus } from '@prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';

/** Owner, 11/12/2026: a film taken off the platform for good, or deleted, leaves every finance screen. */
export const LEFT_FINANCE = [ProjectStatus.REMOVED, ProjectStatus.DELETED];

const HANDOFF = { select: { milestoneStatus: true, forfeitedVnd: true } } as const;

/**
 * What the studio earns from a signed contract: its value, or, once its studio was replaced (BR-52), only what the
 * Admin entered as spent on that studio when replacing it; the rest went back to the budget.
 */
export function earnedValueOf(contract: {
  costVnd: bigint | null;
  handoff: { milestoneStatus: StudioMilestoneStatus; forfeitedVnd: bigint } | null;
}): bigint {
  if (contract.handoff?.milestoneStatus === StudioMilestoneStatus.SUPERSEDED) return contract.handoff.forfeitedVnd;
  return contract.costVnd ?? 0n;
}

export interface ContractValue {
  id: string;
  round: number;
  createdAt: Date;
  commissionPercent: number | null;
  costVnd: bigint;
  /** What the studio earns from it: the value, or the forfeited part when the studio was replaced. */
  valueVnd: bigint;
  replaced: boolean;
  approvedEpisodes: number;
  totalEpisodes: number;
  /** Earned once the Content Manager approved every episode of the film; a replaced studio at once. */
  earned: boolean;
  studio: { id: string; name: string };
  project: { id: string; movie: { title: string } };
}

/**
 * The value of each signed contract, as the studio earns it (owner, 12/12/2026): the whole value, paid once, after the
 * Content Manager approved every episode of the film (contract article 3.3). Whether it was paid is tracked outside the
 * system; nothing here records a payment.
 */
@Injectable()
export class ContractValueService {
  constructor(private readonly prisma: PrismaService) {}

  /** Every signed contract, or one studio's, newest first. */
  async values(studioId?: string): Promise<ContractValue[]> {
    const contracts = await this.prisma.contract.findMany({
      where: {
        status: ContractStatus.SIGNED,
        project: { status: { notIn: LEFT_FINANCE } },
        ...(studioId ? { studioId } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        round: true,
        createdAt: true,
        costVnd: true,
        commissionPercent: true,
        handoff: HANDOFF,
        studio: { select: { id: true, name: true } },
        project: { select: { id: true, movie: { select: { title: true } } } },
      },
    });
    const progress = await this.episodeProgress([...new Set(contracts.map((c) => c.project.id))]);
    return contracts.map(({ handoff, ...c }) => {
      const replaced = handoff?.milestoneStatus === StudioMilestoneStatus.SUPERSEDED;
      const { approved, total } = progress.get(c.project.id) ?? { approved: 0, total: 0 };
      return {
        ...c,
        costVnd: c.costVnd ?? 0n,
        valueVnd: earnedValueOf({ costVnd: c.costVnd, handoff }),
        replaced,
        approvedEpisodes: approved,
        totalEpisodes: total,
        earned: replaced || (total > 0 && approved === total),
      };
    });
  }

  /** How many episodes of each film the Content Manager has approved, out of all of them. */
  private async episodeProgress(projectIds: string[]): Promise<Map<string, { approved: number; total: number }>> {
    if (!projectIds.length) return new Map();
    const [all, approved] = await Promise.all([
      this.prisma.episode.groupBy({ by: ['movieId'], where: { movieId: { in: projectIds } }, _count: { _all: true } }),
      this.prisma.episode.groupBy({
        by: ['movieId'],
        where: { movieId: { in: projectIds }, approvedMediaAssetId: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const approvedOf = new Map(approved.map((row) => [row.movieId, row._count._all]));
    return new Map(
      all.map((row) => [row.movieId, { total: row._count._all, approved: approvedOf.get(row.movieId) ?? 0 }]),
    );
  }
}
