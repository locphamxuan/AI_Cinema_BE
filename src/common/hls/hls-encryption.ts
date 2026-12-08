import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

/**
 * HLS AES-128 (RFC 8216 §5.2): every media segment is encrypted whole with AES-128-CBC and PKCS#7 padding. No IV
 * attribute is written, so a player uses the segment's media sequence number as the IV. The playlist names the key
 * with a placeholder URI; the API swaps it for a signed key URL on every serve, and the key itself sits in private
 * storage, so a downloaded segment cannot be played without a live session on the right device.
 */
export const HLS_KEY_URI_PLACEHOLDER = 'aicinema-key';
const KEY_TAG = `#EXT-X-KEY:METHOD=AES-128,URI="${HLS_KEY_URI_PLACEHOLDER}"`;

/** Where an asset's key lives, under the private prefix of the bucket. */
export function hlsKeyStorageKey(assetId: string): string {
  return `hls-keys/${assetId}.key`;
}

export function newHlsKey(): Buffer {
  return randomBytes(16);
}

export function isEncryptedPlaylist(text: string): boolean {
  return /^#EXT-X-KEY:.*METHOD=AES-128/im.test(text);
}

/** The IV a player derives from a media sequence number: the number as a 128-bit big-endian integer. */
export function sequenceIv(sequence: number): Buffer {
  const iv = Buffer.alloc(16);
  iv.writeBigUInt64BE(BigInt(sequence), 8);
  return iv;
}

export function encryptSegment(data: Buffer, key: Buffer, sequence: number): Buffer {
  const cipher = createCipheriv('aes-128-cbc', key, sequenceIv(sequence));
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

export function decryptSegment(data: Buffer, key: Buffer, sequence: number): Buffer {
  const decipher = createDecipheriv('aes-128-cbc', key, sequenceIv(sequence));
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

export interface PlannedSegment {
  /** The URI as the plain playlist wrote it. */
  uri: string;
  /** The URI the encrypted copy is written to (the same unless renamed). */
  target: string;
  sequence: number;
}

/**
 * Plans the encryption of one rendition playlist: the key tag goes before the first segment, each segment URI keeps
 * (or takes the renamed) name and its media sequence number. An fMP4 rendition (#EXT-X-MAP) or an already encrypted
 * one is refused: only the MPEG-TS output of the transcoder is handled.
 */
export function planEncryptedPlaylist(
  text: string,
  rename: (uri: string) => string = (uri) => uri,
): { text: string; segments: PlannedSegment[] } {
  if (isEncryptedPlaylist(text)) throw new Error('The playlist is already encrypted');
  if (/^#EXT-X-MAP:/im.test(text)) throw new Error('fMP4 renditions are not encrypted here');
  let sequence = Number(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/im.exec(text)?.[1] ?? 0);
  const segments: PlannedSegment[] = [];
  const out: string[] = [];
  let keyed = false;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!keyed && trimmed.startsWith('#EXTINF')) {
      out.push(KEY_TAG);
      keyed = true;
    }
    if (trimmed && !trimmed.startsWith('#')) {
      const target = rename(trimmed);
      segments.push({ uri: trimmed, target, sequence });
      sequence += 1;
      out.push(target);
      continue;
    }
    out.push(line);
  }
  return { text: out.join('\n'), segments };
}

/**
 * Encrypts the transcoder's output in place before it is uploaded: every rendition playlist under `outputDir`
 * (all but `master.m3u8`) and the segments it names.
 */
export async function encryptHlsOutput(outputDir: string, playlists: string[], key: Buffer): Promise<void> {
  for (const playlist of playlists) {
    if (path.basename(playlist) === 'master.m3u8') continue;
    const plan = planEncryptedPlaylist(await readFile(playlist, 'utf8'));
    const folder = path.dirname(playlist);
    for (const segment of plan.segments) {
      const file = path.resolve(folder, segment.uri);
      if (!file.startsWith(path.resolve(outputDir) + path.sep))
        throw new Error(`Segment outside the output: ${segment.uri}`);
      await writeFile(file, encryptSegment(await readFile(file), key, segment.sequence));
    }
    await writeFile(playlist, plan.text);
  }
}
