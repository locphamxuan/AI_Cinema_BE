import { Injectable } from '@nestjs/common';
import * as path from 'node:path/posix';
import {
  encryptSegment,
  hlsKeyStorageKey,
  isEncryptedPlaylist,
  newHlsKey,
  planEncryptedPlaylist,
} from 'src/common/hls/hls-encryption';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { removeQuietly } from 'src/infrastructure/storage/remove-quietly';

/** Prefix of an encrypted segment's new name, so a plain copy is never overwritten in place. */
const ENCRYPTED_PREFIX = 'enc_';
const SEGMENT_PARALLELISM = 8;

export interface EncryptReport {
  found: number;
  encrypted: string[];
  skipped: string[];
  failed: { id: string; reason: string }[];
}

/** Rendition folders a master names: `720p/index.m3u8` → `720p`. */
export function renditionFolders(master: string): string[] {
  return master
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((uri) => path.dirname(uri.split('?')[0]))
    .filter((folder) => folder && folder !== '.' && !folder.startsWith('..') && !folder.includes('//'));
}

/**
 * Encrypts the episodes delivered before AES-128 (RFC 8216 §5.2) in place on the bucket. Per asset: the key goes to
 * private storage first (or is reused when a run broke off), each segment is written encrypted under a new name,
 * the rendition playlist then switches to those names with the key tag, and only then is the plain segment removed.
 * A rendition already encrypted is left alone, so the command can be run again.
 */
@Injectable()
export class EncryptHlsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
  ) {}

  async run(options: { apply: boolean; limit?: number }): Promise<EncryptReport> {
    const assets = await this.prisma.mediaAsset.findMany({
      where: { isSelfHosted: true, streamUrl: { endsWith: 'master.m3u8' } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    const report: EncryptReport = { found: 0, encrypted: [], skipped: [], failed: [] };
    for (const { id } of assets) {
      if (options.limit !== undefined && report.encrypted.length >= options.limit) break;
      try {
        const pending = await this.pendingRenditions(id);
        if (!pending.length) {
          report.skipped.push(id);
          continue;
        }
        report.found += 1;
        if (!options.apply) continue;
        const key = await this.keyOf(id);
        for (const rendition of pending) await this.encryptRendition(id, rendition, key);
        report.encrypted.push(id);
      } catch (error) {
        report.failed.push({ id, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    return report;
  }

  /** The rendition playlists of an asset still in the clear, with their text. */
  private async pendingRenditions(assetId: string): Promise<{ folder: string; text: string }[]> {
    const master = (await this.storage.read(`hls/${assetId}/master.m3u8`, 'public')).toString('utf8');
    const pending: { folder: string; text: string }[] = [];
    for (const folder of renditionFolders(master)) {
      const text = (await this.storage.read(`hls/${assetId}/${folder}/index.m3u8`, 'public')).toString('utf8');
      if (!isEncryptedPlaylist(text)) pending.push({ folder, text });
    }
    return pending;
  }

  /** The asset's stored key, or a new one stored before any segment is touched. */
  private async keyOf(assetId: string): Promise<Buffer> {
    const storageKey = hlsKeyStorageKey(assetId);
    if (await this.storage.stat(storageKey, 'private')) return this.storage.read(storageKey, 'private');
    const key = newHlsKey();
    await this.storage.putBuffer(storageKey, key, 'application/octet-stream', 'private');
    return key;
  }

  private async encryptRendition(assetId: string, rendition: { folder: string; text: string }, key: Buffer) {
    const base = `hls/${assetId}/${rendition.folder}`;
    const plan = planEncryptedPlaylist(rendition.text, (uri) =>
      path.join(path.dirname(uri), `${ENCRYPTED_PREFIX}${path.basename(uri)}`),
    );
    for (let i = 0; i < plan.segments.length; i += SEGMENT_PARALLELISM) {
      await Promise.all(
        plan.segments.slice(i, i + SEGMENT_PARALLELISM).map(async (segment) => {
          const plain = await this.storage.read(`${base}/${segment.uri}`, 'public');
          const encrypted = encryptSegment(plain, key, segment.sequence);
          await this.storage.putBuffer(`${base}/${segment.target}`, encrypted, 'video/mp2t', 'public');
        }),
      );
    }
    await this.storage.putBuffer(
      `${base}/index.m3u8`,
      Buffer.from(plan.text),
      'application/vnd.apple.mpegurl',
      'public',
    );
    for (const segment of plan.segments) {
      await removeQuietly(this.storage, `${base}/${segment.uri}`, 'public');
    }
  }
}
