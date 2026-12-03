import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { PublicationService } from 'src/modules/production/publishing/publication.service';
import { type Actor, bootApp, signIn } from './support/api';
import { compliantEpisode, readyEpisode, release, unpublish } from './support/media';
import { episodesOf, projectInProduction, type ProjectDetail } from './support/projects';

interface Publication {
  id: string;
  scheduledAt: string | null;
  publishedAt: string | null;
  unpublishedAt: string | null;
  unpublishReason: string | null;
  unpublishMode: string | null;
}
interface PriceResult {
  coinPrice: number;
  inRange: boolean;
  alert: { id: string; status: string } | null;
}
type Bell = { data: { type: string; payload: Record<string, string> }[] };

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

describe('Pricing and publishing (e2e)', () => {
  let app: INestApplication<App>;
  let reviewer: Actor;
  let creator: Actor;
  let admin: Actor;
  let project: ProjectDetail;

  beforeAll(async () => {
    app = await bootApp();
    [reviewer, creator, admin] = await Promise.all([
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
      signIn(app, 'admin@aicinema.com'),
    ]);
    project = await projectInProduction(reviewer, 2);
  });

  afterAll(() => app.close());

  const episodeId = (i: number) => episodesOf(project)[i].id;
  const statusOf = async (i: number) => {
    const detail = await reviewer.get<ProjectDetail>(`/projects/${project.id}`);
    return episodesOf(detail).find((e) => e.id === episodeId(i))?.status;
  };
  const bellOf = async (actor: Actor, type: string) =>
    (await actor.get<Bell>('/notifications?limit=100')).data.filter((n) => n.type === type);

  it('lets only the Content Manager price an episode, inside the Admin range (BR-29, BR-47)', async () => {
    const path = `/episodes/${episodeId(0)}/coin-price`;
    await creator.patch(path, { coinPrice: 10 }, 404);
    await admin.patch(path, { coinPrice: 10 }, 403);
    await reviewer.patch(path, { coinPrice: -1 }, 400);
    const refused = await reviewer.patch<{ error: { details: { reason: string } } }>(path, { coinPrice: 120 }, 400);
    expect(refused.error.details.reason).toBe('PRICE_OUT_OF_RANGE');
    expect(await reviewer.patch<PriceResult>(path, { coinPrice: 10 })).toMatchObject({ coinPrice: 10, inRange: true });
  });

  it('lets only the Content Manager make an episode free for members, which clears its price', async () => {
    const path = `/episodes/${episodeId(0)}/access-flags`;
    await admin.patch(path, { isFreeForMember: true }, 403);
    await reviewer.patch(path, {}, 400);
    expect(await reviewer.patch(path, { isFreeForMember: true })).toMatchObject({
      isFreeForMember: true,
      coinPrice: 0,
    });
    expect(await reviewer.patch(path, { isFreeForMember: false })).toMatchObject({
      isFreeForMember: false,
      coinPrice: null,
    });
    // Paid again: the next test prices it before releasing.
    await reviewer.patch(`/episodes/${episodeId(0)}/coin-price`, { coinPrice: 10 });
  });

  it('refuses to release an episode that misses anything of BR-19, and says what', async () => {
    type Refusal = { error: { message: string; details?: string[] } };
    const path = `/episodes/${episodeId(0)}/publications`;
    const early = await release<Refusal>(reviewer, path, {}, 409);
    expect(early.error.message).toContain('AWAITING_MEDIA');

    await compliantEpisode(reviewer, creator, episodeId(0));
    const blocked = await release<Refusal>(reviewer, path, {}, 409);
    expect(blocked.error.details).toEqual(['the movie synopsis']);

    await reviewer.patch(`/projects/${project.id}`, {
      synopsis: 'Một thám tử AI điều tra chuỗi vụ mất tích ở Đà Lạt.',
    });
    await release(reviewer, `/episodes/${episodeId(0)}/publications`, { scheduledAt: '2020-01-01T00:00:00Z' }, 400);
  });

  it('releases nothing while another episode of the project is unfinished (03/12/2026)', async () => {
    type Refusal = { error: { details: { reason: string; episodeNumbers: number[] } } };
    const refused = await release<Refusal>(reviewer, `/episodes/${episodeId(0)}/publications`, {}, 409);
    expect(refused.error.details.reason).toBe('PROJECT_NOT_COMPLETE');
    await readyEpisode(reviewer, creator, episodeId(1), 5);
  });

  it('schedules, reschedules and publishes when the time comes (step 14)', async () => {
    const path = `/episodes/${episodeId(0)}/publications`;
    await release(reviewer, path, { scheduledAt: inHours(1) });
    const [scheduled] = await release<Publication[]>(reviewer, path, { scheduledAt: inHours(2) });
    expect(await statusOf(0)).toBe('SCHEDULED');
    expect(await reviewer.get<Publication[]>(path)).toHaveLength(1);

    const sweep = app.get(PublicationService);
    expect(await sweep.publishDue()).toBe(0);
    expect(await sweep.publishDue(new Date(Date.now() + 3 * 3_600_000))).toBe(1);

    const [published] = await reviewer.get<Publication[]>(path);
    expect(published.id).toBe(scheduled.id);
    expect(published.publishedAt).not.toBeNull();
    expect(await statusOf(0)).toBe('PUBLISHED');
    expect((await bellOf(admin, 'EPISODE_PUBLISHED')).some((n) => n.payload.publicationId === scheduled.id)).toBe(true);
  });

  it('is blocked by the database too: no code path can publish around the gate (BR-19)', async () => {
    // Episode 1 is ready (the project releases only when every episode is finished), so the write also drops its
    // Coin price: the trigger must still refuse it and leave the row as it was.
    const prisma = app.get(PrismaService);
    const before = await statusOf(1);
    await expect(
      prisma.episode.update({ where: { id: episodeId(1) }, data: { status: 'PUBLISHED', coinPrice: null } }),
    ).rejects.toThrow(/BR-19/);
    expect(await statusOf(1)).toBe(before);
    expect(before).not.toBe('PUBLISHED');
  });

  it('takes an episode down with a reason and releases it again', async () => {
    const [live] = await reviewer.get<Publication[]>(`/episodes/${episodeId(0)}/publications`);
    await unpublish(reviewer, `/publications/${live.id}/unpublish`, { reason: 'MANUAL' }, 400);
    // A published episode must say whether it is taken down to be fixed or for good.
    await unpublish(reviewer, `/publications/${live.id}/unpublish`, { reason: 'MANUAL', note: 'Gỡ tập này.' }, 400);
    await creator.post(`/publications/${live.id}/unpublish`, { reason: 'MANUAL', note: 'Gỡ thử.' }, 404);

    const after = await unpublish<Publication[]>(
      reviewer,
      `/publications/${live.id}/unpublish`,
      { mode: 'REMOVAL', reason: 'COMPLIANCE_ISSUE', note: 'Khán giả báo cảnh gây nhầm lẫn với người thật.' },
      200,
    );
    expect(after[0]).toMatchObject({ unpublishReason: 'COMPLIANCE_ISSUE', unpublishMode: 'REMOVAL' });
    expect(await statusOf(0)).toBe('UNPUBLISHED');
    await unpublish(
      reviewer,
      `/publications/${live.id}/unpublish`,
      { mode: 'REMOVAL', reason: 'MANUAL', note: 'Lần hai.' },
      409,
    );

    const releases = await release<Publication[]>(reviewer, `/episodes/${episodeId(0)}/publications`, {});
    expect(releases).toHaveLength(2);
    expect(releases[0].publishedAt).not.toBeNull();
    expect(await statusOf(0)).toBe('PUBLISHED');
  });

  it('cancels a scheduled release, and completes the project once every episode is out (BR-38)', async () => {
    // MF-1 §5–6: the Content Manager publishes only a Final Film it confirmed, and may withdraw the confirmation.
    const path = `/episodes/${episodeId(1)}/publications`;
    await admin.post(path, {}, 403);
    await reviewer.post(`/episodes/${episodeId(1)}/final-rejection`, { reason: 'Cần xem lại màu.' }, 200);
    const early = await reviewer.post<{ error: { details: string[] } }>(path, {}, 409);
    expect(early.error.details.length).toBeGreaterThan(0);
    await admin.post(`/episodes/${episodeId(1)}/final-confirmation`, {}, 403);
    await reviewer.post(`/episodes/${episodeId(1)}/final-confirmation`, {}, 200);
    await reviewer.post(`/episodes/${episodeId(1)}/final-rejection`, { reason: 'Cảnh cuối quá tối.' }, 200);
    await reviewer.post(path, {}, 409);
    const [pending] = await release<Publication[]>(reviewer, `/episodes/${episodeId(1)}/publications`, {
      scheduledAt: inHours(5),
    });
    await unpublish(
      reviewer,
      `/publications/${pending.id}/unpublish`,
      { reason: 'MANUAL', note: 'Dời lịch sang tuần sau.' },
      200,
    );
    expect(await statusOf(1)).toBe('COMPLIANCE_PASSED');
    expect((await reviewer.get<{ status: string }>(`/projects/${project.id}`)).status).toBe('IN_PRODUCTION');

    await release(reviewer, `/episodes/${episodeId(1)}/publications`, {});
    expect((await reviewer.get<{ status: string }>(`/projects/${project.id}`)).status).toBe('COMPLETED');

    const events = await reviewer.get<{ action: string }[]>(`/projects/${project.id}/events`);
    const actions = new Set(events.map((e) => e.action));
    for (const action of [
      'EPISODE_PRICED',
      'EPISODE_SCHEDULED',
      'EPISODE_PUBLISHED',
      'EPISODE_UNPUBLISHED',
      'PROJECT_COMPLETED',
    ]) {
      expect(actions).toContain(action);
    }
  });
});
