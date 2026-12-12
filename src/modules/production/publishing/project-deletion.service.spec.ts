import { ProjectStatus } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { ProjectDeletionService } from './project-deletion.service';

const ADMIN = { id: 'admin', role: 'ADMIN' } as AuthenticatedUser;

/** Tables whose foreign key refuses the delete of a movie: they are emptied first, in this order. */
const RESTRICTING = [
  'streamingSession',
  'publication',
  'contentReview',
  'aiContentLabel',
  'complianceCheck',
  'contract',
  'studioHandoff',
  'mediaAsset',
  'productionCostEntry',
];

function setup(status: ProjectStatus = ProjectStatus.REMOVED) {
  const order: string[] = [];
  const tx = {
    $queryRaw: jest.fn(),
    episode: { count: jest.fn().mockResolvedValue(0) },
    episodeAccess: { findMany: jest.fn().mockResolvedValue([{ episodeId: 'e1' }, { episodeId: 'e2' }]) },
    ...Object.fromEntries(RESTRICTING.map((table) => [table, { deleteMany: jest.fn(() => order.push(table)) }])),
    movie: { delete: jest.fn(() => order.push('movie')) },
  };
  const prisma = { $transaction: jest.fn((work: (db: unknown) => Promise<unknown>) => work(tx)) };
  const access = { project: jest.fn().mockResolvedValue({ id: 'p1', status, movie: { title: 'Nexus' } }) };
  const entitlements = { refundEpisodeRemoval: jest.fn(() => order.push('refund')) };
  const auditLog = { record: jest.fn() };
  const service = new ProjectDeletionService(
    prisma as never,
    access as never,
    entitlements as never,
    auditLog as never,
  );
  return { service, tx, order, entitlements, auditLog };
}

describe('ProjectDeletionService', () => {
  it('refunds what is still bought, then deletes the movie with all its rows and keeps the audit entry', async () => {
    const { service, tx, order, entitlements, auditLog } = setup();
    await service.remove('p1', ADMIN);
    expect((entitlements.refundEpisodeRemoval.mock.calls as unknown[][]).map((call) => call[1])).toEqual(['e1', 'e2']);
    expect(order).toEqual(['refund', 'refund', ...RESTRICTING, 'movie']);
    expect(tx.movie.delete).toHaveBeenCalledWith({ where: { id: 'p1' } });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: CONTENT_EVENT.PROJECT_DELETED,
        entityId: 'p1',
        projectId: null,
        actorId: 'admin',
      }),
      tx,
    );
  });

  it('refuses a movie still in production or released: it is cancelled or taken down first', async () => {
    for (const status of [ProjectStatus.IN_PRODUCTION, ProjectStatus.COMPLETED, ProjectStatus.UNDER_REVISION]) {
      const { service, tx } = setup(status);
      await expect(service.remove('p1', ADMIN)).rejects.toMatchObject({ status: 409 });
      expect(tx.movie.delete).not.toHaveBeenCalled();
    }
  });

  it('refuses a stopped movie that still has an episode on the platform', async () => {
    const { service, tx } = setup(ProjectStatus.STOPPED);
    tx.episode.count.mockResolvedValue(1);
    await expect(service.remove('p1', ADMIN)).rejects.toMatchObject({
      response: { details: { reason: 'PROJECT_HAS_LIVE_EPISODE' } },
    });
    expect(tx.movie.delete).not.toHaveBeenCalled();
  });
});
