import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { ApiErrorBody } from 'src/common/http/api-exception.filter';
import { type Actor, bootApp, signIn } from './support/api';
import { readyEpisode, release } from './support/media';
import { unlockEpisodes } from './support/members';
import { episodesOf, projectInProduction, type ProjectDetail } from './support/projects';

interface SessionView {
  sessionId: string;
  episodeId: string;
  accessType: string;
  status: string;
  startPositionSeconds: number;
  stream: { masterUrl: string; qualities: string[]; durationSeconds: number | null };
  aiLabel: { type: string; text: string } | null;
  resumePositionSeconds?: number;
  reused?: boolean;
}

describe('Playback viewing experience (e2e)', () => {
  let app: INestApplication<App>;
  let reviewer: Actor;
  let creator: Actor;
  let member: Actor;
  let project: ProjectDetail;

  const episodeId = (i: number) => episodesOf(project)[i].id;
  beforeAll(async () => {
    app = await bootApp();
    [reviewer, creator, member] = await Promise.all([
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
      signIn(app, 'member01@aicinema.com'),
    ]);
    // The e2e database outlives a run and each run plays from a new device: free the member's
    // device slots the way a member would (MF-4), so the plan's device limit is not hit.
    const { devices } = await member.get<{ devices: { id: string }[] }>('/devices');
    for (const device of devices) await member.call('delete', `/devices/${device.id}`, undefined, 204);
    project = await projectInProduction(reviewer, 3);
    // The release gate asks for both before an episode goes out (BR-16).
    await reviewer.patch(`/projects/${project.id}`, {
      synopsis: 'Một nhóm bạn đi tìm tín hiệu lạ phát ra từ trạm vũ trụ bỏ hoang.',
    });
    // The member unlocks the first two episodes with Coins; the third stays locked.
    for (let i = 0; i < 3; i += 1) {
      await readyEpisode(reviewer, creator, episodeId(i), 10);
    }
    for (let i = 0; i < 3; i += 1) {
      await release(reviewer, `/episodes/${episodeId(i)}/publications`, {});
    }
    await unlockEpisodes(app, member, [episodeId(0), episodeId(1)], 10);
  }, 120000);

  afterAll(() => app.close());

  it('refuses the access check and playback without sign-in (2026-12-01)', async () => {
    const server = app.getHttpServer();
    await request(server)
      .get(`/api/episodes/${episodeId(0)}/access`)
      .expect(401);
    await request(server)
      .post('/api/playback/sessions')
      .send({ episodeId: episodeId(0) })
      .expect(401);
  });

  it('member switches episodes mid-way on one device, sees it registered and frees a stream elsewhere (MF-4)', async () => {
    const first = await member.post<SessionView>(
      '/playback/sessions',
      { episodeId: episodeId(0), devicePlatform: 'ANDROID' },
      201,
    );
    await member.patch(`/playback/sessions/${first.sessionId}/heartbeat`, { positionSeconds: 20, watchedSeconds: 10 });
    // Leaving episode 1 half-way for episode 2 on the same device is not a second stream.
    const second = await member.post<SessionView>(
      '/playback/sessions',
      { episodeId: episodeId(1), devicePlatform: 'ANDROID' },
      201,
    );
    const stale = await member.patch<ApiErrorBody>(
      `/playback/sessions/${first.sessionId}/heartbeat`,
      { positionSeconds: 25, watchedSeconds: 5 },
      403,
    );
    expect(stale.error.details).toMatchObject({ reason: 'SESSION_NOT_ACTIVE' });

    const devices = await member.get<{
      limits: { maxRegisteredDevices: number; maxConcurrentStreams: number };
      devices: { id: string; current: boolean }[];
      activeSessions: { id: string; deviceId: string }[];
    }>('/devices');
    expect(devices.devices).toEqual([expect.objectContaining({ current: true })]);
    expect(devices.activeSessions).toEqual([
      expect.objectContaining({ id: second.sessionId, deviceId: devices.devices[0].id }),
    ]);

    await member.post(`/devices/sessions/${second.sessionId}/end`, {}, 204);
    expect((await member.get<{ activeSessions: unknown[] }>('/devices')).activeSessions).toEqual([]);
  });

  it('member saves a movie to watch later and takes it off again', async () => {
    await member.put(`/saved-movies/${project.id}`, {});
    expect(await member.get<{ saved: boolean }>(`/saved-movies/${project.id}`)).toEqual({ saved: true });
    const saved = await member.get<{ id: string }[]>('/saved-movies');
    expect(saved.map((movie) => movie.id)).toContain(project.id);

    await member.call('delete', `/saved-movies/${project.id}`);
    expect(await member.get<{ saved: boolean }>(`/saved-movies/${project.id}`)).toEqual({ saved: false });
  });

  it('member resumes, completes and re-reads history; next points at the following episode', async () => {
    const first = await member.post<SessionView>(
      '/playback/sessions',
      { episodeId: episodeId(1), devicePlatform: 'ANDROID' },
      201,
    );
    await member.patch(`/playback/sessions/${first.sessionId}/heartbeat`, { positionSeconds: 30, watchedSeconds: 10 });
    await member.post(`/playback/sessions/${first.sessionId}/stop`, { positionSeconds: 30 });

    const second = await member.post<SessionView>(
      '/playback/sessions',
      { episodeId: episodeId(1), devicePlatform: 'ANDROID' },
      201,
    );
    expect(second).toMatchObject({ resumePositionSeconds: 30 });

    const progress = await member.get<{
      found: boolean;
      positionSeconds: number;
      completed: boolean;
    }>(`/playback/episodes/${episodeId(1)}/progress`);
    expect(progress).toMatchObject({ found: true, positionSeconds: 30, completed: false });

    // P3-3: finishing below the completion threshold closes the session but must not
    // mark the episode watched — one call alone cannot inflate history/completion stats.
    const unfinished = await member.post<{ completed: boolean }>(`/playback/sessions/${second.sessionId}/complete`, {
      positionSeconds: 30,
    });
    expect(unfinished).toMatchObject({ completed: false });
    const stillOpen = await member.get<{ completed: boolean }>(`/playback/episodes/${episodeId(1)}/progress`);
    expect(stillOpen).toMatchObject({ completed: false });

    // Reaching the threshold (mock duration 60s, 90% = 54s) does mark it completed.
    const third = await member.post<SessionView>(
      '/playback/sessions',
      { episodeId: episodeId(1), devicePlatform: 'ANDROID' },
      201,
    );
    await member.post(`/playback/sessions/${third.sessionId}/complete`, { positionSeconds: 55 });

    const done = await member.get<{ completed: boolean }>(`/playback/episodes/${episodeId(1)}/progress`);
    expect(done).toMatchObject({ completed: true });

    const history = await member.get<{ data: { episodeId: string }[] }>('/playback/history');
    expect(history.data.map((row) => row.episodeId)).toContain(episodeId(1));

    const next = await member.get<{ episodeId: string | null }>(`/playback/episodes/${episodeId(0)}/next`);
    expect(next.episodeId).toBe(episodeId(1));
    const last = await member.get<{ episodeId: string | null }>(`/playback/episodes/${episodeId(2)}/next`);
    expect(last.episodeId).toBeNull();
  });

  it('token playlists stay disabled without a secret', async () => {
    const session = await member.post<SessionView>(
      '/playback/sessions',
      { episodeId: episodeId(0), devicePlatform: 'ANDROID' },
      201,
    );
    const token = new URL(session.stream.masterUrl);
    expect(token.pathname).toContain('/media/');
    await member.get(
      `/playback/s/${session.sessionId}/master.m3u8?s=${session.sessionId}&exp=2000000000&sig=${'0'.repeat(64)}`,
      422,
    );
  });
});
