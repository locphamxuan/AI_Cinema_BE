import { Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { FilmFinanceService } from 'src/modules/platform/finance/film-finance.service';
import { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import { CommissionService } from './commission.service';

/**
 * RS-13: the Content Manager of a project reads its money, nothing more: the film's revenue, cost and profit as the
 * Admin's dashboard shows them, and the commission of each studio that delivered its episodes.
 */
@Injectable()
export class ProjectFinanceService {
  constructor(
    private readonly access: ProjectAccessService,
    private readonly films: FilmFinanceService,
    private readonly commissions: CommissionService,
  ) {}

  async forProject(projectId: string, user: AuthenticatedUser) {
    await this.access.project(projectId, user, 'read');
    const [film, commissions] = await Promise.all([
      this.films.film(projectId),
      this.commissions.ledgers({ movieId: projectId }),
    ]);
    return { film, commissions };
  }
}
