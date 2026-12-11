import { ForbiddenException } from '@nestjs/common';
import { StatementStatus } from '@prisma/client';
import { ProjectFinanceService } from './project-finance.service';

const CM = { id: 'cm', roles: ['CONTENT_MANAGER'] } as never;

const line = (period: string, number: string, source: 'SVOD' | 'TVOD', net: bigint, share: bigint) => ({
  source,
  netVnd: net,
  studioShareVnd: share,
  statement: { period, number, status: StatementStatus.FINALIZED, studio: { name: 'Studio A' } },
});

function setup() {
  const prisma = { statementLine: { findMany: jest.fn() } };
  const access = { project: jest.fn() };
  const films = { film: jest.fn().mockResolvedValue({ movieId: 'p1', revenueVnd: 900n }) };
  const service = new ProjectFinanceService(prisma as never, access as never, films as never);
  return { prisma, access, films, service };
}

describe('ProjectFinanceService', () => {
  it('adds the studio share up month by month, newest first', async () => {
    const { service, prisma, access } = setup();
    prisma.statementLine.findMany.mockResolvedValue([
      line('2026-10', 'SK-10', 'SVOD', 100n, 20n),
      line('2026-11', 'SK-11', 'SVOD', 200n, 40n),
      line('2026-11', 'SK-11', 'TVOD', 300n, 75n),
      line('2026-11', 'SK-11', 'TVOD', 100n, 25n),
    ]);

    const finance = await service.forProject('p1', CM);

    expect(access.project).toHaveBeenCalledWith('p1', CM, 'read');
    expect(finance.film).toEqual({ movieId: 'p1', revenueVnd: 900n });
    expect(finance.months).toEqual([
      {
        period: '2026-11',
        statementNumber: 'SK-11',
        status: StatementStatus.FINALIZED,
        studioName: 'Studio A',
        svodNetVnd: 200n,
        tvodNetVnd: 400n,
        studioShareVnd: 140n,
      },
      expect.objectContaining({ period: '2026-10', svodNetVnd: 100n, tvodNetVnd: 0n, studioShareVnd: 20n }),
    ]);
    expect(prisma.statementLine.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { movieId: 'p1' } }));
  });

  it('keeps a Content Manager out of a project not theirs', async () => {
    const { service, access, prisma } = setup();
    access.project.mockRejectedValue(new ForbiddenException());
    await expect(service.forProject('p2', CM)).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.statementLine.findMany).not.toHaveBeenCalled();
  });
});
