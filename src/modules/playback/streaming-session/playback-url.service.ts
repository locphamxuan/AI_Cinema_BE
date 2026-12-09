import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { StreamingSessionStatus } from '@prisma/client';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { qualityRung } from 'src/common/hls/quality-ladder';
import { DEFAULT_MAX_QUALITY, qualityCeiling } from './playback-quality';
import { assertPlaybackToken, isPreviewKey, playbackSignature, type PlaybackToken } from './playback-token';
import { aiLabelSessionData, PLAYABLE_ASSET_SELECT, type LabelledAsset } from './ai-label-tags';
import { PlaylistOrigin } from './playlist-origin';
import { isHlsPlaylist, type PlaylistUri } from './playlist-rewrite';

/** Playing time assumed when the length is unknown, so the URLs inside a playlist outlive the episode. */
const UNKNOWN_LENGTH_SECONDS = 4 * 3600;

/** A signed query: key, expiry, signature, and the device it is bound to (empty for a staff preview). */
interface Signed extends PlaybackToken {
  deviceKey: string;
}

/** Who a playlist is rendered for: the token's key and device, the asset, the plan ceiling and its API route. */
interface PlaylistGrant {
  key: string;
  deviceKey: string;
  asset: LabelledAsset;
  maxQuality: string;
  ceiling: number;
  route: string;
  /** How long the URLs inside the playlists stay valid: the TTL plus the episode's length. */
  windowSeconds: number;
}

/**
 * Signed playback: rendition filtering, device-bound tokens and AES-128 keys.
 *
 * Token: `?s=<key>&exp=<unix>&sig=HMAC(secret, key|assetId|exp[|deviceKey])`. The key is a member's session id, or
 * `preview.<userId>` for staff previewing a delivered version. A member's token is bound to the device the session
 * was opened on: the API and the playback Worker verify it only with that device's X-Device-Id, so a copied URL is
 * refused anywhere else.
 *
 * Expiry: the master URL handed out by `POST /sessions` lives `PLAYBACK_URL_TTL_SECONDS` (default 5 minutes). The
 * URLs inside the playlists live for the episode's length on top, because players load a VOD playlist once. What
 * keeps a long-lived segment URL harmless is the AES-128 key: the key URL is served by the API only while the session
 * is ACTIVE, on the session's own device.
 */
@Injectable()
export class PlaybackUrlService {
  private readonly origin: PlaylistOrigin;

  constructor(
    private readonly prisma: PrismaService,
    storage: ObjectStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.origin = new PlaylistOrigin(storage);
  }

  enabled(): boolean {
    return Boolean(this.config.playback.urlSecret);
  }

  /**
   * Absolute master URL for `POST /sessions`; direct origin URL when signing is off, the asset is
   * external, or the stream is a progressive file (an MP4 has no `hls/<asset>/` playlists to sign).
   */
  masterUrl(
    sessionId: string,
    asset: { id: string; streamUrl: string; isSelfHosted: boolean },
    deviceKey = '',
  ): string {
    if (!asset.isSelfHosted || !this.enabled() || !isHlsPlaylist(asset.streamUrl)) return asset.streamUrl;
    const signed = this.sign(sessionId, asset.id, deviceKey);
    return `${this.config.apiPublicUrl}/api/playback/s/${sessionId}/master.m3u8${query(signed)}`;
  }

  /**
   * A file of the asset's own folder (a subtitle) as a signed CDN URL, since the Worker serves nothing under
   * `public/hls/<asset>/` without a token. Files elsewhere, or with signing off, are handed back unchanged.
   */
  fileUrl(
    sessionId: string,
    asset: { id: string; isSelfHosted: boolean; durationSeconds?: number | null },
    url: string,
    deviceKey = '',
  ): string {
    if (!asset.isSelfHosted || !this.enabled()) return url;
    let pathname: string;
    try {
      pathname = new URL(url).pathname;
    } catch {
      return url;
    }
    const at = pathname.indexOf(`/public/hls/${asset.id}/`);
    if (at < 0) return url;
    const signed = this.sign(sessionId, asset.id, deviceKey, this.windowOf(asset.durationSeconds));
    return `${this.config.cdn.baseUrl}${pathname.slice(at)}${query(signed)}`;
  }

