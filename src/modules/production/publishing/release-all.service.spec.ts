import { ConflictException } from '@nestjs/common';
import { EpisodeStatus, ProjectStatus, UserRole } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import type { PublicationService } from './publication.service';
import { ReleaseAllService } from './release-all.service';
import { assertProjectComplete, missingForRelease } from './release-gate';

jest.mock('./release-gate', () => ({ assertProjectComplete: jest.fn(), missingForRelease: jest.fn() }));

const MANAGER = { id: 'cm', role: UserRole.CONTENT_MANAGER };
const episode = (id: string, episodeNumber: number) => ({
  id,
  episodeNumber,
  status: EpisodeStatus.COMPLIANCE_PASSED,
  finalConfirmedAt: new Date(),
  movie: { id: 'p1' },
});

describe('ReleaseAllService', () => {
  const prisma = { episode: { findMany: jest.fn() } };
  const access = { project: jest.fn() };
  const publications = { publish: jest.fn() };
  const service = new ReleaseAllService(
    prisma as unknown as PrismaService,
    access as unknown as ProjectAccessService,
    publications as unknown as PublicationService,
  );
  const missing = missingForRelease as jest.MockedFunction<typeof missingForRelease>;
  const complete = assertProjectComplete as jest.MockedFunction<typeof assertProjectComplete>;

  beforeEach(() => {
    jest.clearAllMocks();
    access.project.mockResolvedValue({ id: 'p1', status: ProjectStatus.IN_PRODUCTION });
    complete.mockResolvedValue(undefined);
    missing.mockResolvedValue([]);
  });

  it('releases every confirmed Final Film of the project, in episode order', async () => {
    prisma.episode.findMany.mockResolvedValue([episode('e1', 1), episode('e2', 2)]);

    await expect(service.releaseAll('p1', MANAGER)).resolves.toEqual({ released: [1, 2] });

    expect(prisma.episode.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { movieId: 'p1', status: EpisodeStatus.COMPLIANCE_PASSED, finalConfirmedAt: { not: null } },
      }),
    );
    expect(publications.publish).toHaveBeenNthCalledWith(1, 'e1', {}, MANAGER);
    expect(publications.publish).toHaveBeenNthCalledWith(2, 'e2', {}, MANAGER);
  });

  it('releases nothing while one episode still misses something, and says which', async () => {
    prisma.episode.findMany.mockResolvedValue([episode('e1', 1), episode('e2', 2)]);
    missing.mockResolvedValueOnce([]).mockResolvedValueOnce(['a Coin price (BR-29)']);

    await expect(service.releaseAll('p1', MANAGER)).rejects.toMatchObject({
      response: {
        details: { reason: 'EPISODES_NOT_READY', episodes: [{ episodeNumber: 2, missing: ['a Coin price (BR-29)'] }] },
      },
    });
    expect(publications.publish).not.toHaveBeenCalled();
  });

  it('refuses while another episode of the project is unfinished', async () => {
    prisma.episode.findMany.mockResolvedValue([episode('e1', 1)]);
    complete.mockRejectedValue(new ConflictException('PROJECT_NOT_COMPLETE'));

    await expect(service.releaseAll('p1', MANAGER)).rejects.toBeInstanceOf(ConflictException);
    expect(publications.publish).not.toHaveBeenCalled();
  });

  it('refuses when no Final Film waits for its release', async () => {
    prisma.episode.findMany.mockResolvedValue([]);
    await expect(service.releaseAll('p1', MANAGER)).rejects.toMatchObject({
      response: { details: { reason: 'NOTHING_TO_RELEASE' } },
    });
  });

  it('refuses on a project that is not releasing', async () => {
    access.project.mockResolvedValue({ id: 'p1', status: ProjectStatus.DRAFT });
    await expect(service.releaseAll('p1', MANAGER)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.episode.findMany).not.toHaveBeenCalled();
  });
});
