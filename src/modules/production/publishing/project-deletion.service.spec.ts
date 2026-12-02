import { ProjectStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { ProjectDeletionService } from './project-deletion.service';

const ADMIN = { id: 'admin', role: 'ADMIN' } as AuthenticatedUser;

function setup(status: ProjectStatus = ProjectStatus.REMOVED) {
  const tx = {
    $queryRaw: jest.fn(),
    episode: { count: jest.fn().mockResolvedValue(0) },
    episodeAccess: { findMany: jest.fn().mockResolvedValue([{ episodeId: 'e1' }, { episodeId: 'e2' }]) },
    contract: { updateMany: jest.fn() },
    movieProject: { update: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((work: (db: unknown) => Promise<unknown>) => work(tx)) };
  const access = { project: jest.fn().mockResolvedValue({ id: 'p1', status, movie: { title: 'Nexus' } }) };
  const entitlements = { refundEpisodeRemoval: jest.fn() };
  const auditLog = { record: jest.fn() };
  const service = new ProjectDeletionService(
    prisma as never,
    access as never,
    entitlements as never,
    auditLog as never,
  );
  return { service, tx, entitlements, auditLog };
}

describe('ProjectDeletionService', () => {
  it('hides a fully taken-down movie, refunds what is still bought and keeps the records', async () => {
    const { service, tx, entitlements, auditLog } = setup();
    await service.remove('p1', ADMIN);
    expect(entitlements.refundEpisodeRemoval.mock.calls.map((call: unknown[]) => call[1])).toEqual(['e1', 'e2']);
    expect(tx.contract.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'SUPERSEDED' } }));
    expect(tx.movieProject.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { status: ProjectStatus.DELETED },
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: CONTENT_EVENT.PROJECT_DELETED, actorId: 'admin' }),
      tx,
    );
  });

  it('refuses a movie still in production or released: it is cancelled or taken down first', async () => {
    for (const status of [ProjectStatus.IN_PRODUCTION, ProjectStatus.COMPLETED, ProjectStatus.UNDER_REVISION]) {
      const { service, tx } = setup(status);
      await expect(service.remove('p1', ADMIN)).rejects.toMatchObject({ status: 409 });
      expect(tx.movieProject.update).not.toHaveBeenCalled();
    }
  });

  it('refuses a stopped movie that still has an episode on the platform', async () => {
    const { service, tx } = setup(ProjectStatus.STOPPED);
    tx.episode.count.mockResolvedValue(1);
    await expect(service.remove('p1', ADMIN)).rejects.toMatchObject({
      response: { details: { reason: 'PROJECT_HAS_LIVE_EPISODE' } },
    });
    expect(tx.movieProject.update).not.toHaveBeenCalled();
  });
});
