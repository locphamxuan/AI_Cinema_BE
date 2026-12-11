import { ForbiddenException } from '@nestjs/common';
import { ProjectFinanceService } from './project-finance.service';

const CM = { id: 'cm', roles: ['CONTENT_MANAGER'] } as never;

function setup() {
  const access = { project: jest.fn() };
  const films = { film: jest.fn().mockResolvedValue({ movieId: 'p1', revenueVnd: 900 }) };
  const commissions = { ledgers: jest.fn().mockResolvedValue([{ movieId: 'p1', studioName: 'Studio A' }]) };
  const service = new ProjectFinanceService(access as never, films as never, commissions as never);
  return { access, films, commissions, service };
}

describe('ProjectFinanceService', () => {
  it("returns the film's figures and the commission of its studios", async () => {
    const { service, access, films, commissions } = setup();

    const finance = await service.forProject('p1', CM);

    expect(access.project).toHaveBeenCalledWith('p1', CM, 'read');
    expect(films.film).toHaveBeenCalledWith('p1');
    expect(commissions.ledgers).toHaveBeenCalledWith({ movieId: 'p1' });
    expect(finance).toEqual({
      film: { movieId: 'p1', revenueVnd: 900 },
      commissions: [{ movieId: 'p1', studioName: 'Studio A' }],
    });
  });

  it('reads nothing of a project the Content Manager does not manage', async () => {
    const { service, access, films, commissions } = setup();
    access.project.mockRejectedValue(new ForbiddenException());

    await expect(service.forProject('p1', CM)).rejects.toThrow(ForbiddenException);
    expect(films.film).not.toHaveBeenCalled();
    expect(commissions.ledgers).not.toHaveBeenCalled();
  });
});
