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
import { PlaylistOrigin, type PlayableAsset } from './playlist-origin';
import { isHlsPlaylist, type PlaylistUri } from './playlist-rewrite';

/** Who a playlist is rendered for: the token's key, the asset, the plan ceiling and the API route it lives under. */
interface PlaylistGrant {
  key: string;
  asset: PlayableAsset;
  maxQuality: string;
  ceiling: number;
  route: string;
}

/**
 * Phase 2: signed playback URLs plus server-side rendition filtering.
 *
 * Token: `?s=<key>&exp=<unix>&sig=HMAC(secret, key|assetId|exp)`. The key is a member's session id, or
 * `preview.<userId>` for staff watching a delivered version in the back office. The signature binds the key
 * and the asset, so one token opens the master, the variant playlists, every segment and the subtitles of
 * that asset until `exp`. The edge Worker verifies the same token before the R2 bucket is touched; the API
 * re-checks the session row on the member playlist endpoints (cheap text responses, not segments).
 *
 * P2-2: `exp` is short (default 1h) and every playlist response re-signs its child
 * URLs, so an active viewer slides forward while a leaked link dies within the TTL.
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
  masterUrl(sessionId: string, asset: { id: string; streamUrl: string; isSelfHosted: boolean }): string {
    if (!asset.isSelfHosted || !this.enabled() || !isHlsPlaylist(asset.streamUrl)) return asset.streamUrl;
    const { exp, sig } = this.sign(sessionId, asset.id);
    return `${this.config.apiPublicUrl}/api/playback/s/${sessionId}/master.m3u8?s=${sessionId}&exp=${exp}&sig=${sig}`;
  }

  /**
   * A file of the asset's own folder (a subtitle) as a signed CDN URL, since the Worker serves nothing under
   * `public/hls/<asset>/` without a token. Files elsewhere, or with signing off, are handed back unchanged.
   */
  fileUrl(sessionId: string, asset: { id: string; isSelfHosted: boolean }, url: string): string {
    if (!asset.isSelfHosted || !this.enabled()) return url;
    let pathname: string;
    try {
      pathname = new URL(url).pathname;
    } catch {
      return url;
    }
    const folder = `/public/hls/${asset.id}/`;
    const at = pathname.indexOf(folder);
    if (at < 0) return url;
    const { exp, sig } = this.sign(sessionId, asset.id);
    return `${this.config.cdn.baseUrl}${pathname.slice(at)}?s=${sessionId}&exp=${exp}&sig=${sig}`;
  }

  sign(key: string, assetId: string): { exp: number; sig: string } {
    const secret = this.config.playback.urlSecret;
    if (!secret) {
      throw new UnprocessableEntityException({
        message: 'Signed playback is not configured',
        details: { reason: 'PLAYBACK_SIGNING_DISABLED' },
      });
    }
    const exp = Math.floor(Date.now() / 1000) + this.config.playback.urlTtlSeconds;
    return { exp, sig: playbackSignature(secret, key, assetId, exp) };
  }

  /** Master playlist with only renditions at or below the caller's ceiling. */
  async masterPlaylist(sessionId: string, token: PlaybackToken): Promise<{ text: string; maxQuality: string }> {
    const grant = await this.sessionGrant(sessionId, token);
    return { text: await this.renderMaster(grant), maxQuality: grant.maxQuality };
  }

  /** Variant playlist with every segment rewritten to an absolute signed CDN URL. */
  async variantPlaylist(sessionId: string, quality: string, token: PlaybackToken): Promise<string> {
    return this.renderVariant(await this.sessionGrant(sessionId, token), quality);
  }

  /** Back-office preview of a delivered version: every rendition, no session row (staff hold a preview token). */
  async previewMasterPlaylist(assetId: string, token: PlaybackToken): Promise<string> {
    return this.renderMaster(await this.previewGrant(assetId, token));
  }

  async previewVariantPlaylist(assetId: string, quality: string, token: PlaybackToken): Promise<string> {
    return this.renderVariant(await this.previewGrant(assetId, token), quality);
  }

  private async renderMaster(grant: PlaylistGrant): Promise<string> {
    const variants = await this.origin.master(grant.asset, grant.ceiling);
    if (variants.length === 0) {
      throw new ForbiddenException({
        message: 'No rendition is allowed for this plan',
        details: { reason: 'QUALITY_NOT_ALLOWED', maxQuality: grant.maxQuality },
      });
    }
    // Sliding expiry: the incoming token only gates this request; children get a fresh one.
    const signed = { sessionId: grant.key, ...this.sign(grant.key, grant.asset.id) };
    const lines = ['#EXTM3U'];
    for (const variant of variants) {
      // Variants go through the API so each serve re-checks the grant and re-signs segments.
      lines.push(variant.tag, this.variantUrl(grant.route, variant.folder, signed));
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
    // Sliding expiry: segments are re-signed on every media-playlist load.
    const signed = { sessionId: grant.key, ...this.sign(grant.key, grant.asset.id) };
    return lines
      .map((line) => {
        switch (line.kind) {
          case 'raw':
            return line.line;
          case 'segment':
            return this.cdnUrl(grant.asset.id, line.uri, signed);
          case 'tag':
            return `${line.prefix}${this.cdnUrl(grant.asset.id, line.uri, signed)}${line.suffix}`;
        }
      })
      .join('\n');
  }

  private async sessionGrant(sessionId: string, token: PlaybackToken): Promise<PlaylistGrant> {
    if (token.sessionId !== sessionId) {
      throw new BadRequestException({
        message: 'The token does not belong to this session',
        details: { reason: 'PLAYBACK_TOKEN_INVALID' },
      });
    }
    const session = await this.prisma.streamingSession.findUnique({
      where: { id: sessionId },
      select: { status: true, mediaAssetId: true, maxQuality: true },
    });
    if (!session || session.status !== StreamingSessionStatus.ACTIVE) {
      throw new ForbiddenException({
        message: 'The streaming session is no longer active',
        details: { reason: 'SESSION_NOT_ACTIVE' },
      });
    }
    const asset = await this.playableAsset(session.mediaAssetId);
    assertPlaybackToken(token, asset.id, this.config.playback.urlSecret);
    const maxQuality = session.maxQuality ?? DEFAULT_MAX_QUALITY;
    return {
      key: sessionId,
      asset,
      maxQuality,
      ceiling: qualityCeiling(maxQuality),
      route: `/api/playback/s/${sessionId}`,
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
      asset,
      maxQuality: 'ALL',
      ceiling: Number.MAX_SAFE_INTEGER,
      route: `/api/playback/preview/${asset.id}`,
    };
  }

  private async playableAsset(mediaAssetId: string): Promise<PlayableAsset> {
    const asset = await this.prisma.mediaAsset.findUnique({
      where: { id: mediaAssetId },
      select: { id: true, streamUrl: true, isSelfHosted: true },
    });
    if (!asset?.streamUrl || !asset.isSelfHosted) {
      throw new NotFoundException({
        message: 'The episode has no playable stream',
        details: { reason: 'MEDIA_NOT_READY' },
      });
    }
    return { id: asset.id, streamUrl: asset.streamUrl };
  }

  /** API-issued variant URL: its response is where segment URLs receive a fresh expiry. */
  private variantUrl(route: string, quality: string, token: PlaybackToken): string {
    return `${this.config.apiPublicUrl}${route}/renditions/${quality}/index.m3u8?s=${token.sessionId}&exp=${token.exp}&sig=${token.sig}`;
  }

  private cdnUrl(assetId: string, uri: PlaylistUri, token: PlaybackToken): string {
    // CDN_BASE_URL when the playback Worker fronts the bucket, the storage origin otherwise,
    // so a local demo keeps serving the same signed paths straight from the API's /media mount.
    const base = this.config.cdn.baseUrl;
    // Keep the playlist's own query; ours joins it instead of starting a second one.
    const separator = uri.search ? '&' : '?';
    return `${base}/public/hls/${assetId}/${uri.path}${uri.search}${separator}s=${token.sessionId}&exp=${token.exp}&sig=${token.sig}`;
  }
}
