import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { OverdueEpisodesJob } from 'src/modules/production/studio-handoff/overdue-episodes.job';
import { type Actor, bootApp, type Row, signIn } from './support/api';
import { adminCounter, adminSign, proposeCost, studioCounter } from './support/contracts';
import { DISCLOSURE, MP4 } from './support/media';
import {
  assignedProject,
  episodesOf,
  HANDOFF_FEE_VND,
  inDays,
  newStudio,
  PROJECT_BUDGET_VND,
  type ProjectDetail,
  studioAccount,
} from './support/projects';

interface Handoff {
  id: string;
  seasonId: string | null;
  milestoneStatus: string;
  changeReason: string | null;
  offeredFeeVnd: number;
  forfeitedVnd: number;
  studio: { id: string; name: string; email: string };
  filmSentNote: string | null;
  filmLinks: { episodeId: string; version: string; fileName: string; url: string }[];
  milestoneEvents: { fromStatus: string | null; toStatus: string; mediaAsset: { id: string } | null }[];
}

interface Contract extends Row {
  round: number;
  status: string;
  costVnd: number | null;
  handoff: { id: string } | null;
}

/**
 * MF-1 (2026-12-01): episode scripts completed → system template contract → the studio (logged in) quotes and signs → the Admin
 * countersigns or counter-proposes until both signed → the signed contract hands the project off → the studio
 * delivers its film to the Reviewer through its portal.
 */
