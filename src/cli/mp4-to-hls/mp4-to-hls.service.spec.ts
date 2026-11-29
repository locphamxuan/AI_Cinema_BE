import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import type { AppConfig } from 'src/config/app-config';
import type { MediaProcessor } from 'src/infrastructure/media/media-processor';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { Mp4ToHlsService } from './mp4-to-hls.service';

const downloadTo = jest.fn<Promise<number>, unknown[]>();
jest.mock('src/common/security/safe-url', () => ({
  downloadTo: (...args: unknown[]): Promise<number> => downloadTo(...args),
}));

describe('Mp4ToHlsService', () => {
  const prisma = { mediaAsset: { findMany: jest.fn(), update: jest.fn() } };
  const storage = {
    putFile: jest.fn<Promise<void>, [string, ...unknown[]]>(),
    publicUrl: jest.fn((key: string) => `https://cdn.example/public/${key}`),
  };
  const processor = {
    probe: jest.fn().mockResolvedValue({ durationSeconds: 61 }),
    transcode: jest.fn(async (_input: string, outputDir: string) => {
      await mkdir(path.join(outputDir, '720p'), { recursive: true });
      await writeFile(path.join(outputDir, '720p', 'seg_000.ts'), 'x');
      await writeFile(path.join(outputDir, '720p', 'index.m3u8'), '#EXTM3U');
      await writeFile(path.join(outputDir, 'master.m3u8'), '#EXTM3U');
      return { outputDir, qualities: ['720p'] };
    }),
  };
  const config = { media: { allowPrivateUrls: false, maxDownloadBytes: 1024 } } as AppConfig;
  const service = new Mp4ToHlsService(
    prisma as unknown as PrismaService,
    storage as unknown as ObjectStorage,
    processor as unknown as MediaProcessor,
    config,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.mediaAsset.findMany.mockResolvedValue([{ id: 'a1', streamUrl: 'https://pub.r2.dev/ai-film/ep1.mp4' }]);
  });

  it('only lists the MP4 episodes without --apply', async () => {
    await expect(service.run({ apply: false })).resolves.toEqual({ found: 1, converted: [], failed: [] });
    expect(prisma.mediaAsset.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { ingestStatus: 'READY', streamUrl: { endsWith: '.mp4', mode: 'insensitive' } },
      }),
    );
    expect(downloadTo).not.toHaveBeenCalled();
  });

  it('uploads segments, then rendition playlists, then the master, and points only the stream at the HLS', async () => {
    await expect(service.run({ apply: true })).resolves.toMatchObject({ converted: ['a1'], failed: [] });
    expect(downloadTo).toHaveBeenCalledWith(
      'https://pub.r2.dev/ai-film/ep1.mp4',
      expect.any(String),
      { allowPrivate: false },
      1024,
    );
    expect(storage.putFile.mock.calls.map(([key]): string => key)).toEqual([
      'hls/a1/720p/seg_000.ts',
      'hls/a1/720p/index.m3u8',
      'hls/a1/master.m3u8',
    ]);
    expect(prisma.mediaAsset.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: {
        streamUrl: 'https://cdn.example/public/hls/a1/master.m3u8',
        isSelfHosted: true,
        qualities: ['720p'],
        durationSeconds: 61,
      },
    });
  });

  it('reports a failed episode and keeps its MP4 stream', async () => {
    downloadTo.mockRejectedValueOnce(new Error('404'));
    await expect(service.run({ apply: true })).resolves.toEqual({
      found: 1,
      converted: [],
      failed: [{ id: 'a1', error: '404' }],
    });
    expect(prisma.mediaAsset.update).not.toHaveBeenCalled();
  });
});
