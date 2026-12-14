import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { type Actor, bootApp, signIn } from './support/api';
import { readyEpisode, release } from './support/media';
import { registerMember, unlockEpisodes } from './support/members';
import { episodesOf, projectInProduction, type ProjectDetail } from './support/projects';

interface SessionView {
  sessionId: string;
  stream: { masterUrl: string };
  subtitles: { language: string; url: string }[];
}

interface MediaVersion {
  id: string;
  isSelfHosted: boolean;
  streamUrl: string | null;
}

/** Path and query of an absolute URL the API handed out, to replay it against the test server. */
const local = (url: string) => {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
};

/** The signed key URL a rendition playlist names in its AES-128 key tag. */
const keyUrlOf = (playlist: string) => /#EXT-X-KEY:METHOD=AES-128,URI="([^"]+)"/.exec(playlist)![1];

/**
 * Signed playback switched on (PLAYBACK_URL_SECRET), as on the VPS where the playback Worker is the only door into
 * the bucket: members get session-signed playlists, staff a `preview.<userId>` one, and neither opens the other.
 */
describe('Signed playback and back-office preview (e2e)', () => {
  let app: INestApplication<App>;
  let reviewer: Actor;
  let member: Actor;
  let project: ProjectDetail;
  const episodeId = () => episodesOf(project)[0].id;
  const server = () => app.getHttpServer();

  beforeAll(async () => {
    // Read once when the app boots; every e2e file runs in its own module registry, so only this one signs.
    process.env.PLAYBACK_URL_SECRET = 'e2e-playback-secret';
    app = await bootApp();
    let creator: Actor;
    [reviewer, creator] = await Promise.all([
      signIn(app, 'reviewer01@aicinema.com'),
      signIn(app, 'creator01@aicinema.com'),
    ]);
    member = await registerMember(app);
    project = await projectInProduction(reviewer, 1);
    await reviewer.patch(`/projects/${project.id}`, { synopsis: 'Một tập phim để thử phát có chữ ký.' });
    await readyEpisode(reviewer, creator, episodeId(), 10);
    await release(reviewer, `/episodes/${episodeId()}/publications`, {});
    await unlockEpisodes(app, member, [episodeId()], 10);
  }, 120000);

  afterAll(async () => {
    delete process.env.PLAYBACK_URL_SECRET;
    await app.close();
  });

  it('hands staff a signed preview that lists every rendition and signs its segments', async () => {
    const [version] = await reviewer.get<MediaVersion[]>(`/episodes/${episodeId()}/media`);
    expect(version.isSelfHosted).toBe(true);
    const preview = new URL(version.streamUrl!);
    expect(preview.pathname).toBe(`/api/playback/preview/${version.id}/master.m3u8`);
    expect(preview.searchParams.get('s')).toBe(`preview.${reviewer.id}`);

    const single = await reviewer.get<MediaVersion>(`/media-assets/${version.id}`);
    expect(new URL(single.streamUrl!).pathname).toBe(preview.pathname);

    const master = await request(server()).get(local(version.streamUrl!)).expect(200);
    expect(master.text).toContain('#EXT-X-STREAM-INF');
    const rendition = master.text.split('\n').find((line) => line.includes('/renditions/'))!;
    expect(rendition).toContain(`/api/playback/preview/${version.id}/renditions/`);

    const variant = await request(server()).get(local(rendition)).expect(200);
    const segment = variant.text.split('\n').find((line) => line.includes(`/public/hls/${version.id}/`));
    expect(segment).toContain(`s=preview.${reviewer.id}&exp=`);

    // Segments are AES-128 encrypted; the preview key comes from the API, never cached.
    const keyUrl = keyUrlOf(variant.text);
    expect(keyUrl).toContain(`/api/playback/preview/${version.id}/key?s=preview.${reviewer.id}`);
    const key = await request(server()).get(local(keyUrl)).buffer(true).expect(200);
    expect(key.body).toHaveLength(16);
    expect(key.headers['cache-control']).toBe('no-store');
  });

  it('refuses a preview without a valid preview token', async () => {
    const [version] = await reviewer.get<MediaVersion[]>(`/episodes/${episodeId()}/media`);
    const path = `/api/playback/preview/${version.id}/master.m3u8`;
    await request(server()).get(path).expect(403);
    const forged = new URL(version.streamUrl!);
    forged.searchParams.set('sig', '0'.repeat(64));
    await request(server()).get(local(forged.toString())).expect(403);
    await request(server()).get(`/api/playback/preview/${version.id}/renditions/720p/index.m3u8`).expect(403);
  });

  it('gives a member a session-signed master that never opens the preview route, and no origin URL on /access', async () => {
    const access = await member.get<Record<string, unknown>>(`/episodes/${episodeId()}/access`);
    expect(access.accessGranted).toBe(true);
    expect(access).not.toHaveProperty('streamUrl');

    const session = await member.post<SessionView>(
      '/playback/sessions',
      { episodeId: episodeId(), devicePlatform: 'ANDROID' },
      201,
    );
    const master = new URL(session.stream.masterUrl);
    expect(master.pathname).toBe(`/api/playback/s/${session.sessionId}/master.m3u8`);
    // Bound to the member's device: the same URL from anywhere else is refused.
    await request(server()).get(local(session.stream.masterUrl)).expect(403);
    const onDevice = (url: string) => request(server()).get(local(url)).set('X-Device-Id', member.deviceId);
    const masterText = (await onDevice(session.stream.masterUrl).expect(200)).text;
    const rendition = masterText.split('\n').find((line) => line.includes('/renditions/'))!;
    const keyUrl = keyUrlOf((await onDevice(rendition).expect(200)).text);
    expect(keyUrl).toContain(`/api/playback/s/${session.sessionId}/key?s=${session.sessionId}`);
    expect((await onDevice(keyUrl).buffer(true).expect(200)).body).toHaveLength(16);
    await request(server()).get(local(keyUrl)).set('X-Device-Id', reviewer.deviceId).expect(403);
    for (const subtitle of session.subtitles)
      expect(new URL(subtitle.url).searchParams.get('s')).toBe(session.sessionId);

    const [version] = await reviewer.get<MediaVersion[]>(`/episodes/${episodeId()}/media`);
    const borrowed = `/api/playback/preview/${version.id}/master.m3u8${master.search}`;
    await request(server()).get(borrowed).expect(403);
    await member.post(`/playback/sessions/${session.sessionId}/stop`, { positionSeconds: 0 }, 201);
    // A stopped session gets no key, even on its own device.
    await onDevice(keyUrl).expect(403);
  });
});
