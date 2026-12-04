import { ConflictException } from '@nestjs/common';
import { ProjectStatus, UserRole } from '@prisma/client';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import type { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import { EpisodeRemovalService } from './episode-removal.service';

const MANAGER = { id: 'cm', role: UserRole.CONTENT_MANAGER };

function build(project = { status: ProjectStatus.DRAFT, scriptCompletedAt: null as Date | null }) {
  const db = {
    $queryRaw: jest.fn(),
    movieProject: { findUniqueOrThrow: jest.fn().mockResolvedValue(project) },
    mediaAsset: { count: jest.fn().mockResolvedValue(0) },
    publication: { count: jest.fn().mockResolvedValue(0) },
    movieIdeaFile: { findMany: jest.fn().mockResolvedValue([{ storageKey: 'movies/p1/ideas/a.docx' }]) },
    episode: {
      delete: jest.fn(),
      findMany: jest.fn().mockResolvedValue([
        { id: 'e6', episodeNumber: 6 },
        { id: 'e7', episodeNumber: 7 },
      ]),
      update: jest.fn(),
    },
  };
  const prisma = { ...db, $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(db)) };
  const access = {
    episode: jest.fn().mockResolvedValue({
      id: 'e5',
      episodeNumber: 5,
      title: 'Tập thừa',
      project: { id: 'p1', status: project.status },
    }),
  };
  const audit = { record: jest.fn() };
  const storage = { remove: jest.fn().mockResolvedValue(undefined) };
  const service = new EpisodeRemovalService(
    prisma as unknown as PrismaService,
    access as unknown as ProjectAccessService,
    audit as unknown as AuditLogService,
    storage as unknown as ObjectStorage,
  );
  return { service, db, audit, storage };
}

describe('EpisodeRemovalService (04/12/2026)', () => {
  it('deletes the episode, moves the later ones up one number and removes its script files', async () => {
    const { service, db, audit, storage } = build();
    await service.remove('e5', MANAGER);

    expect(db.episode.delete).toHaveBeenCalledWith({ where: { id: 'e5' } });
    expect(db.episode.update.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      { where: { id: 'e6' }, data: { episodeNumber: 5 } },
      { where: { id: 'e7' }, data: { episodeNumber: 6 } },
    ]);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: CONTENT_EVENT.EPISODE_DELETED }), db);
    expect(storage.remove).toHaveBeenCalledWith('movies/p1/ideas/a.docx', 'private');
  });

  it('refuses an episode that already has a film', async () => {
    const { service, db } = build();
    db.mediaAsset.count.mockResolvedValue(1);
    await expect(service.remove('e5', MANAGER as never)).rejects.toBeInstanceOf(ConflictException);
    expect(db.episode.delete).not.toHaveBeenCalled();
  });

  it('refuses once the script is completed and the contract sent', async () => {
    const { service, db } = build({ status: ProjectStatus.DRAFT, scriptCompletedAt: new Date() });
    await expect(service.remove('e5', MANAGER as never)).rejects.toThrow();
    expect(db.episode.delete).not.toHaveBeenCalled();
  });
});
