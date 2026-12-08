import type { AppConfig } from 'src/config/app-config';
import { playbackSignature, previewKeyOf } from './playback-token';
import { isHlsPlaylist } from './playlist-rewrite';

type PreviewConfig = Pick<AppConfig, 'apiPublicUrl' | 'playback'>;

/**
 * The URL a back-office player (Content Manager, Reviewer) opens for a delivered version. A self-hosted HLS
 * version sits behind the playback Worker, so staff get a signed `preview.<userId>` master on the API that
 * lists every rendition; a studio's external link, an MP4 or a server with signing off keeps its own URL.
 */
export function previewMasterUrl(
  config: PreviewConfig,
  userId: string,
  asset: { id: string; streamUrl: string | null; isSelfHosted: boolean },
): string | null {
  const secret = config.playback.urlSecret;
  if (!asset.streamUrl || !asset.isSelfHosted || !secret || !isHlsPlaylist(asset.streamUrl)) return asset.streamUrl;
  const key = previewKeyOf(userId);
  const exp = Math.floor(Date.now() / 1000) + config.playback.urlTtlSeconds;
  const sig = playbackSignature(secret, key, asset.id, exp);
  return `${config.apiPublicUrl}/api/playback/preview/${asset.id}/master.m3u8?s=${key}&exp=${exp}&sig=${sig}`;
}

/** Swaps `streamUrl` for the preview URL on each version handed to the back office. */
export function withPreviewUrls<T extends { id: string; streamUrl: string | null; isSelfHosted: boolean }>(
  config: PreviewConfig,
  userId: string,
  assets: T[],
): T[] {
  return assets.map((asset) => ({ ...asset, streamUrl: previewMasterUrl(config, userId, asset) }));
}
