import { BadRequestException, ConflictException } from '@nestjs/common';
import { EpisodeStatus, ProjectStatus, UnpublishReason, UserRole } from '@prisma/client';
import type { PrismaService, PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';
import type { ProjectAccessService } from 'src/modules/production/project-access/project-access.service';
import { ProjectLifecycleService } from './project-lifecycle.service';

const ADMIN = { id: 'admin', role: UserRole.ADMIN };
const PROJECT = {
  id: 'p1',
  status: ProjectStatus.DRAFT,
  managerId: 'manager',
  movie: { title: 'Phim' },
};

describe('ProjectLifecycleService', () => {
  const db = {
    user: { findUnique: jest.fn() },
    movieProject: { findUniqueOrThrow: jest.fn(), updateMany: jest.fn() },
    publication: { count: jest.fn(), updateMany: jest.fn() },
    episode: { count: jest.fn(), updateMany: jest.fn() },
    contract: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findFirst: jest.fn() },
    studioHandoff: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
  };
  const prisma = { ...db, $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(db)) };
  const access = { project: jest.fn(), oversees: jest.fn() };
  const notifications = { notify: jest.fn(), projectStudioAccountIds: jest.fn().mockResolvedValue(['st1']) };
  const auditLog = { record: jest.fn() };
  const service = new ProjectLifecycleService(
    prisma as unknown as PrismaService,
    access as unknown as ProjectAccessService,
    notifications as unknown as NotificationService,
    auditLog as unknown as AuditLogService,
  );
  const tx = db as unknown as PrismaTx;

  beforeEach(() => {
    jest.clearAllMocks();
    access.project.mockResolvedValue(PROJECT);
    access.oversees.mockResolvedValue(true);
    db.user.findUnique.mockResolvedValue({ role: UserRole.CONTENT_MANAGER, isActive: true });
    db.movieProject.updateMany.mockResolvedValue({ count: 1 });
    db.publication.count.mockResolvedValue(0);
    db.publication.updateMany.mockResolvedValue({ count: 0 });
    db.contract.findFirst.mockResolvedValue(null);
  });

  it('accepts only an active account of the expected role', async () => {
    await expect(service.assertActive('u1', UserRole.CONTENT_MANAGER)).resolves.toBeUndefined();
    await expect(service.assertActive('u1', UserRole.ADMIN)).rejects.toBeInstanceOf(BadRequestException);
    db.user.findUnique.mockResolvedValue({ role: UserRole.CONTENT_MANAGER, isActive: false });
    await expect(service.assertActive('u1', UserRole.CONTENT_MANAGER)).rejects.toBeInstanceOf(BadRequestException);
    db.user.findUnique.mockResolvedValue(null);
    await expect(service.assertActive('ghost', UserRole.CONTENT_MANAGER)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('tells the Content Manager which studio the project works with', async () => {
    db.movieProject.findUniqueOrThrow.mockResolvedValue(PROJECT);
    await service.announceStudio('p1', { id: 's2', name: 'Studio B' }, db as never);
    expect(notifications.notify).toHaveBeenCalledWith(
      ['manager'],
      expect.objectContaining({
        type: NOTIFICATION_TYPE.STUDIO_SELECTED,
        payload: { projectId: 'p1', studioId: 's2' },
      }),
      db,
    );
  });

  it('hands a project to another Content Manager, telling both and recording the reason', async () => {
    await service.reassignManager('p1', 'next', '  Người cũ nghỉ  ', ADMIN);

    expect(db.movieProject.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', managerId: 'manager' },
      data: { managerId: 'next' },
    });
    expect(notifications.notify).toHaveBeenCalledWith(['next'], expect.objectContaining({ body: 'Người cũ nghỉ' }), db);
    expect(notifications.notify).toHaveBeenCalledWith(['manager'], expect.anything(), db);
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: CONTENT_EVENT.PROJECT_ASSIGNED,
        payload: { managerId: 'next', previousManagerId: 'manager', reason: 'Người cũ nghỉ' },
      }),
      db,
    );
  });

  it('refuses to reassign to the same person or when the project changed meanwhile', async () => {
    await expect(service.reassignManager('p1', 'manager', 'x', ADMIN)).rejects.toBeInstanceOf(BadRequestException);
    db.movieProject.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.reassignManager('p1', 'next', 'x', ADMIN)).rejects.toBeInstanceOf(ConflictException);
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('lets the owner cancel an own project, and asks for ownership from anyone without oversight', async () => {
    access.oversees.mockResolvedValue(false);
    await service.cancel('p1', 'Đổi kế hoạch', ADMIN);
    expect(access.project).toHaveBeenCalledWith('p1', ADMIN, 'manager');
  });

  it('cancels an unpublished project and withdraws its scheduled releases (BR-39)', async () => {
    db.publication.updateMany.mockResolvedValue({ count: 2 });
    await service.cancel('p1', '  Hết ngân sách ', ADMIN);
    expect(db.movieProject.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', status: { in: expect.any(Array) as unknown } },
      data: expect.objectContaining({ status: ProjectStatus.CANCELLED, cancelReason: 'Hết ngân sách' }),
    });
    expect(db.publication.updateMany).toHaveBeenCalledWith({
      where: { episode: { movieId: 'p1' }, publishedAt: null, unpublishedAt: null },
      data: expect.objectContaining({
        unpublishReason: UnpublishReason.MANUAL,
        unpublishNote: 'Project cancelled: Hết ngân sách',
        unpublishedById: 'admin',
      }),
    });
    expect(db.episode.updateMany).toHaveBeenCalledWith({
      where: { movieId: 'p1', status: EpisodeStatus.SCHEDULED },
      data: { status: EpisodeStatus.COMPLIANCE_PASSED },
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: CONTENT_EVENT.PROJECT_CANCELLED,
        payload: expect.objectContaining({ withdrawnReleases: 2, closedContracts: 1, closedHandoffs: 0 }) as unknown,
      }),
      db,
    );
  });

  it('closes the open contract rounds and tells the manager and the studio', async () => {
    access.project.mockResolvedValue({ ...PROJECT, status: ProjectStatus.DRAFT, studioId: 's1' });
    db.publication.count.mockResolvedValue(0);
    db.movieProject.updateMany.mockResolvedValue({ count: 1 });
    db.publication.updateMany.mockResolvedValue({ count: 0 });
    await service.cancel('p1', 'Đổi kế hoạch', ADMIN);
    expect(db.contract.updateMany).toHaveBeenCalledWith({
      where: { projectId: 'p1', status: { in: ['SENT', 'STUDIO_SIGNED', 'ADMIN_COUNTERED'] } },
      data: { status: 'SUPERSEDED' },
    });
    expect(db.studioHandoff.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { projectId: 'p1', milestoneStatus: 'BRIEF_SENT' } }),
    );
    expect(notifications.projectStudioAccountIds).toHaveBeenCalledWith('p1', 's1', db);
    expect(notifications.notify).toHaveBeenCalledWith(
      ['manager', 'st1'],
      expect.objectContaining({ type: NOTIFICATION_TYPE.PROJECT_CANCELLED, payload: { projectId: 'p1' } }),
      db,
    );
  });

  it('refuses to cancel once an episode was published', async () => {
    db.publication.count.mockResolvedValue(1);
    await expect(service.cancel('p1', 'x', ADMIN)).rejects.toBeInstanceOf(ConflictException);
    expect(db.movieProject.updateMany).not.toHaveBeenCalled();
  });

  it('completes a delivering project once every episode is out, and records it once', async () => {
    db.episode.count.mockResolvedValue(0);
    await expect(service.completeIfAllPublished('p1', tx)).resolves.toBe(true);
    expect(db.episode.count).toHaveBeenCalledWith({
      where: { movieId: 'p1', status: { notIn: [EpisodeStatus.PUBLISHED, EpisodeStatus.UNPUBLISHED] } },
    });
    expect(auditLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: CONTENT_EVENT.PROJECT_COMPLETED, actorId: null }),
      db,
    );

    jest.clearAllMocks();
    db.episode.count.mockResolvedValue(0);
    db.movieProject.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.completeIfAllPublished('p1', tx)).resolves.toBe(false);
    expect(auditLog.record).not.toHaveBeenCalled();
  });

  it('keeps the project open while an episode is still pending', async () => {
    db.episode.count.mockResolvedValue(1);
    await expect(service.completeIfAllPublished('p1', tx)).resolves.toBe(false);
    expect(db.movieProject.updateMany).not.toHaveBeenCalled();
  });

  describe('stop', () => {
    it('cancels the project when no contract was signed', async () => {
      await service.stop('p1', 'Đổi kế hoạch', ADMIN);
      expect(db.movieProject.updateMany).toHaveBeenCalledWith({
        where: { id: 'p1', status: { in: expect.any(Array) as unknown } },
        data: expect.objectContaining({ status: ProjectStatus.CANCELLED }),
      });
    });

    it('marks the project STOPPED with the reason once a contract is signed', async () => {
      db.contract.findFirst.mockResolvedValue({ id: 'c1' });
      await service.stop('p1', '  Hãng phim rút lui ', ADMIN);
      expect(db.movieProject.updateMany).toHaveBeenCalledWith({
        where: { id: 'p1', status: { in: expect.any(Array) as unknown } },
        data: expect.objectContaining({ status: ProjectStatus.STOPPED, stopReason: 'Hãng phim rút lui' }),
      });
      expect(notifications.notify).toHaveBeenCalledWith(
        ['manager', 'st1'],
        expect.objectContaining({
          type: NOTIFICATION_TYPE.PROJECT_STOPPED,
          title: expect.stringContaining('đã bị dừng') as unknown,
          body: 'Hãng phim rút lui',
          payload: { projectId: 'p1' },
        }),
        tx,
      );
      expect(auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: CONTENT_EVENT.PROJECT_STOPPED }),
        tx,
      );
    });

    it('withdraws the scheduled releases and closes the open contract rounds of a stopped project', async () => {
      db.contract.findFirst.mockResolvedValue({ id: 'c1' });
      db.publication.updateMany.mockResolvedValue({ count: 2 });
      await service.stop('p1', 'Hết ngân sách', ADMIN);
      expect(db.publication.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ unpublishNote: 'Project stopped: Hết ngân sách' }) as unknown,
        }),
      );
      expect(db.episode.updateMany).toHaveBeenCalledWith({
        where: { movieId: 'p1', status: EpisodeStatus.SCHEDULED },
        data: { status: EpisodeStatus.COMPLIANCE_PASSED },
      });
      expect(db.contract.updateMany).toHaveBeenCalledWith({
        where: { projectId: 'p1', status: { in: ['SENT', 'STUDIO_SIGNED', 'ADMIN_COUNTERED'] } },
        data: { status: 'SUPERSEDED' },
      });
      expect(db.studioHandoff.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ statusNote: 'Dự án đã bị dừng' }) as unknown }),
      );
      expect(auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ withdrawnReleases: 2, closedContracts: 1 }) as unknown,
        }),
        tx,
      );
    });

    it('lets the Content Manager stop only an own project, the Admin any project', async () => {
      access.oversees.mockResolvedValue(false);
      db.contract.findFirst.mockResolvedValue({ id: 'c1' });
      await service.stop('p1', 'x', { id: 'manager', role: UserRole.CONTENT_MANAGER });
      expect(access.project).toHaveBeenCalledWith('p1', expect.anything(), 'manager');
      access.oversees.mockResolvedValue(true);
      await service.stop('p1', 'x', ADMIN);
      expect(access.project).toHaveBeenLastCalledWith('p1', ADMIN, 'read');
    });

    it('refuses to stop a cancelled project', async () => {
      access.project.mockResolvedValue({ ...PROJECT, status: ProjectStatus.CANCELLED });
      await expect(service.stop('p1', 'x', ADMIN)).rejects.toBeInstanceOf(ConflictException);
      expect(db.movieProject.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a completed project, which is taken off the platform instead', async () => {
      access.project.mockResolvedValue({ ...PROJECT, status: ProjectStatus.COMPLETED });
      await expect(service.stop('p1', 'x', ADMIN)).rejects.toBeInstanceOf(ConflictException);
      expect(db.movieProject.updateMany).not.toHaveBeenCalled();
    });

    it('refuses to stop a project that is already stopped', async () => {
      db.contract.findFirst.mockResolvedValue({ id: 'c1' });
      access.project.mockResolvedValue({ ...PROJECT, status: ProjectStatus.STOPPED });
      await expect(service.stop('p1', 'x', ADMIN)).rejects.toBeInstanceOf(ConflictException);
      expect(db.movieProject.updateMany).not.toHaveBeenCalled();
    });
  });
});
