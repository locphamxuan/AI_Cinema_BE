import { StreamingSessionStatus } from '@prisma/client';
import { createHmac } from 'node:crypto';
import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { PlaybackUrlService } from './playback-url.service';

const SECRET = 'test-secret';
const SESSION = 'sess-1';
const ASSET = 'asset-1';
const DEVICE = '9b2f4c1e-0000-4000-8000-00000000000d';
const KEY = Buffer.alloc(16, 9);

const config = {
  apiPublicUrl: 'https://api.example',
  cdn: { baseUrl: 'https://worker.example' },
  playback: { urlSecret: SECRET, urlTtlSeconds: 300 },
} as unknown as AppConfig;

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720p/index.m3u8';
const VARIANT = [
  '#EXTM3U',
  '#EXT-X-KEY:METHOD=AES-128,URI="aicinema-key"',
  '#EXTINF:4.0,',
  'enc_seg_000.ts',
  '#EXT-X-ENDLIST',
].join('\n');

const token = (key: string, device = '', exp = 2000000000) => ({
  sessionId: key,
  exp,
  sig: createHmac('sha256', SECRET)
    .update(device ? `${key}|${ASSET}|${exp}|${device}` : `${key}|${ASSET}|${exp}`)
    .digest('hex'),
});

describe('device-bound playback and AES-128 keys', () => {
  const prisma = { streamingSession: { findUnique: jest.fn() }, mediaAsset: { findUnique: jest.fn() } };
  const storage = { read: jest.fn() };
  let service: PlaybackUrlService;

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    service = new PlaybackUrlService(prisma as unknown as PrismaService, storage as unknown as ObjectStorage, config);
    prisma.streamingSession.findUnique.mockResolvedValue({
      status: StreamingSessionStatus.ACTIVE,
      mediaAssetId: ASSET,
      maxQuality: null,
      durationSeconds: 600,
      device: { deviceKey: DEVICE },
    });
    prisma.mediaAsset.findUnique.mockResolvedValue({
      id: ASSET,
      streamUrl: `https://pub.r2.dev/public/hls/${ASSET}/master.m3u8`,
      isSelfHosted: true,
      durationSeconds: 600,
    });
    storage.read.mockImplementation((key: string, visibility: string) => {
      if (visibility === 'private')
        return key === `hls-keys/${ASSET}.key` ? KEY : Promise.reject(new Error('NoSuchKey'));
      return Buffer.from(key.endsWith('master.m3u8') ? MASTER : VARIANT);
    });
  });

  it('signs the master URL for 5 minutes, bound to the device', () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const url = new URL(
      service.masterUrl(
        SESSION,
        { id: ASSET, streamUrl: `https://x/public/hls/${ASSET}/master.m3u8`, isSelfHosted: true },
        DEVICE,
      ),
    );
    expect(url.searchParams.get('exp')).toBe('1700000300');
    expect(url.searchParams.get('sig')).toBe(token(SESSION, DEVICE, 1_700_000_300).sig);
  });

  it('serves playlists only to the device the session was opened on', async () => {
    await expect(service.masterPlaylist(SESSION, token(SESSION, DEVICE), DEVICE)).resolves.toMatchObject({
      maxQuality: expect.any(String),
    });
    for (const device of [undefined, '00000000-0000-4000-8000-0000000000ff']) {
      await expect(service.masterPlaylist(SESSION, token(SESSION, DEVICE), device)).rejects.toMatchObject({
        response: { details: { reason: 'PLAYBACK_DEVICE_MISMATCH' } },
      });
    }
    // A token signed without the device does not pass for a device-bound session.
    await expect(service.masterPlaylist(SESSION, token(SESSION), DEVICE)).rejects.toMatchObject({
      response: { details: { reason: 'PLAYBACK_TOKEN_INVALID' } },
    });
  });

  it('points the key tag at the signed API key URL and signs segments for TTL plus the episode', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const variant = await service.variantPlaylist(SESSION, '720p', token(SESSION, DEVICE), DEVICE);
    const exp = 1_700_000_000 + 300 + 600;
    const sig = token(SESSION, DEVICE, exp).sig;
    expect(variant).toContain(
      `#EXT-X-KEY:METHOD=AES-128,URI="https://api.example/api/playback/s/${SESSION}/key?s=${SESSION}&exp=${exp}&sig=${sig}"`,
    );
    expect(variant).toContain(`https://worker.example/public/hls/${ASSET}/720p/enc_seg_000.ts?s=${SESSION}&exp=${exp}`);
  });

  it('hands the key only to a live session on its own device, and to a signed preview', async () => {
    await expect(service.sessionKey(SESSION, token(SESSION, DEVICE), DEVICE)).resolves.toEqual(KEY);
    await expect(service.sessionKey(SESSION, token(SESSION, DEVICE), 'other')).rejects.toMatchObject({
      response: { details: { reason: 'PLAYBACK_DEVICE_MISMATCH' } },
    });
    prisma.streamingSession.findUnique.mockResolvedValueOnce({ status: StreamingSessionStatus.ENDED });
    await expect(service.sessionKey(SESSION, token(SESSION, DEVICE), DEVICE)).rejects.toMatchObject({
      response: { details: { reason: 'SESSION_NOT_ACTIVE' } },
    });

    await expect(service.previewKey(ASSET, token('preview.user-7'))).resolves.toEqual(KEY);
    await expect(service.previewKey(ASSET, token(SESSION, DEVICE))).rejects.toMatchObject({
      response: { details: { reason: 'PLAYBACK_TOKEN_INVALID' } },
    });
  });

  it('answers 404 MEDIA_KEY_UNAVAILABLE when the key is missing', async () => {
    storage.read.mockImplementation((_key: string, visibility: string) =>
      visibility === 'private' ? Promise.reject(new Error('NoSuchKey')) : Buffer.from(MASTER),
    );
    await expect(service.sessionKey(SESSION, token(SESSION, DEVICE), DEVICE)).rejects.toMatchObject({
      response: { details: { reason: 'MEDIA_KEY_UNAVAILABLE' } },
    });
  });
});
