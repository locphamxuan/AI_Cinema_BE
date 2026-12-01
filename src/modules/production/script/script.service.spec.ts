import { ConflictException } from '@nestjs/common';
import { ProjectStatus } from '@prisma/client';
import { SCRIPT_REASON, ScriptService } from './script.service';

const PROJECT = {
  id: 'p1',
  status: ProjectStatus.DRAFT as ProjectStatus,
  managerId: 'cm',
  studioId: 's1',
  movie: { title: 'Phim A' },
};
const DEADLINE = new Date('2026-12-20');
const episode = (episodeNumber: number, script: string | null, files = 0) => ({
  episodeNumber,
  deliveryDeadline: DEADLINE,
  script,
  scriptFiles: Array.from({ length: files }, (_, i) => ({ id: `f${i}` })),
});

function setup(episodes = [episode(1, 'Cảnh 1…'), episode(2, null, 1)], project = PROJECT, updated = 1) {
  const db = {
    $queryRaw: jest.fn(),
    episode: { findMany: jest.fn().mockResolvedValue(episodes) },
    movieProject: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        scriptCompletedAt: updated ? null : new Date(),
        status: 'DRAFT',
        studioId: project.studioId,
        managerId: 'cm',
        movie: { title: 'Phim' },
      }),
      updateMany: jest.fn().mockResolvedValue({ count: updated }),
    },
  };
  const prisma = { ...db, $transaction: jest.fn((work: (tx: unknown) => Promise<unknown>) => work(db)) };
  const access = { project: jest.fn().mockResolvedValue(project) };
  const contracts = { sendTemplate: jest.fn().mockResolvedValue({ mailId: 'm1' }) };
  const studios = { assertUsable: jest.fn().mockResolvedValue({ id: 's1', name: 'Hãng A' }) };
  const notifications = { notify: jest.fn() };
  const auditLog = { record: jest.fn() };
  const mails = { dispatch: jest.fn() };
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
  return { service, db, contracts, mails, lifecycle, notifications };
}

const CM = { id: 'cm', role: 'CONTENT_MANAGER' } as never;

describe('ScriptService.complete (scripts per episode, 2026-12-01)', () => {
  it('sends the studio its contract once every episode has a script text or file', async () => {
    const { service, contracts, mails, lifecycle, notifications, db } = setup();
    const result = await service.complete('p1', { terms: 'Điều khoản' }, CM);
    expect(contracts.sendTemplate).toHaveBeenCalledWith(expect.anything(), 'p1', 'cm', 'Điều khoản');
    expect(mails.dispatch).toHaveBeenCalledWith('m1');
    expect(lifecycle.announceStudio).not.toHaveBeenCalled();
    expect(notifications.notify).toHaveBeenCalledWith(
      ['cm'],
      expect.objectContaining({ link: '/projects/p1' }),
      expect.anything(),
    );
    expect(result).toMatchObject({ projectId: 'p1', studioId: 's1' });
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.episode.findMany.mock.invocationCallOrder[0]);
  });

  it('names the episodes that still have no script', async () => {
    const { service, contracts } = setup([episode(1, 'x'), episode(2, '  '), episode(3, null)]);
    await expect(service.complete('p1', {}, CM)).rejects.toMatchObject({
      response: { details: { reason: SCRIPT_REASON.EPISODES_WITHOUT_SCRIPT, episodeNumbers: [2, 3] } },
    });
    expect(contracts.sendTemplate).not.toHaveBeenCalled();
  });

  it('rechecks project status after obtaining the project lock', async () => {
    const { service, contracts, db } = setup();
    db.movieProject.findUniqueOrThrow.mockResolvedValue({
      scriptCompletedAt: null,
      status: 'CANCELLED',
      studioId: 's1',
      managerId: 'cm',
      movie: { title: 'Phim' },
    });
    await expect(service.complete('p1', {}, CM)).rejects.toMatchObject({
      response: { details: { reason: SCRIPT_REASON.PROJECT_STATUS } },
    });
    expect(db.episode.findMany).not.toHaveBeenCalled();
    expect(contracts.sendTemplate).not.toHaveBeenCalled();
  });

  it('refuses a project past DRAFT and a second press', async () => {
    await expect(
      setup(undefined, { ...PROJECT, status: ProjectStatus.IN_PRODUCTION }).service.complete('p1', {}, CM),
    ).rejects.toBeInstanceOf(ConflictException);
    const again = setup(undefined, PROJECT, 0);
    await expect(again.service.complete('p1', {}, CM)).rejects.toMatchObject({
      response: { details: { reason: SCRIPT_REASON.ALREADY_COMPLETED } },
    });
    expect(again.contracts.sendTemplate).not.toHaveBeenCalled();
  });

  it('announces a studio picked on completion', async () => {
    const { service, lifecycle } = setup(undefined, { ...PROJECT, studioId: null as never });
    await service.complete('p1', { studioId: 's1' }, CM);
    expect(lifecycle.announceStudio).toHaveBeenCalledWith('p1', { id: 's1', name: 'Hãng A' }, expect.anything());
  });

  it('needs a studio and a deadline on every episode', async () => {
    await expect(
      setup(undefined, { ...PROJECT, studioId: null as never }).service.complete('p1', {}, CM),
    ).rejects.toBeInstanceOf(ConflictException);
    const undated = setup([{ ...episode(1, 'x'), deliveryDeadline: null as never }]);
    await expect(undated.service.complete('p1', {}, CM)).rejects.toBeInstanceOf(ConflictException);
  });
});
