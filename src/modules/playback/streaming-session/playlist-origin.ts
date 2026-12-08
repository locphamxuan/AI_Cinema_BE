import { BadGatewayException, Logger, NotFoundException } from '@nestjs/common';
import { hlsKeyStorageKey } from 'src/common/hls/hls-encryption';
import type { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { selectVariants, variantLines, type MasterVariant, type VariantLine } from './playlist-rewrite';

/**
 * P2-1: ABR switches re-read the same origin playlist on every rendition change. Cache the
 * parsed/rewritten shape for a few seconds — the token and session are still checked on every
 * request and the signed query is rebuilt per request, so one viewer's token never leaks to another.
 */
const PLAYLIST_CACHE_TTL_MS = 15_000;
const PLAYLIST_CACHE_MAX_ENTRIES = 500;

export interface PlayableAsset {
  id: string;
  streamUrl: string;
}

/** Reads an asset's HLS playlists from the bucket, parsed and cached; signing is left to the caller. */
export class PlaylistOrigin {
  private readonly logger = new Logger(PlaylistOrigin.name);
  private readonly cache = new Map<string, { expiresAt: number; value: Promise<unknown> }>();

  constructor(private readonly storage: ObjectStorage) {}

  /** The master's variants at or below `ceiling` pixels, read once per (asset, ceiling). */
  master(asset: PlayableAsset, ceiling: number): Promise<MasterVariant[]> {
    return this.cached(`master:${asset.id}:${ceiling}`, async () => {
      const key = `hls/${asset.id}/master.m3u8`;
      const raw = await this.readText(key, asset.streamUrl);
      try {
        return selectVariants(raw, asset.streamUrl, ceiling);
      } catch (error) {
        // P2-6: a corrupt playlist is an origin/transcode fault, not a bad request and not a 500.
        return this.invalidPlaylist(key, 'The master playlist is invalid', error);
      }
    });
  }

  /** One rendition's lines, ready for per-request signing, read once per (asset, rendition). */
  variant(asset: PlayableAsset, folder: string): Promise<VariantLine[]> {
    return this.cached(`variant:${asset.id}:${folder}`, async () => {
      const key = `hls/${asset.id}/${folder}/index.m3u8`;
      const raw = await this.readText(key, asset.streamUrl);
      try {
        return variantLines(raw, folder, asset.streamUrl);
      } catch (error) {
        return this.invalidPlaylist(key, 'The rendition playlist is invalid', error);
      }
    });
  }

  /** The asset's AES-128 key from private storage; never cached, never public. */
  async key(assetId: string): Promise<Buffer> {
    try {
      return await this.storage.read(hlsKeyStorageKey(assetId), 'private');
    } catch (error) {
      this.logger.error(`Failed to read the HLS key of ${assetId}: ${describeError(error)}`);
      throw new NotFoundException({
        message: 'The episode key is not available',
        details: { reason: 'MEDIA_KEY_UNAVAILABLE' },
      });
    }
  }

  /**
   * Short-lived cache. In-flight reads share one promise so a burst of ABR switches does not
   * stampede the origin; failures are evicted so the next request retries.
   */
  private cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > now) return hit.value as Promise<T>;
    const value = load();
    this.cache.set(key, { expiresAt: now + PLAYLIST_CACHE_TTL_MS, value });
    void value.catch(() => {
      if (this.cache.get(key)?.value === value) this.cache.delete(key);
    });
    this.prune(now);
    return value;
  }

  private prune(now: number): void {
    if (this.cache.size <= PLAYLIST_CACHE_MAX_ENTRIES) return;
    for (const [key, entry] of this.cache) {
      if (entry.expiresAt <= now) this.cache.delete(key);
    }
    // Still full of fresh entries: drop the oldest insertions so memory stays bounded.
    const overflow = this.cache.size - PLAYLIST_CACHE_MAX_ENTRIES;
    let removed = 0;
    for (const key of this.cache.keys()) {
      if (removed === overflow) break;
      this.cache.delete(key);
      removed++;
    }
  }

  /** Logs a playlist parse failure and answers 502: the object exists but cannot be played. */
  private invalidPlaylist(key: string, message: string, error: unknown): never {
    this.logger.error(
      `Invalid playlist ${key}: ${describeError(error)}`,
      error instanceof Error ? error.stack : undefined,
    );
    throw new BadGatewayException({ message, details: { reason: 'MEDIA_PLAYLIST_INVALID' } });
  }

  private async readText(key: string, streamUrl: string): Promise<string> {
    try {
      return (await this.storage.read(key, 'public')).toString('utf8');
    } catch (error) {
      // P2-5: keep the origin failure visible. A wrong bucket, revoked credentials or a timeout
      // is not "media not ready", and mapping it to 404 without this line leaves ops blind.
      this.logger.error(
        `Failed to read playlist ${key} from origin: ${describeError(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new NotFoundException({
        message: 'The playlist is not ready yet',
        details: { reason: 'MEDIA_NOT_READY', streamUrl },
      });
    }
  }
}

/** Error name plus the S3 error code / HTTP status when present, so logs separate 404, 403/5xx and bad playlists. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { code, $metadata } = error as { code?: unknown; $metadata?: { httpStatusCode?: unknown } };
  const parts = [error.name];
  if (typeof code === 'string' || typeof code === 'number') parts.push(`code=${code}`);
  if (typeof $metadata?.httpStatusCode === 'number') parts.push(`http=${$metadata.httpStatusCode}`);
  return `${parts.join(' ')}: ${error.message}`;
}
