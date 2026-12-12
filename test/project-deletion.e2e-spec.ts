import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { type Actor, bootApp, signIn } from './support/api';
import { readyEpisode, release, unpublish } from './support/media';
import { fundWallet, registerMember } from './support/members';
import { episodesOf, projectInProduction } from './support/projects';

const PRICE = 10;

/**
 * Owner, 12/12/2026: deleting a movie removes it from the database with everything that belongs to it, after the
 * members who bought one of its episodes got their Coins back. The Coin ledger and the audit trail stay.
 */
describe('Deleting a movie (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let admin: Actor;
  let manager: Actor;
  let otherManager: Actor;

  beforeAll(async () => {
    app = await bootApp();
    prisma = app.get(PrismaService);
    [admin, manager, otherManager] = await Promise.all([
      signIn(app, 'admin@aicinema.com'),
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
    ]);
  }, 60000);

  afterAll(() => app.close());

  it('refunds the buyers, then deletes the movie and all its rows', async () => {
    const project = await projectInProduction(manager, 1);
    const [episode] = episodesOf(project);
    await manager.patch(`/projects/${project.id}`, { synopsis: 'Phim sẽ bị xoá hẳn khỏi hệ thống.' });
    await readyEpisode(manager, otherManager, episode.id, PRICE);
    const [published] = await release<{ id: string }[]>(manager, `/episodes/${episode.id}/publications`, {});

    const member = await registerMember(app);
    await fundWallet(app, member.id, PRICE);
    await member.post(`/episodes/${episode.id}/purchase`, {}, 201);

    // A movie with an episode still out cannot go.
    await admin.call('delete', `/projects/${project.id}`, undefined, 409);
    await unpublish(
      manager,
      `/publications/${published.id}/unpublish`,
      { mode: 'REMOVAL', reason: 'MANUAL', note: 'Gỡ hẳn trước khi xoá phim.' },
      200,
    );
    await manager.call('delete', `/projects/${project.id}`, undefined, 403);
    await admin.call('delete', `/projects/${project.id}`, undefined, 204);

    const where = { movieId: project.id };
    await expect(
      Promise.all([
        prisma.movie.count({ where: { id: project.id } }),
        prisma.movieProject.count({ where: { id: project.id } }),
        prisma.episode.count({ where }),
        prisma.mediaAsset.count({ where: { episode: where } }),
        prisma.contract.count({ where: { projectId: project.id } }),
        prisma.studioHandoff.count({ where: { projectId: project.id } }),
        prisma.productionCostEntry.count({ where: { projectId: project.id } }),
      ]),
    ).resolves.toEqual([0, 0, 0, 0, 0, 0, 0]);

    // The Coins came back to the buyer, and the deletion is on the audit trail.
    const wallet = await member.get<{ mainBalance: number }>('/wallet');
    expect(wallet.mainBalance).toBe(PRICE);
    const audit = await prisma.auditLog.findFirst({ where: { action: 'PROJECT_DELETED', entityId: project.id } });
    expect(audit).not.toBeNull();
    await admin.get(`/projects/${project.id}`, 404);
  }, 240000);
});