  /** Signs `key` for `assetId`, valid `seconds` (the TTL by default), bound to `deviceKey` when one is given. */
  sign(key: string, assetId: string, deviceKey = '', seconds = this.config.playback.urlTtlSeconds): Signed {
    const secret = this.config.playback.urlSecret;
    if (!secret) {
      throw new UnprocessableEntityException({
        message: 'Signed playback is not configured',
        details: { reason: 'PLAYBACK_SIGNING_DISABLED' },
      });
    }
    const exp = Math.floor(Date.now() / 1000) + seconds;
    return { sessionId: key, exp, sig: playbackSignature(secret, key, assetId, exp, deviceKey), deviceKey };
  }

  /** Master playlist with only renditions at or below the caller's ceiling. */
  async masterPlaylist(
    sessionId: string,
    token: PlaybackToken,
    device?: string,
  ): Promise<{ text: string; maxQuality: string }> {
    const grant = await this.sessionGrant(sessionId, token, device);
    return { text: await this.renderMaster(grant), maxQuality: grant.maxQuality };
  }

  /** Variant playlist with every segment rewritten to an absolute signed CDN URL. */
  async variantPlaylist(sessionId: string, quality: string, token: PlaybackToken, device?: string): Promise<string> {
    return this.renderVariant(await this.sessionGrant(sessionId, token, device), quality);
  }

  /** The AES-128 key, only to the session's own device while the session is ACTIVE. */
  async sessionKey(sessionId: string, token: PlaybackToken, device?: string): Promise<Buffer> {
    const grant = await this.sessionGrant(sessionId, token, device);
    return this.origin.key(grant.asset.id);
  }

  /** Back-office preview of a delivered version: every rendition, no session row (staff hold a preview token). */
  async previewMasterPlaylist(assetId: string, token: PlaybackToken): Promise<string> {
    return this.renderMaster(await this.previewGrant(assetId, token));
  }

  async previewVariantPlaylist(assetId: string, quality: string, token: PlaybackToken): Promise<string> {
    return this.renderVariant(await this.previewGrant(assetId, token), quality);
  }

  async previewKey(assetId: string, token: PlaybackToken): Promise<Buffer> {
    return this.origin.key((await this.previewGrant(assetId, token)).asset.id);
  }

  private windowOf(durationSeconds: number | null | undefined): number {
    return this.config.playback.urlTtlSeconds + (durationSeconds ?? UNKNOWN_LENGTH_SECONDS);
  }

  private async renderMaster(grant: PlaylistGrant): Promise<string> {
    const variants = await this.origin.master(grant.asset, grant.ceiling);
    if (variants.length === 0) {
      throw new ForbiddenException({
        message: 'No rendition is allowed for this plan',
        details: { reason: 'QUALITY_NOT_ALLOWED', maxQuality: grant.maxQuality },
      });
    }
    // A player may switch rendition late in the episode, so variant URLs get the whole window.
    const signed = this.sign(grant.key, grant.asset.id, grant.deviceKey, grant.windowSeconds);
    // The AI label travels inside the stream as metadata, next to the overlay the player draws (BR-10).
    const lines = ['#EXTM3U', ...aiLabelSessionData(grant.asset.aiLabel)];
    for (const variant of variants) {
      lines.push(
        variant.tag,
        `${this.config.apiPublicUrl}${grant.route}/renditions/${variant.folder}/index.m3u8${query(signed)}`,
      );
    }
    return lines.join('\n');
  }

  private async renderVariant(grant: PlaylistGrant, quality: string): Promise<string> {
    const rung = qualityRung(quality);
    if (!rung || rung.height > grant.ceiling) {
      throw new ForbiddenException({
        message: 'This rendition is not allowed for this plan',
        details: { reason: 'QUALITY_NOT_ALLOWED', maxQuality: grant.maxQuality },
      });
    }
    const lines = await this.origin.variant(grant.asset, rung.name);
    // A VOD playlist is read once: its segments and key stay valid for the whole episode.
    const signed = this.sign(grant.key, grant.asset.id, grant.deviceKey, grant.windowSeconds);
    const keyUrl = `${this.config.apiPublicUrl}${grant.route}/key${query(signed)}`;
    return lines
      .map((line) => {
        switch (line.kind) {
          case 'raw':
            return line.line;
          case 'segment':
            return this.cdnUrl(grant.asset.id, line.uri, signed);
          case 'tag':
            return `${line.prefix}${this.cdnUrl(grant.asset.id, line.uri, signed)}${line.suffix}`;
          case 'key':
            return `${line.prefix}${keyUrl}${line.suffix}`;
        }
      })
      .join('\n');
  }

