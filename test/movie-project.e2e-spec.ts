import { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';
import { type Actor, bootApp, type Row, signIn } from './support/api';
import { fundProject, inDays, newStudio } from './support/projects';

interface Project extends Row {
  status: string;
  cost: { budgetVnd: number; committedVnd: number; remainingVnd: number };
  seasons: {
    id: string;
    seasonNumber: number;
    releaseStartDate: string | null;
    releaseEndDate: string | null;
    episodes: {
      id: string;
      episodeNumber: number;
      status: string;
      deliveryDeadline: string | null;
      expectedReleaseDate: string | null;
    }[];
  }[];
}

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');

describe('Movie projects (e2e)', () => {
  let app: INestApplication<App>;
  let reviewer: Actor;
  let otherReviewer: Actor;
  let creator: Actor;
  let admin: Actor;
  let genreId: string;
  let projectId: string;

  beforeAll(async () => {
    app = await bootApp();
    [reviewer, otherReviewer, creator, admin] = await Promise.all([
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'reviewer02@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
      signIn(app, 'admin@aicinema.com'),
    ]);
    genreId = (await reviewer.get<{ data: Row[] }>('/genres?limit=1')).data[0].id;
  });

  afterAll(() => app.close());

  const newProject = (episodes: object[]) => ({
    title: 'Căn Hộ Số 13',
    ideaDescription: 'Phim kinh dị tâm lý về một căn hộ không ai dám thuê.',
    genreIds: [genreId],
    seasons: [
      {
        title: 'Mùa 1',
        releaseStartDate: inDays(40),
        releaseEndDate: inDays(80),
        episodes: episodes.slice(0, 2),
      },
      { episodes: episodes.slice(2) },
    ],
  });

  it('creates a project whose episodes are numbered across seasons (BR-37)', async () => {
    const project = await reviewer.post<Project>(
      '/projects',
      newProject([
        { title: 'Tập 1', targetDurationSeconds: 900, deliveryDeadline: inDays(20), expectedReleaseDate: inDays(45) },
        { title: 'Tập 2', targetDurationSeconds: 2700, deliveryDeadline: inDays(27) },
        { title: 'Tập 3', targetDurationSeconds: 600, deliveryDeadline: inDays(34) },
      ]),
    );
    projectId = project.id;
    expect(project.status).toBe('DRAFT');
    expect(project.seasons.map((s) => s.episodes.map((e) => e.episodeNumber))).toEqual([[1, 2], [3]]);
    expect(project.seasons[0].episodes[0].deliveryDeadline).toContain(inDays(20));
    expect(project.seasons[0].releaseEndDate).toContain(inDays(80));
  });

  it('adds a genre the list does not have yet when the project names it', async () => {
    const name = `Thể loại mới ${Date.now()}`;
    const project = await reviewer.post<Project & { genres: Row[]; synopsis: string; releaseYear: number }>(
      '/projects',
      {
        ...newProject(
          [1, 2, 3].map((n) => ({ title: `Tập ${n}`, targetDurationSeconds: 900, deliveryDeadline: inDays(20 + n) })),
        ),
        genreNames: [name],
        synopsis: 'Tóm tắt cho người xem.',
        releaseYear: 2026,
        ageRating: 'T16',
      },
    );
    expect(project.genres.map((g) => g.name)).toContain(name);
    expect(project).toMatchObject({ synopsis: 'Tóm tắt cho người xem.', releaseYear: 2026, ageRating: 'T16' });
    const listed = await reviewer.get<{ data: Row[] }>(`/genres?search=${encodeURIComponent(name)}`);
    expect(listed.data).toHaveLength(1);
  });

  it('needs a delivery deadline, today or later, for every episode', async () => {
    const episode = { title: 'Tập 1', targetDurationSeconds: 900 };
    await reviewer.post('/projects', newProject([episode]), 400);
    await reviewer.post('/projects', newProject([{ ...episode, deliveryDeadline: '2020-01-01' }]), 400);
    await reviewer.post(`/projects/${projectId}/seasons`, { episodes: [episode] }, 400);

    const [first] = (await reviewer.get<Project>(`/projects/${projectId}`)).seasons[0].episodes;
    await reviewer.patch(`/episodes/${first.id}`, { deliveryDeadline: '2020-01-01' }, 400);
    const moved = await reviewer.patch<{ deliveryDeadline: string }>(`/episodes/${first.id}`, {
      deliveryDeadline: inDays(21),
    });
    expect(moved.deliveryDeadline).toContain(inDays(21));
    await creator.patch(`/episodes/${first.id}`, { deliveryDeadline: inDays(40) }, 404);
  });

  it('keeps the expected release date inside the season window and after the deadline (BR-60)', async () => {
    const [season] = (await reviewer.get<Project>(`/projects/${projectId}`)).seasons;
    const [first, second] = season.episodes;
    await reviewer.patch(`/episodes/${first.id}`, { expectedReleaseDate: inDays(10) }, 400);
    await reviewer.patch(`/episodes/${first.id}`, { expectedReleaseDate: inDays(100) }, 400);
    await reviewer.patch(`/episodes/${first.id}`, { expectedReleaseDate: inDays(50) });
    await reviewer.patch(`/episodes/${second.id}`, { expectedReleaseDate: inDays(55) });

    await reviewer.patch(`/seasons/${season.id}`, { releaseEndDate: inDays(52) }, 400);
    await reviewer.patch(`/episodes/${second.id}`, { expectedReleaseDate: null });
    const shorter = await reviewer.patch<{ releaseEndDate: string }>(`/seasons/${season.id}`, {
      releaseEndDate: inDays(52),
    });
    expect(shorter.releaseEndDate).toContain(inDays(52));
    await reviewer.patch(`/seasons/${season.id}`, { releaseStartDate: inDays(60) }, 400);
  });

  it('gives a project one active studio from the catalog (BR-59)', async () => {
    const studio = await newStudio(reviewer);
    const admin = await reviewer.signInAs('admin@aicinema.com');
    // A plain edit never changes the studio (creation, Final Script or studio change do); only the Admin manages the catalog.
    await reviewer.patch(`/projects/${projectId}`, { studioId: studio.id }, 403);
    await reviewer.patch(`/studios/${studio.id}`, { isActive: false }, 403);
    await admin.patch(`/studios/${studio.id}`, { isActive: false });
    const inactive = await admin.get<{ isActive: boolean }>(`/studios/${studio.id}`);
    expect(inactive.isActive).toBe(false);
    await admin.patch(`/studios/${studio.id}`, { isActive: true });
  });

  it('keeps a project private to its Content Manager', async () => {
    await otherReviewer.get(`/projects/${projectId}`, 404);
    await creator.get(`/projects/${projectId}`, 404);
    await otherReviewer.get(`/projects/${projectId}/costs`, 404);
  });

  it('lets the Content Manager set the budget in VND, the project staying a draft (MF-1 step 1, BR-46)', async () => {
    await creator.post(`/projects/${projectId}/costs/entries`, { entryType: 'BUDGET', amountVnd: 1000 }, 404);
    await fundProject(reviewer, projectId, 120_000_000);
    const project = await reviewer.get<Project>(`/projects/${projectId}`);
    expect(project).toMatchObject({
      status: 'DRAFT',
      cost: { budgetVnd: 120_000_000, committedVnd: 0, remainingVnd: 120_000_000 },
    });
  });

  it('lets the Admin and the Content Manager leave notes on the project', async () => {
    await admin.post(`/projects/${projectId}/notes`, { message: 'Giữ không khí u tối, kết mở.' });
    const notes = await reviewer.post<{ message: string; author: { id: string } }[]>(`/projects/${projectId}/notes`, {
      message: 'Đồng ý, kịch bản sẽ theo hướng đó.',
    });
    expect(notes.map((n) => n.author.id)).toEqual([admin.id, reviewer.id]);
    await otherReviewer.post(`/projects/${projectId}/notes`, { message: 'Xin chào' }, 404);
  });

  it('versions idea files and checks their content, not their name', async () => {
    const file = { field: 'file', name: 'kich-ban.pdf', content: PDF };
    const first = await reviewer.upload<{ version: number }>(`/projects/${projectId}/idea-files`, file);
    const second = await reviewer.upload<{ id: string; version: number }>(`/projects/${projectId}/idea-files`, file);
    expect([first.version, second.version]).toEqual([1, 2]);

    const fake = { field: 'file', name: 'virus.pdf', content: Buffer.from('MZ not a pdf') };
    await reviewer.upload(`/projects/${projectId}/idea-files`, fake, {}, 400);

    const download = await reviewer.download(`/projects/${projectId}/idea-files/${second.id}/content`);
    expect(download.body.equals(PDF)).toBe(true);
    expect(download.type).toContain('application/pdf');

    const script = Buffer.from('Cảnh 1: Nhân vật bước vào rạp phim.\n', 'utf8');
    const textFile = await reviewer.upload<{ id: string; mimeType: string }>(`/projects/${projectId}/idea-files`, {
      field: 'file',
      name: 'kich-ban.txt',
      content: script,
    });
    expect(textFile.mimeType).toBe('text/plain');
    const textDownload = await reviewer.download(`/projects/${projectId}/idea-files/${textFile.id}/content`);
    expect(textDownload.body.equals(script)).toBe(true);
    expect(textDownload.type).toContain('text/plain');

    await reviewer.upload(
      `/projects/${projectId}/idea-files`,
      { field: 'file', name: 'binary.txt', content: Buffer.from([0x4d, 0x5a, 0x00, 0x01]) },
      {},
      400,
    );
  });

  it('lets the Admin read every project but never edit one (BR-55)', async () => {
    const all = await admin.get<{ data: (Row & { lastActivityAt: string })[] }>('/projects?limit=100');
    expect(all.data.map((p) => p.id)).toContain(projectId);
    // "Cập nhật lần cuối" follows the content events, which are newer than the project row itself.
    const mine = all.data.find((p) => p.id === projectId)!;
    expect(new Date(mine.lastActivityAt).getTime()).toBeGreaterThan(Date.parse(mine.updatedAt as string));
    await admin.patch(`/projects/${projectId}`, { title: 'Hijacked' }, 403);
  });

  it('lets the Admin hand a project over to another Content Manager, with a reason (oversight)', async () => {
    const path = `/projects/${projectId}/manager`;
    await reviewer.post(path, { managerId: otherReviewer.id, reason: 'Chuyển người phụ trách.' }, 403);
    await admin.post(path, { managerId: admin.id, reason: 'Chuyển người phụ trách.' }, 400);
    await admin.post(path, { managerId: otherReviewer.id, reason: 'Chuyển người phụ trách.' }, 204);
    await otherReviewer.get(`/projects/${projectId}`);
    await reviewer.get(`/projects/${projectId}`, 404);
    await admin.post(path, { managerId: reviewer.id, reason: 'Trả lại người phụ trách cũ.' }, 204);
  });

  it('records every step as a content event', async () => {
    const events = await reviewer.get<{ action: string }[]>(`/projects/${projectId}/events`);
    expect(events.map((e) => e.action)).toEqual(
      expect.arrayContaining(['PROJECT_CREATED', 'COST_BUDGET_SET', 'IDEA_FILE_UPLOADED']),
    );
  });

  it('cancels a project with a reason, once (BR-39)', async () => {
    const admin = await reviewer.signInAs('admin@aicinema.com');
    await creator.post(`/projects/${projectId}/cancel`, { reason: 'Studio không nhận dự án.' }, 404);
    await admin.post(`/projects/${projectId}/cancel`, { reason: '' }, 400);
    await admin.post(`/projects/${projectId}/cancel`, { reason: 'Studio không nhận dự án.' }, 204);
    await admin.post(`/projects/${projectId}/cancel`, { reason: 'Again please.' }, 409);
    expect((await reviewer.get<Project>(`/projects/${projectId}`)).status).toBe('CANCELLED');
  });
});
