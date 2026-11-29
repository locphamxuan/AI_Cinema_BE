import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { downloadTo } from 'src/common/security/safe-url';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { MediaProcessor } from 'src/infrastructure/media/media-processor';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { contentTypeOf, ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { inParallel } from 'src/modules/production/media-ingest/pipeline/media-pipeline.service';

const UPLOAD_PARALLELISM = 8;
const MASTER = 'master.m3u8';

export interface ConvertOptions {
  /** Without it the run only lists what it would convert. */
  apply: boolean;
  /** At most this many episodes in one run. */
  limit?: number;
}

export interface ConvertReport {
  found: number;
  converted: string[];
  failed: { id: string; error: string }[];
}

/**
 * Moves the episodes still played as a progressive MP4 (straight from the bucket's public r2.dev URL, outside the
 * signed CDN) to self-hosted HLS under `public/hls/<assetId>/`, the layout the playback-cdn Worker serves. Only the
 * stream of the asset changes: the episode keeps its status, review, label, compliance and publications. Each asset
 * is committed on its own, so a run that stops halfway can simply be started again.
 */
@Injectable()
export class Mp4ToHlsService {
  private readonly logger = new Logger(Mp4ToHlsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
    private readonly processor: MediaProcessor,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Ready assets whose stream is an MP4 file, oldest first. */
  pending(limit?: number) {
    return this.prisma.mediaAsset.findMany({
      where: { ingestStatus: 'READY', streamUrl: { endsWith: '.mp4', mode: 'insensitive' } },
      select: { id: true, streamUrl: true },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
  }

  async run({ apply, limit }: ConvertOptions): Promise<ConvertReport> {
    const assets = await this.pending(limit);
    const report: ConvertReport = { found: assets.length, converted: [], failed: [] };
    if (!apply) return report;
    for (const [index, asset] of assets.entries()) {
      this.logger.log(`${index + 1}/${assets.length} ${asset.id}`);
      try {
        await this.convert(asset.id, asset.streamUrl!);
        report.converted.push(asset.id);
      } catch (error) {
        report.failed.push({ id: asset.id, error: (error as Error).message });
        this.logger.error(`${asset.id}: ${(error as Error).message}`);
      }
    }
    return report;
  }

  /** Downloads the MP4, transcodes it to the platform's HLS ladder, uploads it and points the asset at it. */
  async convert(assetId: string, mp4Url: string): Promise<void> {
    const workDir = await mkdtemp(path.join(tmpdir(), 'aicinema-mp4-hls-'));
    try {
      const source = path.join(workDir, 'source.mp4');
      const policy = { allowPrivate: this.config.media.allowPrivateUrls };
      await downloadTo(mp4Url, source, policy, this.config.media.maxDownloadBytes);
      const probed = await this.processor.probe(source);
      const hls = await this.processor.transcode(source, path.join(workDir, 'hls'), probed);
      await this.upload(assetId, hls.outputDir);
      await this.prisma.mediaAsset.update({
        where: { id: assetId },
        data: {
          streamUrl: this.storage.publicUrl(`hls/${assetId}/${MASTER}`),
          isSelfHosted: true,
          qualities: hls.qualities,
          durationSeconds: probed.durationSeconds,
        },
      });
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  /** Segments first, rendition playlists next, the master last: no playlist ever names a missing file. */
  private async upload(assetId: string, outputDir: string): Promise<void> {
    const entries = await readdir(outputDir, { withFileTypes: true, recursive: true });
    const files = entries.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
    const put = (file: string) => {
      const relative = path.relative(outputDir, file).split(path.sep).join('/');
      return this.storage.putFile(`hls/${assetId}/${relative}`, file, contentTypeOf(file), 'public');
    };
    const isPlaylist = (file: string) => file.endsWith('.m3u8');
    await inParallel(
      files.filter((f) => !isPlaylist(f)),
      UPLOAD_PARALLELISM,
      put,
    );
    await inParallel(
      files.filter((f) => isPlaylist(f) && !f.endsWith(MASTER)),
      UPLOAD_PARALLELISM,
      put,
    );
    await inParallel(
      files.filter((f) => f.endsWith(MASTER)),
      1,
      put,
    );
  }
}