  private async sessionGrant(sessionId: string, token: PlaybackToken, device?: string): Promise<PlaylistGrant> {
    if (token.sessionId !== sessionId) {
      throw new BadRequestException({
        message: 'The token does not belong to this session',
        details: { reason: 'PLAYBACK_TOKEN_INVALID' },
      });
    }
    const session = await this.prisma.streamingSession.findUnique({
      where: { id: sessionId },
      select: {
        status: true,
        mediaAssetId: true,
        maxQuality: true,
        durationSeconds: true,
        device: { select: { deviceKey: true } },
      },
    });
    if (!session || session.status !== StreamingSessionStatus.ACTIVE) {
      throw new ForbiddenException({
        message: 'The streaming session is no longer active',
        details: { reason: 'SESSION_NOT_ACTIVE' },
      });
    }
    // The URL carries the token, so only the device the session was opened on may use it.
    const deviceKey = session.device?.deviceKey ?? '';
    if (deviceKey && device !== deviceKey) {
      throw new ForbiddenException({
        message: 'This stream belongs to another device',
        details: { reason: 'PLAYBACK_DEVICE_MISMATCH' },
      });
    }
    const asset = await this.playableAsset(session.mediaAssetId);
    assertPlaybackToken(token, asset.id, this.config.playback.urlSecret, deviceKey);
    const maxQuality = session.maxQuality ?? DEFAULT_MAX_QUALITY;
    return {
      key: sessionId,
      deviceKey,
      asset,
      maxQuality,
      ceiling: qualityCeiling(maxQuality),
      route: `/api/playback/s/${sessionId}`,
      windowSeconds: this.windowOf(session.durationSeconds),
    };
  }

  private async previewGrant(assetId: string, token: PlaybackToken): Promise<PlaylistGrant> {
    // A member's session token never opens the preview route, and a preview token never opens a session.
    if (!isPreviewKey(token.sessionId)) {
      throw new ForbiddenException({
        message: 'The token is not a preview token',
        details: { reason: 'PLAYBACK_TOKEN_INVALID' },
      });
    }
    // Signature first: an unsigned caller learns nothing about which assets exist.
    assertPlaybackToken(token, assetId, this.config.playback.urlSecret);
    const asset = await this.playableAsset(assetId);
    return {
      key: token.sessionId,
      deviceKey: '',
      asset,
      maxQuality: 'ALL',
      ceiling: Number.MAX_SAFE_INTEGER,
      route: `/api/playback/preview/${asset.id}`,
      windowSeconds: this.windowOf(asset.durationSeconds),
    };
  }

  private async playableAsset(mediaAssetId: string): Promise<LabelledAsset> {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id: mediaAssetId },
      select: PLAYABLE_ASSET_SELECT,
    });
    if (!asset?.streamUrl || !asset.isSelfHosted) {
      throw new NotFoundException({
        message: 'The episode has no playable stream',
        details: { reason: 'MEDIA_NOT_READY' },
      });
    }
    const { id, streamUrl, durationSeconds, aiContentLabel } = asset;
    return { id, streamUrl, durationSeconds: durationSeconds ?? null, aiLabel: aiContentLabel };
  }

  private cdnUrl(assetId: string, uri: PlaylistUri, signed: Signed): string {
    // CDN_BASE_URL when the playback Worker fronts the bucket, the storage origin otherwise,
    // so a local demo keeps serving the same signed paths straight from the API's /media mount.
    const base = this.config.cdn.baseUrl;
    // Keep the playlist's own query; ours joins it instead of starting a second one.
    const signedQuery = query(signed).slice(1);
    return `${base}/public/hls/${assetId}/${uri.path}${uri.search}${uri.search ? '&' : '?'}${signedQuery}`;
  }
}

function query(signed: PlaybackToken): string {
  return `?s=${signed.sessionId}&exp=${signed.exp}&sig=${signed.sig}`;
}
