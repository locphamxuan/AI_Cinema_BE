import { ForbiddenException, Logger } from '@nestjs/common';
import { StreamingSessionStatus } from '@prisma/client';
import { createHmac } from 'node:crypto';
import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { HLS_LADDER, type QualityRung } from 'src/common/hls/quality-ladder';
import { PlaybackUrlService } from './playback-url.service';
import { DEFAULT_MAX_QUALITY, maxQualityOf } from './playback-quality';
import { isHlsPlaylist } from './playlist-rewrite';

const SECRET = 'test-secret';
const SESSION_ID = 'sess-1';
const ASSET_ID = 'asset-1';

const config = {
  apiPublicUrl: 'https://api.example',
  storage: { publicBaseUrl: 'https://cdn.example' },
  cdn: { baseUrl: 'https://cdn.example', enabled: true, purge: { apiUrl: 'https://api.cloudflare.test/client/v4' } },
  playback: { urlSecret: SECRET, urlTtlSeconds: 3600 },
} as unknown as AppConfig;

const MASTER = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
  '1080p/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720',
  '720p/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
  '360p/index.m3u8',
].join('\n');

const VARIANT = ['#EXTM3U', '#EXT-X-TARGETDURATION:4', '#EXTINF:4.0,', 'seg_000.ts', '#EXT-X-ENDLIST'].join('\n');

const FMP4_VARIANT = [
  '#EXTM3U',
  '#EXT-X-VERSION:7',
  '#EXT-X-TARGETDURATION:4',
  '#EXT-X-MAP:URI="init.mp4",BYTERANGE="812@0"',
  '#EXTINF:4.0,',
  'segments/seg_000.m4s?token=abc',
  '#EXT-X-ENDLIST',
].join('\n');

