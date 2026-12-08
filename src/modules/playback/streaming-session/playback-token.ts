import { BadRequestException, ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface PlaybackToken {
  sessionId: string;
  exp: number;
  sig: string;
}

/** Prefix of the token key staff get for a back-office preview (`preview.<userId>`); session keys are UUIDs. */
const PREVIEW_KEY_PREFIX = 'preview.';

export function previewKeyOf(userId: string): string {
  return `${PREVIEW_KEY_PREFIX}${userId}`;
}

export function isPreviewKey(key: string | undefined): boolean {
  return typeof key === 'string' && key.startsWith(PREVIEW_KEY_PREFIX) && key.length > PREVIEW_KEY_PREFIX.length;
}

/**
 * HMAC over `key|assetId|exp`, plus `|deviceKey` when the token belongs to a member's device. A device-bound token
 * only verifies when the request carries that device's X-Device-Id, so a copied URL is refused anywhere else.
 */
export function playbackSignature(secret: string, key: string, assetId: string, exp: number, deviceKey = ''): string {
  const message = deviceKey ? `${key}|${assetId}|${exp}|${deviceKey}` : `${key}|${assetId}|${exp}`;
  return createHmac('sha256', secret).update(message).digest('hex');
}

/**
 * Refuses a token that is malformed, expired or not signed for this key and asset, and, for a device-bound token,
 * this device (`deviceKey` is the device the session was opened on, empty for a staff preview).
 */
export function assertPlaybackToken(
  token: PlaybackToken,
  assetId: string,
  secret: string | undefined,
  deviceKey = '',
): void {
  if (!secret) {
    throw new UnprocessableEntityException({
      message: 'Signed playback is not configured',
      details: { reason: 'PLAYBACK_SIGNING_DISABLED' },
    });
  }
  if (!Number.isInteger(token.exp) || !/^[0-9a-f]{64}$/i.test(token.sig)) {
    throw new BadRequestException({
      message: 'The playback token is malformed',
      details: { reason: 'PLAYBACK_TOKEN_INVALID' },
    });
  }
  if (token.exp * 1000 <= Date.now()) {
    throw new ForbiddenException({
      message: 'The playback token has expired',
      details: { reason: 'PLAYBACK_TOKEN_EXPIRED' },
    });
  }
  const expected = playbackSignature(secret, token.sessionId, assetId, token.exp, deviceKey);
  if (
    expected.length !== token.sig.length ||
    !timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(token.sig.toLowerCase(), 'hex'))
  ) {
    throw new ForbiddenException({
      message: 'The playback token signature is invalid',
      details: { reason: 'PLAYBACK_TOKEN_INVALID' },
    });
  }
}
