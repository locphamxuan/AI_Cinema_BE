import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  decryptSegment,
  encryptHlsOutput,
  encryptSegment,
  hlsKeyStorageKey,
  isEncryptedPlaylist,
  planEncryptedPlaylist,
  sequenceIv,
} from './hls-encryption';

const KEY = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
const PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:4',
  '#EXT-X-MEDIA-SEQUENCE:7',
  '#EXTINF:4.0,',
  'seg_000.ts',
  '#EXTINF:4.0,',
  'seg_001.ts',
  '#EXT-X-ENDLIST',
].join('\n');

describe('HLS AES-128', () => {
  it('derives the IV from the media sequence number, big-endian', () => {
    expect(sequenceIv(0).toString('hex')).toBe('0'.repeat(32));
    expect(sequenceIv(258).toString('hex')).toBe(`${'0'.repeat(28)}0102`);
  });

  it('encrypts a segment the way a player decrypts it', () => {
    const plain = Buffer.from('a transport stream packet, more or less');
    const encrypted = encryptSegment(plain, KEY, 3);
    expect(encrypted.length % 16).toBe(0);
    expect(encrypted.equals(plain)).toBe(false);
    expect(decryptSegment(encrypted, KEY, 3).equals(plain)).toBe(true);
    // CBC with the wrong IV garbles the first block: the sequence number must match.
    expect(decryptSegment(encrypted, KEY, 4).equals(plain)).toBe(false);
  });

  it('puts the key tag before the first segment and numbers segments from the media sequence', () => {
    const plan = planEncryptedPlaylist(PLAYLIST, (uri) => `enc_${uri}`);
    const lines = plan.text.split('\n');
    expect(lines.indexOf('#EXT-X-KEY:METHOD=AES-128,URI="aicinema-key"')).toBe(lines.indexOf('#EXTINF:4.0,') - 1);
    expect(plan.segments).toEqual([
      { uri: 'seg_000.ts', target: 'enc_seg_000.ts', sequence: 7 },
      { uri: 'seg_001.ts', target: 'enc_seg_001.ts', sequence: 8 },
    ]);
    expect(plan.text).toContain('enc_seg_001.ts');
    expect(isEncryptedPlaylist(plan.text)).toBe(true);
    expect(isEncryptedPlaylist(PLAYLIST)).toBe(false);
  });

  it('refuses an encrypted or fMP4 rendition', () => {
    expect(() => planEncryptedPlaylist(planEncryptedPlaylist(PLAYLIST).text)).toThrow('already encrypted');
    expect(() => planEncryptedPlaylist(`${PLAYLIST}\n#EXT-X-MAP:URI="init.mp4"`)).toThrow('fMP4');
  });

  it('keeps keys in their own private folder', () => {
    expect(hlsKeyStorageKey('a1')).toBe('hls-keys/a1.key');
  });

  describe('encryptHlsOutput', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'hls-enc-'));
      await mkdir(path.join(dir, '720p'));
      await writeFile(path.join(dir, 'master.m3u8'), '#EXTM3U\n720p/index.m3u8');
      await writeFile(path.join(dir, '720p', 'index.m3u8'), PLAYLIST);
      await writeFile(path.join(dir, '720p', 'seg_000.ts'), 'zero');
      await writeFile(path.join(dir, '720p', 'seg_001.ts'), 'one');
    });
    afterEach(() => rm(dir, { recursive: true, force: true }));

    it('encrypts each rendition in place and leaves the master alone', async () => {
      const playlists = [path.join(dir, 'master.m3u8'), path.join(dir, '720p', 'index.m3u8')];
      await encryptHlsOutput(dir, playlists, KEY);

      expect(await readFile(path.join(dir, 'master.m3u8'), 'utf8')).toBe('#EXTM3U\n720p/index.m3u8');
      expect(isEncryptedPlaylist(await readFile(path.join(dir, '720p', 'index.m3u8'), 'utf8'))).toBe(true);
      const second = await readFile(path.join(dir, '720p', 'seg_001.ts'));
      expect(decryptSegment(second, KEY, 8).toString()).toBe('one');
    });

    it('refuses a segment that points outside the output', async () => {
      await writeFile(path.join(dir, '720p', 'index.m3u8'), '#EXTM3U\n#EXTINF:4.0,\n../../escape.ts');
      await expect(encryptHlsOutput(dir, [path.join(dir, '720p', 'index.m3u8')], KEY)).rejects.toThrow('outside');
    });
  });
});