describe('PlaybackUrlService', () => {
  const prisma = {
    streamingSession: { findUnique: jest.fn() },
    mediaAsset: { findUnique: jest.fn() },
  };
  const storage = { read: jest.fn() };
  let service: PlaybackUrlService;

  const asset = { id: ASSET_ID, streamUrl: `https://cdn.example/public/hls/${ASSET_ID}/master.m3u8` };
  const liveSession = (maxQuality: string | null = null) => ({
    id: SESSION_ID,
    status: StreamingSessionStatus.ACTIVE,
    mediaAssetId: ASSET_ID,
    maxQuality,
  });
  const token = (overrides = {}) => ({
    sessionId: SESSION_ID,
    exp: 2000000000,
    sig: createHmac('sha256', SECRET).update(`${SESSION_ID}|${ASSET_ID}|2000000000`).digest('hex'),
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    // A fresh instance per test keeps the short playlist cache from leaking between cases.
    service = new PlaybackUrlService(prisma as unknown as PrismaService, storage as unknown as ObjectStorage, config);
    prisma.streamingSession.findUnique.mockResolvedValue(liveSession());
    prisma.mediaAsset.findUnique.mockResolvedValue({ id: ASSET_ID, streamUrl: asset.streamUrl, isSelfHosted: true });
    storage.read.mockImplementation((key: string) => Buffer.from(key.endsWith('master.m3u8') ? MASTER : VARIANT));
  });

  afterEach(() => jest.restoreAllMocks());

  it('signs and verifies a token round-trip', async () => {
    const { exp, sig } = service.sign(SESSION_ID, ASSET_ID);
    expect(exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
    const { text, maxQuality } = await service.masterPlaylist(SESSION_ID, { sessionId: SESSION_ID, exp, sig });
    expect(maxQuality).toBe(DEFAULT_MAX_QUALITY);
    expect(text).toContain('720p/index.m3u8');
  });

  it('carries the AI label of the version as #EXT-X-SESSION-DATA metadata (Điều 44 Luật 134/2025/QH15)', async () => {
    const aiContentLabel = { labelType: 'AI_GENERATED', labelText: 'Phim do AI tạo', policy: { version: '1.0' } };
    prisma.mediaAsset.findUnique.mockResolvedValue({
      id: ASSET_ID,
      streamUrl: asset.streamUrl,
      isSelfHosted: true,
      aiContentLabel,
    });
    const { text } = await service.masterPlaylist(SESSION_ID, token());
    const lines = text.split(String.fromCharCode(10));
    expect(lines[0]).toBe('#EXTM3U');
    expect(lines[1]).toBe('#EXT-X-SESSION-DATA:DATA-ID="vn.aicinema.ai-label.type",VALUE="AI_GENERATED"');
    expect(text).toContain('DATA-ID="vn.aicinema.ai-label.text",VALUE="Phim do AI tạo",LANGUAGE="vi"');
    expect(text).toContain('720p/index.m3u8');
  });

  it('filters renditions above the plan ceiling but keeps unknown ones', async () => {
    prisma.streamingSession.findUnique.mockResolvedValue(liveSession('360p'));
    const { text } = await service.masterPlaylist(SESSION_ID, token());
    expect(text).toContain('360p/index.m3u8');
    expect(text).not.toContain('720p/index.m3u8');
    expect(text).not.toContain('1080p/index.m3u8');
  });

  it('rewrites variant segments to absolute signed CDN URLs', async () => {
    const text = await service.variantPlaylist(SESSION_ID, '720p', token());
    expect(text).toContain(`https://cdn.example/public/hls/${ASSET_ID}/720p/seg_000.ts?s=${SESSION_ID}&exp=`);
    expect(text).toContain('#EXT-X-ENDLIST');
  });

  it('signs the fMP4 #EXT-X-MAP init segment and keeps queries and sub-folders intact (P2-8)', async () => {
    storage.read.mockResolvedValueOnce(Buffer.from(FMP4_VARIANT));

    const text = await service.variantPlaylist(SESSION_ID, '720p', token());

    expect(text).toMatch(
      new RegExp(
        `^#EXT-X-MAP:URI="https://cdn\\.example/public/hls/${ASSET_ID}/720p/init\\.mp4\\?s=${SESSION_ID}&exp=\\d+&sig=[0-9a-f]{64}",BYTERANGE="812@0"$`,
        'm',
      ),
    );
    expect(text).toContain(
      `https://cdn.example/public/hls/${ASSET_ID}/720p/segments/seg_000.m4s?token=abc&s=${SESSION_ID}&exp=`,
    );
    expect(text).not.toContain('URI="init.mp4"');
    expect(text).not.toContain('.m4s?token=abc?s=');
  });

  it('answers 502 when a rendition URI cannot be parsed (P2-8)', async () => {
    storage.read.mockResolvedValueOnce(Buffer.from(['#EXTM3U', 'http://[broken'].join('\n')));

    await expect(service.variantPlaylist(SESSION_ID, '720p', token())).rejects.toMatchObject({
      name: 'BadGatewayException',
      response: expect.objectContaining({
        message: 'The rendition playlist is invalid',
        details: expect.objectContaining({ reason: 'MEDIA_PLAYLIST_INVALID' }),
      }),
    });
  });

  it('refuses a rendition above the ceiling (step 14)', async () => {
    await expect(service.variantPlaylist(SESSION_ID, '1080p', token())).rejects.toThrow(ForbiddenException);
  });

  it('routes a rendition added to the shared ladder without touching playback code (P2-7)', async () => {
    const added: QualityRung = { name: '480p', height: 480, width: 854, bitrate: '1400k' };
    (HLS_LADDER as QualityRung[]).push(added);
    try {
      prisma.streamingSession.findUnique.mockResolvedValue(liveSession('480p'));

      const text = await service.variantPlaylist(SESSION_ID, '480p', token());

      expect(text).toContain(`https://cdn.example/public/hls/${ASSET_ID}/480p/seg_000.ts?s=${SESSION_ID}&exp=`);
    } finally {
      (HLS_LADDER as QualityRung[]).pop();
    }
  });

  it('caches the master origin read by asset+ceiling and re-signs each caller’s URLs (P2-1)', async () => {
    const otherSession = 'sess-2';
    prisma.streamingSession.findUnique.mockImplementation((args: { where: { id: string } }) =>
      Promise.resolve({
        id: args.where.id,
        status: StreamingSessionStatus.ACTIVE,
        mediaAssetId: ASSET_ID,
        maxQuality: null,
      }),
    );
    const otherToken = {
      sessionId: otherSession,
      exp: 2000000000,
      sig: createHmac('sha256', SECRET).update(`${otherSession}|${ASSET_ID}|2000000000`).digest('hex'),
    };

    const first = await service.masterPlaylist(SESSION_ID, token());
    const second = await service.masterPlaylist(otherSession, otherToken);

    expect(storage.read).toHaveBeenCalledTimes(1);
    expect(first.text).toContain(`?s=${SESSION_ID}&exp=`);
    expect(second.text).toContain(`?s=${otherSession}&exp=`);
    expect(second.text).not.toContain(`?s=${SESSION_ID}&exp=`);
  });

  it('keeps a separate cache entry per ceiling', async () => {
    const uncapped = await service.masterPlaylist(SESSION_ID, token());
    prisma.streamingSession.findUnique.mockResolvedValue(liveSession('360p'));
    const capped = await service.masterPlaylist(SESSION_ID, token());

    expect(storage.read).toHaveBeenCalledTimes(2);
    expect(uncapped.text).toContain('720p/index.m3u8');
    expect(capped.text).toContain('360p/index.m3u8');
    expect(capped.text).not.toContain('720p/index.m3u8');
  });

  it('shares one origin read across concurrent rendition switches', async () => {
    const [first, second] = await Promise.all([
      service.masterPlaylist(SESSION_ID, token()),
      service.masterPlaylist(SESSION_ID, token()),
    ]);

    expect(storage.read).toHaveBeenCalledTimes(1);
    // Expiries may differ if the two calls straddle a second boundary; the shape must not.
    expect(first.text.replace(/[?&]exp=\d+&sig=[0-9a-f]+/g, '')).toBe(
      second.text.replace(/[?&]exp=\d+&sig=[0-9a-f]+/g, ''),
    );
  });

  it('points master variants at the API rendition route so segment signing can slide (P2-2)', async () => {
    const { text } = await service.masterPlaylist(SESSION_ID, token());

    expect(text).toContain(
      `https://api.example/api/playback/s/${SESSION_ID}/renditions/720p/index.m3u8?s=${SESSION_ID}&exp=`,
    );
    expect(text).toContain('/renditions/360p/index.m3u8');
    expect(text).not.toContain('https://cdn.example/public/hls/asset-1/720p/index.m3u8');
  });

  it('signs playlist children for the TTL plus the episode length, fresh on every serve (P2-2)', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const inboundExp = 1_700_000_060;
    const inbound = {
      sessionId: SESSION_ID,
      exp: inboundExp,
      sig: createHmac('sha256', SECRET).update(`${SESSION_ID}|${ASSET_ID}|${inboundExp}`).digest('hex'),
    };

    const { text: master } = await service.masterPlaylist(SESSION_ID, inbound);
    const variant = await service.variantPlaylist(SESSION_ID, '720p', inbound);

    const exps = [...`${master}\n${variant}`.matchAll(/[?&]exp=(\d+)/g)].map((match) => Number(match[1]));
    expect(exps.length).toBeGreaterThan(0);
    // TTL 3600 + the 4-hour stand-in for an episode whose length the session row does not know.
    expect(new Set(exps)).toEqual(new Set([1_700_018_000]));
    expect(Math.min(...exps)).toBeGreaterThan(inboundExp);
  });

  it('signs the initial master URL with the shortened TTL (P2-2)', () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const url = service.masterUrl(SESSION_ID, { id: ASSET_ID, streamUrl: asset.streamUrl, isSelfHosted: true });
    expect(url).toContain('exp=1700003600&sig=');
  });

  it('serves a repeated rendition from cache instead of re-reading the origin', async () => {
    await service.variantPlaylist(SESSION_ID, '720p', token());
    await service.variantPlaylist(SESSION_ID, '720p', token());

    expect(storage.read).toHaveBeenCalledTimes(1);
  });

  it('re-reads the origin after the short cache TTL', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      await service.masterPlaylist(SESSION_ID, token());
      now.mockReturnValue(1_700_000_000_000 + 10_000);
      await service.masterPlaylist(SESSION_ID, token());
      expect(storage.read).toHaveBeenCalledTimes(1);

      now.mockReturnValue(1_700_000_000_000 + 15_001);
      await service.masterPlaylist(SESSION_ID, token());
      expect(storage.read).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('evicts a failed origin read so the next request retries', async () => {
    storage.read.mockRejectedValueOnce(new Error('origin down'));

    await expect(service.masterPlaylist(SESSION_ID, token())).rejects.toMatchObject({ name: 'NotFoundException' });
    await expect(service.masterPlaylist(SESSION_ID, token())).resolves.toBeDefined();
    expect(storage.read).toHaveBeenCalledTimes(2);
  });

  it('logs the origin failure before mapping it to MEDIA_NOT_READY (P2-5)', async () => {
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const denied = Object.assign(new Error('Access Denied'), {
      name: 'AccessDenied',
      code: 'AccessDenied',
      $metadata: { httpStatusCode: 403 },
    });
    storage.read.mockRejectedValueOnce(denied);

    await expect(service.masterPlaylist(SESSION_ID, token())).rejects.toMatchObject({
      response: expect.objectContaining({ details: expect.objectContaining({ reason: 'MEDIA_NOT_READY' }) }),
    });
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining(`Failed to read playlist hls/${ASSET_ID}/master.m3u8`),
      expect.stringContaining('Access Denied'),
    );
    expect(logged.mock.calls[0][0]).toContain('code=AccessDenied http=403');
  });

  it('answers 502, not 500, when the origin master playlist is corrupt (P2-6)', async () => {
    storage.read.mockImplementationOnce(() => Buffer.from('<html><body>Access denied</body></html>'));

    await expect(service.masterPlaylist(SESSION_ID, token())).rejects.toMatchObject({
      name: 'BadGatewayException',
      response: expect.objectContaining({
        message: 'The master playlist is invalid',
        details: expect.objectContaining({ reason: 'MEDIA_PLAYLIST_INVALID' }),
      }),
    });
  });

  it('answers 502 when a variant URI in the master playlist is malformed (P2-6)', async () => {
    storage.read.mockImplementationOnce(() =>
      Buffer.from(['#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=800000', 'http://[broken'].join('\n')),
    );

    await expect(service.masterPlaylist(SESSION_ID, token())).rejects.toMatchObject({
      name: 'BadGatewayException',
    });
  });

  it('rejects a tampered signature and an expired token', async () => {
    await expect(service.masterPlaylist(SESSION_ID, token({ sig: `0${token().sig.slice(1)}` }))).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.masterPlaylist(SESSION_ID, token({ exp: 1000 }))).rejects.toThrow(ForbiddenException);
  });

  it('rejects a token for another session and a dead session', async () => {
    await expect(service.masterPlaylist('other', token())).rejects.toMatchObject({ name: 'BadRequestException' });
    prisma.streamingSession.findUnique.mockResolvedValue({ id: SESSION_ID, status: 'ENDED' });
    await expect(service.masterPlaylist(SESSION_ID, token())).rejects.toMatchObject({
      response: expect.objectContaining({ details: expect.objectContaining({ reason: 'SESSION_NOT_ACTIVE' }) }),
    });
  });

  it('falls back to the direct URL when signing is disabled or the asset is external', () => {
    const off = new PlaybackUrlService(prisma as unknown as PrismaService, storage as unknown as ObjectStorage, {
      ...config,
      playback: {
        urlSecret: undefined,
        urlTtlSeconds: 3600,
        sessionRetentionDays: 90,
        allowedDevicePlatforms: ['ANDROID'],
      },
    });
    expect(off.masterUrl(SESSION_ID, { id: ASSET_ID, streamUrl: asset.streamUrl, isSelfHosted: true })).toBe(
      asset.streamUrl,
    );
    expect(
      service.masterUrl(SESSION_ID, { id: ASSET_ID, streamUrl: 'https://third.example/m.m3u8', isSelfHosted: false }),
    ).toBe('https://third.example/m.m3u8');
  });

  it('sends segments to CDN_BASE_URL when a Cloudflare domain fronts the bucket', async () => {
    const behindCdn = new PlaybackUrlService(
      prisma as unknown as PrismaService,
      storage as unknown as ObjectStorage,
      {
        ...config,
        storage: { publicBaseUrl: 'https://pub-r2-origin.example' },
        cdn: { baseUrl: 'https://stream.aicinema.example', enabled: true, purge: { apiUrl: 'https://api.cf.test' } },
      } as unknown as AppConfig,
    );

    const text = await behindCdn.variantPlaylist(SESSION_ID, '720p', token());

    expect(text).toContain(`https://stream.aicinema.example/public/hls/${ASSET_ID}/720p/seg_000.ts?s=${SESSION_ID}`);
    expect(text).not.toContain('pub-r2-origin.example');
  });

  it('keeps playing from the local origin when no CDN is configured (local dev/demo)', async () => {
    // loadConfig copies STORAGE_PUBLIC_BASE_URL into cdn.baseUrl when CDN_BASE_URL is empty,
    // so the same signed paths resolve against the API's own /media mount.
    const localOrigin = 'http://localhost:3001/media';
    const onOrigin = new PlaybackUrlService(
      prisma as unknown as PrismaService,
      storage as unknown as ObjectStorage,
      {
        ...config,
        storage: { publicBaseUrl: localOrigin },
        cdn: { baseUrl: localOrigin, enabled: false, purge: { apiUrl: 'https://api.cf.test' } },
      } as unknown as AppConfig,
    );

    const text = await onOrigin.variantPlaylist(SESSION_ID, '720p', token());

    expect(text).toContain(`${localOrigin}/public/hls/${ASSET_ID}/720p/seg_000.ts?s=${SESSION_ID}&exp=`);
  });

  it('hands a self-hosted MP4 out as is: there is no HLS playlist to sign', () => {
    const mp4 = 'https://cdn.example/catalog/zero-hour/ep1.mp4';
    expect(service.masterUrl(SESSION_ID, { id: ASSET_ID, streamUrl: mp4, isSelfHosted: true })).toBe(mp4);
    expect(isHlsPlaylist('https://cdn.example/hls/a/master.m3u8?v=2')).toBe(true);
    expect(isHlsPlaylist(mp4)).toBe(false);
  });

  it('status is ACTIVE-gated, not heartbeat-gated', async () => {
    prisma.streamingSession.findUnique.mockResolvedValue({
      id: SESSION_ID,
      status: StreamingSessionStatus.ACTIVE,
    });
    await expect(service.masterPlaylist(SESSION_ID, token())).resolves.toBeDefined();
  });

  it('reads the ceiling pinned on the session, never the subscription', async () => {
    prisma.streamingSession.findUnique.mockResolvedValue(liveSession('360p'));
    const { maxQuality } = await service.masterPlaylist(SESSION_ID, token());
    expect(maxQuality).toBe('360p');
    expect(prisma.streamingSession.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ maxQuality: true, device: expect.anything() }) }),
    );
  });

  it('maxQualityOf takes a known ladder label off plan features, else the default', () => {
    expect(maxQualityOf({ maxQuality: '1080p' })).toBe('1080p');
    expect(maxQualityOf({ maxQuality: '4k-unknown' })).toBe(DEFAULT_MAX_QUALITY);
    expect(maxQualityOf(null)).toBe(DEFAULT_MAX_QUALITY);
  });
});
