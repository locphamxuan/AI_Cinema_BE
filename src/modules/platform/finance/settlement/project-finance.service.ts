import { Injectable } from '@nestjs/common';
import { StatementStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { FilmFinanceService } from 'src/modules/platform/finance/film-finance.service';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';

/**
 * RS-13: the Content Manager of a project reads its money, nothing more: the film's revenue, production cost and
 * profit as the Admin's dashboard shows them, and the studio's share month by month with each statement's status.
 */
@Injectable()
export class ProjectFinanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly films: FilmFinanceService,
  ) {}

  async forProject(projectId: string, user: AuthenticatedUser) {
    await this.access.project(projectId, user, 'read');
    const [film, lines] = await Promise.all([
      this.films.film(projectId),
      this.prisma.statementLine.findMany({
        where: { movieId: projectId },
        select: {
          source: true,
          netVnd: true,
          studioShareVnd: true,
          statement: { select: { period: true, number: true, status: true, studio: { select: { name: true } } } },
        },
      }),
    ]);
    const months = new Map<string, MonthShare>();
    for (const line of lines) {
      const { period, number, status, studio } = line.statement;
      const key = `${period}:${number}`;
      const month = months.get(key) ?? {
        period,
        statementNumber: number,
        status,
        studioName: studio.name,
        svodNetVnd: 0n,
        tvodNetVnd: 0n,
        studioShareVnd: 0n,
      };
      if (line.source === 'SVOD') month.svodNetVnd += line.netVnd;
      else month.tvodNetVnd += line.netVnd;
      month.studioShareVnd += line.studioShareVnd;
      months.set(key, month);
    }
    return {
      film,
      months: [...months.values()].sort((a, b) => b.period.localeCompare(a.period)),
    };
  }
}

export interface MonthShare {
  period: string;
  statementNumber: string;
  status: StatementStatus;
  studioName: string;
  svodNetVnd: bigint;
  tvodNetVnd: bigint;
  studioShareVnd: bigint;
}
