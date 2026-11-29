import { ConflictException } from '@nestjs/common';
import { ProjectStatus, ScriptReviewStage, ScriptStatus } from '@prisma/client';
import { ScriptService } from './script.service';

const PROJECT = {
  id: 'p1',
  status: ProjectStatus.DRAFT,
  managerId: 'rev',
  creatorId: 'cre',
  studioId: 's1',
  movie: { title: 'Phim A' },
};

function setup(script: { status: ScriptStatus; currentVersion: number } | null) {
  const db = {
    projectScript: {
      findUnique: jest.fn().mockResolvedValue(script),
      upsert: jest.fn(),
      update: jest.fn(),
    },
    scriptVersion: { create: jest.fn() },
    scriptReview: { create: jest.fn() },
    movieProject: { update: jest.fn() },
    episode: { count: jest.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(0) },
    $queryRaw: jest.fn(),
  };
  const prisma = { ...db, $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(db)) };
  const access = { project: jest.fn().mockResolvedValue(PROJECT) };
  const contracts = { sendTemplate: jest.fn().mockResolvedValue({ mailId: 'm1' }) };
  const mails = { dispatch: jest.fn() };
  const studios = { assertUsable: jest.fn().mockResolvedValue({ id: 'st1', name: 'Studio A' }) };
  const notifications = { notify: jest.fn(), adminIds: jest.fn().mockResolvedValue(['admin']) };
  const auditLog = { record: jest.fn() };
  const lifecycle = { announceStudio: jest.fn() };
  const service = new ScriptService(
    prisma as never,
    access as never,
    contracts as never,
    studios as never,
    notifications as never,
    auditLog as never,
    mails as never,
    lifecycle as never,
  );
  return { service, db, contracts, notifications, mails, lifecycle, studios };
}

const MANAGER = { id: 'manager', role: 'CONTENT_MANAGER' } as const;

describe('ScriptService (MF-1 §2)', () => {
  it('stores the first submission as version 1', async () => {
    const { service, db } = setup(null);
    await service.submit('p1', { content: 'CẢNH 1' }, MANAGER);
    expect(db.scriptVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ projectId: 'p1', version: 1, content: 'CẢNH 1' }),
    });
    // Concurrent submissions queue on the project row, so they never take the same version number.
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('refuses a new version while the current one waits for its review', async () => {
    const { service } = setup({ status: ScriptStatus.SUBMITTED, currentVersion: 1 });
    await expect(service.submit('p1', { content: 'x' }, MANAGER)).rejects.toThrow(ConflictException);
    await expect(service.submit('p1', { content: 'x' }, MANAGER)).rejects.toMatchObject({
      response: { details: { reason: 'SCRIPT_STATUS_NOT_ALLOWED', status: ScriptStatus.SUBMITTED } },
    });
  });

  it('passes an approved version on to the Final Script step', async () => {
    const { service, db } = setup({ status: ScriptStatus.SUBMITTED, currentVersion: 2 });
    await service.review('p1', { approve: true }, MANAGER);
    expect(db.scriptReview.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ version: 2, stage: ScriptReviewStage.REVIEWER, approved: true }),
    });
    expect(db.projectScript.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: ScriptStatus.REVIEWER_APPROVED }) }),
    );
  });

  it('sends the studio its template contract once the Final Script is approved', async () => {
    const { service, db, contracts, mails } = setup({ status: ScriptStatus.REVIEWER_APPROVED, currentVersion: 2 });
    await service.finalReview('p1', { approve: true }, MANAGER);
    expect(db.projectScript.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: ScriptStatus.FINAL }) }),
    );
    expect(contracts.sendTemplate).toHaveBeenCalledWith(db, 'p1', 'manager', undefined);
    expect(mails.dispatch).toHaveBeenCalledWith('m1');
  });

  it('announces a studio newly picked on the Final Script (STUDIO_SELECTED)', async () => {
    const { service, db, lifecycle } = setup({ status: ScriptStatus.REVIEWER_APPROVED, currentVersion: 2 });
    await service.finalReview('p1', { approve: true, studioId: 'st1' }, MANAGER);
    expect(db.movieProject.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { studioId: 'st1' } });
    expect(lifecycle.announceStudio).toHaveBeenCalledWith('p1', { id: 'st1', name: 'Studio A' }, db);
  });

  it('does not announce the studio again when the Final Script keeps the one already chosen', async () => {
    const { service, db, lifecycle, studios } = setup({ status: ScriptStatus.REVIEWER_APPROVED, currentVersion: 2 });
    studios.assertUsable.mockResolvedValueOnce({ id: 's1', name: 'Studio cũ' });
    await service.finalReview('p1', { approve: true }, MANAGER);
    expect(db.movieProject.update).not.toHaveBeenCalled();
    expect(lifecycle.announceStudio).not.toHaveBeenCalled();
  });

  it('sends the Final Script back without a contract', async () => {
    const { service, db, contracts } = setup({ status: ScriptStatus.REVIEWER_APPROVED, currentVersion: 2 });
    await service.finalReview('p1', { approve: false, comment: 'Đổi kết' }, MANAGER);
    expect(db.projectScript.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: ScriptStatus.REVISION_REQUESTED }) }),
    );
    expect(contracts.sendTemplate).not.toHaveBeenCalled();
  });

  it('refuses the Final Script while the version has not been checked', async () => {
    const { service } = setup({ status: ScriptStatus.SUBMITTED, currentVersion: 1 });
    await expect(service.finalReview('p1', { approve: true }, MANAGER)).rejects.toThrow(/REVIEWER_APPROVED/);
  });
});