describe('Studio contract and hand-off (e2e)', () => {
  let app: INestApplication<App>;
  let reviewer: Actor;
  let creator: Actor;
  let manager: Actor;
  let studio: Actor;
  let project: ProjectDetail;
  let handoffId: string;

  beforeAll(async () => {
    app = await bootApp();
    [reviewer, creator] = await Promise.all([
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
    ]);
    manager = reviewer;
    project = await assignedProject(reviewer, 2);
    studio = await studioAccount(manager, project.studio!.id);
  });

  afterAll(() => app.close());

  const handoffs = () => reviewer.get<Handoff[]>(`/projects/${project.id}/handoffs`);
  const contracts = () => manager.get<Contract[]>(`/projects/${project.id}/contracts`);
  const script = (path = '') => `/projects/${project.id}/script${path}`;

  it('lets the Content Manager complete the episode scripts, which sends the studio its contract', async () => {
    const [first, second] = episodesOf(project);
    // Every episode needs a script (text or file) first.
    await reviewer.patch(`/episodes/${first.id}`, { script: 'CẢNH 1 — Tập 1' });
    const missing = await reviewer.post<{ error: { details: { episodeNumbers: number[] } } }>(
      script('/complete'),
      {},
      409,
    );
    expect(missing.error.details.episodeNumbers).toEqual([second.episodeNumber]);
    await reviewer.patch(`/episodes/${second.id}`, { script: 'CẢNH 1 — Tập 2' });
    // Every episode needs a deadline before the studio is contracted.
    const prisma = app.get(PrismaService);
    await prisma.episode.update({ where: { id: second.id }, data: { deliveryDeadline: null } });
    await reviewer.post(script('/complete'), {}, 409);
    await reviewer.patch(`/episodes/${second.id}`, { deliveryDeadline: inDays(14) });
    await reviewer.post(script('/complete'), {});
    await reviewer.post(script('/complete'), {}, 409);

    const [template] = await contracts();
    expect(template).toMatchObject({ round: 1, status: 'SENT', costVnd: null, handoff: null });
    expect((await reviewer.get<ProjectDetail>(`/projects/${project.id}`)).status).toBe('DRAFT');
  });

  it('shows the studio only its own projects, with each episode script', async () => {
    const stranger = await studioAccount(manager, (await newStudio(manager, 'Hãng phim lạ')).id);
    expect(await stranger.get<Row[]>('/studio-portal/contracts')).toEqual([]);
    await stranger.get(`/studio-portal/projects/${project.id}`, 404);
    await creator.get('/studio-portal/contracts', 403);

    const detail = await studio.get<{ episodes: { script: string | null }[] }>(`/studio-portal/projects/${project.id}`);
    expect(detail.episodes.map((e) => e.script)).toEqual(['CẢNH 1 — Tập 1', 'CẢNH 1 — Tập 2']);
    // No film before both signatures.
    await studio.upload(
      `/studio-portal/episodes/${episodesOf(project)[0].id}/media/upload`,
      { field: 'file', name: 'tap.mp4', content: MP4 },
      { aiDisclosure: JSON.stringify(DISCLOSURE), proposedLabelType: 'AI_GENERATED' },
      409,
    );
  });

  it('negotiates the cost round by round until both sides signed, then hands the project off', async () => {
    const [template] = await contracts();
    await adminSign(manager, template.id, 409);
    await proposeCost(studio, template.id, 45_000_500, 400);
    await proposeCost(studio, template.id, 45_000_000);
    // Since 2026-12-01 a counter above the budget is allowed: signing it raises the budget.
    const countered = (await adminCounter(manager, template.id, PROJECT_BUDGET_VND + 5_000_000)) as Contract;
    expect(countered).toMatchObject({ round: 2, status: 'ADMIN_COUNTERED', costVnd: PROJECT_BUDGET_VND + 5_000_000 });
    const again = (await studioCounter(studio, countered.id, HANDOFF_FEE_VND)) as Contract;
    expect(again).toMatchObject({ round: 3, status: 'STUDIO_SIGNED' });
    const signed = (await adminSign(manager, again.id)) as Contract;
    expect(signed.status).toBe('SIGNED');
    expect(signed.handoff).not.toBeNull();
    handoffId = signed.handoff!.id;

    const rounds = await contracts();
    expect(rounds.map((c) => c.status)).toEqual(['SUPERSEDED', 'SUPERSEDED', 'SIGNED']);
    const detail = await reviewer.get<ProjectDetail>(`/projects/${project.id}`);
    expect(detail.status).toBe('IN_PRODUCTION');
    const [handoff] = await handoffs();
    expect(handoff).toMatchObject({ milestoneStatus: 'IN_PROGRESS', offeredFeeVnd: HANDOFF_FEE_VND });
    const episodes = await app.get(PrismaService).episode.findMany({ where: { movieId: project.id } });
    for (const episode of episodes) {
      expect(episode.status).toBe('AWAITING_MEDIA');
      expect(episode.dueDate).toEqual(episode.deliveryDeadline);
    }
    await manager.post(`/projects/${project.id}/contracts`, {}, 409);
  });

  it('takes the studio film to the Reviewer, who asks the studio for changes directly', async () => {
    const [first] = episodesOf(project);
    const submission = await studio.upload<Row>(
      `/studio-portal/episodes/${first.id}/media/upload`,
      { field: 'file', name: 'tap.mp4', content: MP4 },
      { aiDisclosure: JSON.stringify(DISCLOSURE), proposedLabelType: 'AI_GENERATED' },
    );
    const [handoff] = await handoffs();
    expect(handoff.milestoneStatus).toBe('DELIVERED');
    expect(handoff.milestoneEvents.at(-1)?.mediaAsset?.id).toBe(submission.id);

    await reviewer.post(
      `/media-assets/${submission.id}/reviews`,
      { decision: 'CHANGES_REQUESTED', comments: 'Màu cảnh 2 quá tối.' },
      200,
    );
    const bell = await studio.get<{ data: { type: string }[] }>('/notifications');
    expect(bell.data.map((n) => n.type)).toContain('CONTENT_CHANGES_REQUESTED');
    const detail = await studio.get<{ episodes: { latestDelivery: { changeRequest: { comments: string } } }[] }>(
      `/studio-portal/projects/${project.id}`,
    );
    expect(detail.episodes[0].latestDelivery.changeRequest.comments).toBe('Màu cảnh 2 quá tối.');
    // The studio owes a new version: the milestone reopens by itself, nobody moves it by hand.
    const [reopened] = await handoffs();
    expect(reopened.milestoneStatus).toBe('IN_PROGRESS');
    await creator.patch(`/projects/${project.id}/handoffs/${handoffId}/milestone`, { status: 'DELIVERED' }, 404);
  });

  it('emails the studio under the name of the Content Manager, with no attachment', async () => {
    const prisma = app.get(PrismaService);
    const { email } = await prisma.studio.findUniqueOrThrow({ where: { id: project.studio!.id } });
    const mails = await prisma.emailMessage.findMany({ where: { toEmail: email }, orderBy: { createdAt: 'asc' } });
    const sent = mails.map((mail) => ({
      replyTo: (mail.payload as { replyTo: string }).replyTo,
      template: mail.template,
      status: mail.status,
      attachments: mail.attachmentKeys.length,
    }));
    const from = (replyTo: string) => ({ replyTo, template: 'STUDIO_UPDATE', status: 'SENT', attachments: 0 });
    // Template, the counter, the signature, then the change request: all from the Content Manager.
    expect(sent).toEqual([
      from('reviewer01@aicinema.com'),
      from('reviewer01@aicinema.com'),
      from('reviewer01@aicinema.com'),
      from('reviewer01@aicinema.com'),
    ]);
  });

  it('changes the studio only with a reason, from the catalog, and keeps the history', async () => {
    const next = await newStudio(reviewer, 'Studio B');
    const inactive = await newStudio(reviewer, 'Studio C');
    const admin = await reviewer.signInAs('admin@aicinema.com');
    await admin.patch(`/studios/${inactive.id}`, { isActive: false });
    const path = `/projects/${project.id}/studio-change`;

    const reason = 'Hãng phim đầu tiên trễ hạn hai lần.';
    const swap = { studioId: next.id, reason, offeredFeeVnd: 70_000_000 };
    // Only the Content Manager of the project changes its studio.
    await creator.post(path, swap, 404);
    await manager.post(path, { studioId: next.id, offeredFeeVnd: 70_000_000 }, 400);
    await manager.post(path, { ...swap, studioId: inactive.id }, 409);
    // BR-59: the old studio keeps what it was paid; the rest of its 40M returns to the 60M left.
    await manager.post(path, { ...swap, forfeitedVnd: 50_000_000 }, 400);
    await manager.post(path, { ...swap, forfeitedVnd: 31_000_000 }, 409);
    const history = await manager.post<Handoff[]>(path, { ...swap, forfeitedVnd: 30_000_000 });

    expect(history.map((h) => h.studio.name)).toEqual(['Studio B', 'Studio Ánh Trăng']);
    expect(history.map((h) => h.milestoneStatus)).toEqual(['BRIEF_SENT', 'SUPERSEDED']);
    expect(history.map((h) => [h.offeredFeeVnd, h.forfeitedVnd])).toEqual([
      [70_000_000, 0],
      [HANDOFF_FEE_VND, 30_000_000],
    ]);
    const cost = await reviewer.get<Row>(`/projects/${project.id}/costs`);
    expect(cost).toMatchObject({ budgetVnd: 100_000_000, committedVnd: 100_000_000, remainingVnd: 0 });
    expect(history[0].changeReason).toContain('trễ hạn');
    const detail = await reviewer.get<ProjectDetail>(`/projects/${project.id}`);
    expect(detail.studio?.id).toBe(next.id);
  });

  it('flags an overdue episode once to the Reviewer and the studio (BR-38)', async () => {
    // The first episode was delivered; the second still waits for the studio.
    const [, second] = episodesOf(project);
    await app
      .get(PrismaService)
      .episode.update({ where: { id: second.id }, data: { dueDate: new Date('2026-01-01') } });
    const job = app.get(OverdueEpisodesJob);

    expect(await job.sweep()).toBeGreaterThanOrEqual(1);
    await job.sweep();
    const bell = await reviewer.get<{ data: { type: string; payload: { episodeId: string } }[] }>(
      '/notifications?limit=100',
    );
    const overdue = bell.data.filter((n) => n.type === 'EPISODE_OVERDUE' && n.payload.episodeId === second.id);
    expect(overdue).toHaveLength(1);
  });
});
