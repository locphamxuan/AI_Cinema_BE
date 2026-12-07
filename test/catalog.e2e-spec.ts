import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { type Actor, bootApp, signIn } from './support/api';
import { readyEpisode, release, unpublish } from './support/media';
import { episodesOf, projectInProduction, type ProjectDetail } from './support/projects';

interface Card {
  id: string;
  title: string;
  ageRating: string;
  aiGenerated: boolean;
  genres: { id: string; name: string }[];
}
interface EpisodeView {
  id: string;
  episodeNumber: number;
  availability: string;
  notice: string | null;
  isFreeForMember: boolean;
  coinPrice: number;
  durationSeconds: number | null;
  aiLabel: { labelType: string; labelText: string } | null;
}

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

describe('Catalog (e2e)', () => {
  let app: INestApplication<App>;
  let reviewer: Actor;
  let creator: Actor;
  let viewer: Actor;
  let listed: ProjectDetail;
  let unreleased: ProjectDetail;

  /** A member: the catalog needs sign-in since 2026-12-01. */
  const asMember = <T>(path: string, status = 200): Promise<T> => viewer.get<T>(path, status);
  const episodeId = (i: number) => episodesOf(listed)[i].id;

  beforeAll(async () => {
    app = await bootApp();
    [reviewer, creator, viewer] = await Promise.all([
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
      signIn(app, 'member01@aicinema.com'),
    ]);
    listed = await projectInProduction(reviewer, 4);
    unreleased = await projectInProduction(reviewer, 1);
    await reviewer.patch(`/projects/${listed.id}`, {
      title: `Thành phố không ngủ ${Date.now()}`,
      synopsis: 'Một thám tử AI truy tìm kẻ đánh cắp ký ức.',
    });
    // The Content Manager frees the first two episodes: no price, free to watch.
    for (let i = 0; i < 4; i += 1) {
      await readyEpisode(reviewer, creator, episodeId(i), 10 + i, i < 2 ? { isFreeForMember: true } : undefined);
    }
    // Episodes 1–3 are out, episode 4 is only scheduled.
    for (let i = 0; i < 4; i += 1) {
      await release(reviewer, `/episodes/${episodeId(i)}/publications`, i < 3 ? {} : { scheduledAt: inHours(24) });
    }
  });

  afterAll(() => app.close());

  it('refuses the catalog without sign-in', async () => {
    await request(app.getHttpServer()).get('/api/movies').expect(401);
    await request(app.getHttpServer()).get('/api/genres').expect(401);
  });

  it('lists only movies with a released episode, and only catalog fields', async () => {
    const page = await asMember<{ data: (Card & Record<string, unknown>)[] }>('/movies?limit=100');
    const card = page.data.find((m) => m.id === listed.id)!;

    // Episodes 1–3 are out; the scheduled episode 4 is not counted.
    expect(card).toMatchObject({ ageRating: null, aiGenerated: true, episodeCount: 3 });
    expect(card.genres.length).toBeGreaterThan(0);
    for (const internal of ['reviewerId', 'creatorId', 'studioId', 'studio', 'ideaDescription', 'status']) {
      expect(card).not.toHaveProperty(internal);
    }
    expect(page.data.some((m) => m.id === unreleased.id)).toBe(false);
    await asMember(`/movies/${unreleased.id}`, 404);
    await asMember(`/movies/${unreleased.id}/episodes`, 404);
  });

  it('ranks listed movies by plays, most first', async () => {
    const ranked = await asMember<(Card & { viewCount: number })[]>('/movies/ranking');
    const counts = ranked.map((m) => m.viewCount);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(ranked.some((m) => m.id === unreleased.id)).toBe(false);
  });

  it('searches and filters by genre', async () => {
    const [genreId] = (await asMember<Card>(`/movies/${listed.id}`)).genres.map((g) => g.id);
    const byGenre = await asMember<{ data: Card[] }>(`/movies?genreId=${genreId}&limit=100`);
    expect(byGenre.data.some((m) => m.id === listed.id)).toBe(true);

    const bySearch = await asMember<{ data: Card[] }>(
      `/movies?search=${encodeURIComponent('Thành phố không ngủ')}&limit=100`,
    );
    expect(bySearch.data.map((m) => m.id)).toContain(listed.id);
    await asMember('/movies?genreId=not-a-uuid', 400);
  });

  it('filters by the movie format the Content Manager chose', async () => {
    const series = await asMember<{ data: Card[] }>('/movies?projectType=EPISODIC_SERIES&limit=100');
    expect(series.data.some((m) => m.id === listed.id)).toBe(true);
    const features = await asMember<{ data: Card[] }>('/movies?projectType=FEATURE_FILM&limit=100');
    expect(features.data.some((m) => m.id === listed.id)).toBe(false);
    await asMember('/movies?projectType=SHORT', 400);
  });

  it('shows released episodes with the member-free flag, price, length and AI label, never a stream URL', async () => {
    const episodes = await asMember<(EpisodeView & Record<string, unknown>)[]>(`/movies/${listed.id}/episodes`);

    expect(episodes.map((e) => e.episodeNumber)).toEqual([1, 2, 3]);
    // The first two episodes were made free, so they carry no price.
    expect(episodes.map((e) => e.isFreeForMember)).toEqual([true, true, false]);
    expect(episodes[2]).toMatchObject({ availability: 'AVAILABLE', notice: null, coinPrice: 12, durationSeconds: 60 });
    expect(episodes[0].aiLabel).toMatchObject({ labelType: 'AI_GENERATED' });
    for (const internal of ['streamUrl', 'approvedMediaAssetId', 'status', 'dueDate', 'deliveryDeadline']) {
      expect(episodes[0]).not.toHaveProperty(internal);
    }

    const movie = await asMember<{ seasons: { seasonNumber: number; episodeCount: number }[]; episodeCount: number }>(
      `/movies/${listed.id}`,
    );
    expect(movie.seasons).toEqual([{ seasonNumber: 1, title: null, episodeCount: 3 }]);
    expect(movie.episodeCount).toBe(3);
    // The scheduled episode is not out yet.
    await asMember(`/episodes/${episodeId(3)}`, 404);
  });

  it('keeps an episode under maintenance listed with the notice (BR-56) and hides one removed for good', async () => {
    const live = async (i: number) =>
      (await reviewer.get<{ id: string; publishedAt: string | null }[]>(`/episodes/${episodeId(i)}/publications`)).find(
        (p) => p.publishedAt,
      )!;
    await unpublish(
      reviewer,
      `/publications/${(await live(1)).id}/unpublish`,
      { mode: 'REVISION', reason: 'COMPLIANCE_ISSUE', note: 'Cảnh cuối cần làm lại phụ đề.' },
      200,
    );
    await unpublish(
      reviewer,
      `/publications/${(await live(2)).id}/unpublish`,
      { mode: 'REMOVAL', reason: 'MANUAL', note: 'Gỡ hẳn tập này.' },
      200,
    );

    const episodes = await asMember<EpisodeView[]>(`/movies/${listed.id}/episodes`);
    expect(episodes.map((e) => e.episodeNumber)).toEqual([1, 2]);
    expect(episodes[1]).toMatchObject({
      availability: 'UNDER_REVISION',
      notice: 'Tập đang được bảo trì / sửa đổi nội dung',
      aiLabel: null,
      durationSeconds: null,
    });
    expect(await asMember<EpisodeView>(`/episodes/${episodeId(1)}`)).toMatchObject({ availability: 'UNDER_REVISION' });
    await asMember(`/episodes/${episodeId(2)}`, 404);
  });
  it('lets only the Admin manage genres; a genre on released films is archived or merged, never taken off (07/12/2026)', async () => {
    const stamp = Date.now();
    const admin = await reviewer.signInAs('admin@aicinema.com');
    await reviewer.call('post', '/genres', { name: `Thể loại tạm ${stamp}` }, 403);
    const genre = await admin.post<{ id: string }>('/genres', { name: `Thể loại tạm ${stamp}` });
    await app.get(PrismaService).movieGenre.create({ data: { movieId: listed.id, genreId: genre.id } });
    const onFilm = async () => (await asMember<Card>(`/movies/${listed.id}`)).genres.map((g) => g.id);
    expect(await onFilm()).toContain(genre.id);

    await reviewer.call('delete', `/genres/${genre.id}`, undefined, 403);
    await admin.call('delete', `/genres/${genre.id}`, undefined, 409);
    expect(await onFilm()).toContain(genre.id);

    await admin.call('post', `/genres/${genre.id}/archive`, undefined, 200);
    expect(await onFilm()).toContain(genre.id);
    const picker = await asMember<{ data: { id: string }[] }>(`/genres?limit=100&search=${stamp}`);
    expect(picker.data.map((g) => g.id)).not.toContain(genre.id);
    await admin.call('post', '/genres', { name: `Thể loại tạm ${stamp}` }, 409);

    const target = await admin.post<{ id: string }>('/genres', { name: `Thể loại đích ${stamp}` });
    await admin.call('post', `/genres/${genre.id}/merge`, { targetId: target.id }, 204);
    expect(await onFilm()).toEqual(expect.arrayContaining([target.id]));
    expect(await onFilm()).not.toContain(genre.id);
    await admin.call('delete', `/genres/${genre.id}`, undefined, 404);

    await reviewer.call('patch', `/genres/${target.id}`, { name: `Đổi tên ${stamp}` }, 403);
    await admin.call('patch', `/genres/${target.id}`, { name: `Đổi tên ${stamp}` }, 200);
    expect((await asMember<Card>(`/movies/${listed.id}`)).genres).toContainEqual(
      expect.objectContaining({ id: target.id, name: `Đổi tên ${stamp}` }),
    );

    const actions = await app.get(PrismaService).auditLog.findMany({
      where: { entityType: 'Genre', entityId: { in: [genre.id, target.id] } },
      orderBy: { createdAt: 'asc' },
      select: { action: true },
    });
    expect(actions.map((a) => a.action)).toEqual([
      'GENRE_CREATED',
      'GENRE_ARCHIVED',
      'GENRE_CREATED',
      'GENRE_MERGED',
      'GENRE_UPDATED',
    ]);
  });
});
