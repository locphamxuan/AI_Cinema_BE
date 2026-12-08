import { createHmac } from 'node:crypto';
import type { AppConfig } from 'src/config/app-config';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { PlaybackUrlService } from './playback-url.service';
import { isPreviewKey, previewKeyOf } from './playback-token';
import { previewMasterUrl, withPreviewUrls } from './preview-url';

const SECRET = 'test-secret';
const ASSET_ID = 'asset-1';
const STAFF = 'user-7';

const config = {
  apiPublicUrl: 'https://api.example',
  cdn: { baseUrl: 'https://worker.example' },
  playback: { urlSecret: SECRET, urlTtlSeconds: 3600 },
} as unknown as AppConfig;

const MASTER = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
  '1080p/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360',
  '360p/index.m3u8',
].join('\n');
const VARIANT = ['#EXTM3U', '#EXTINF:4.0,', 'seg_000.ts', '#EXT-X-ENDLIST'].join('\n');
const STREAM = `https://pub.r2.dev/public/hls/${ASSET_ID}/master.m3u8`;

const tokenFor = (key: string, exp = 2000000000) => ({
  sessionId: key,
  exp,
  sig: createHmac('sha256', SECRET).update(`${key}|${ASSET_ID}|${exp}`).digest('hex'),
});

describe('back-office preview', () => {
  const prisma = { streamingSession: { findUnique: jest.fn() }, mediaAsset: { findUnique: jest.fn() } };
  const storage = { read: jest.fn() };
  let service: PlaybackUrlService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new PlaybackUrlService(prisma as unknown as PrismaService, storage as unknown as ObjectStorage, config);
    prisma.mediaAsset.findUnique.mockResolvedValue({ id: ASSET_ID, streamUrl: STREAM, isSelfHosted: true });
    storage.read.mockImplementation((key: string) => Buffer.from(key.endsWith('master.m3u8') ? MASTER : VARIANT));
  });

  it('keys preview tokens apart from session ids', () => {
    expect(previewKeyOf(STAFF)).toBe('preview.user-7');
    expect(isPreviewKey('preview.user-7')).toBe(true);
    expect(isPreviewKey('preview.')).toBe(false);
    expect(isPreviewKey('0b7f8a52-0000-4000-8000-000000000000')).toBe(false);
  });

  it('hands staff a signed API master for a self-hosted version and keeps other links', () => {
    const url = new URL(previewMasterUrl(config, STAFF, { id: ASSET_ID, streamUrl: STREAM, isSelfHosted: true })!);
    expect(`${url.origin}${url.pathname}`).toBe(`https://api.example/api/playback/preview/${ASSET_ID}/master.m3u8`);
    expect(url.searchParams.get('s')).toBe('preview.user-7');
    const exp = Number(url.searchParams.get('exp'));
    expect(url.searchParams.get('sig')).toBe(tokenFor('preview.user-7', exp).sig);

    const external = { id: ASSET_ID, streamUrl: 'https://studio.example/x.m3u8', isSelfHosted: false };
    const [kept] = withPreviewUrls(config, STAFF, [external]);
    expect(kept.streamUrl).toBe(external.streamUrl);
    const off = { ...config, playback: { urlTtlSeconds: 60 } } as unknown as AppConfig;
    expect(previewMasterUrl(off, STAFF, { id: ASSET_ID, streamUrl: STREAM, isSelfHosted: true })).toBe(STREAM);
  });

  it('lists every rendition to staff and signs segments with the preview key', async () => {
    const master = await service.previewMasterPlaylist(ASSET_ID, tokenFor('preview.user-7'));
    expect(master).toContain(
      `https://api.example/api/playback/preview/${ASSET_ID}/renditions/1080p/index.m3u8?s=preview.user-7`,
    );
    expect(master).toContain('/renditions/360p/');
    expect(prisma.streamingSession.findUnique).not.toHaveBeenCalled();

    const variant = await service.previewVariantPlaylist(ASSET_ID, '1080p', tokenFor('preview.user-7'));
    expect(variant).toContain(`https://worker.example/public/hls/${ASSET_ID}/1080p/seg_000.ts?s=preview.user-7&exp=`);
  });

  it('refuses a session token, a forged signature or an expired preview before reading the asset', async () => {
    await expect(service.previewMasterPlaylist(ASSET_ID, tokenFor('sess-1'))).rejects.toMatchObject({
      response: { details: { reason: 'PLAYBACK_TOKEN_INVALID' } },
    });
    const forged = { ...tokenFor('preview.user-7'), sig: '0'.repeat(64) };
    await expect(service.previewMasterPlaylist(ASSET_ID, forged)).rejects.toMatchObject({
      response: { details: { reason: 'PLAYBACK_TOKEN_INVALID' } },
    });
    await expect(service.previewMasterPlaylist(ASSET_ID, tokenFor('preview.user-7', 1000))).rejects.toMatchObject({
      response: { details: { reason: 'PLAYBACK_TOKEN_EXPIRED' } },
    });
    expect(prisma.mediaAsset.findUnique).not.toHaveBeenCalled();
  });

  it("signs a subtitle of the asset's own folder onto the Worker and leaves others alone", () => {
    const own = { id: ASSET_ID, isSelfHosted: true };
    const url = new URL(service.fileUrl('sess-1', own, `https://pub.r2.dev/public/hls/${ASSET_ID}/subtitles/vi.vtt`));
    expect(`${url.origin}${url.pathname}`).toBe(`https://worker.example/public/hls/${ASSET_ID}/subtitles/vi.vtt`);
    expect(url.searchParams.get('s')).toBe('sess-1');
    expect(url.searchParams.get('sig')).toMatch(/^[0-9a-f]{64}$/);

    const foreign = 'https://studio.example/subs/vi.vtt';
    expect(service.fileUrl('sess-1', own, foreign)).toBe(foreign);
    expect(service.fileUrl('sess-1', { ...own, isSelfHosted: false }, foreign)).toBe(foreign);
    expect(service.fileUrl('sess-1', own, 'not a url')).toBe('not a url');
  });
});
