import { decryptSegment, isEncryptedPlaylist } from 'src/common/hls/hls-encryption';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import type { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { EncryptHlsService, renditionFolders } from './encrypt-hls.service';

const VARIANT = ['#EXTM3U', '#EXTINF:4.0,', 'seg_000.ts', '#EXTINF:4.0,', 'seg_001.ts', '#EXT-X-ENDLIST'].join('\n');

/** An in-memory bucket keyed by `<visibility>/<key>`. */
function bucket(objects: Record<string, string | Buffer>) {
  const store = new Map<string, Buffer>(Object.entries(objects).map(([k, v]) => [k, Buffer.from(v)]));
  return {
    store,
    read: jest.fn((key: string, vis: string) => {
      const hit = store.get(`${vis}/${key}`);
      return hit ? Promise.resolve(hit) : Promise.reject(new Error(`NoSuchKey ${key}`));
    }),
    stat: jest.fn((key: string, vis: string) => {
      const hit = store.get(`${vis}/${key}`);
      return Promise.resolve(hit ? { size: hit.length } : null);
    }),
    putBuffer: jest.fn((key: string, body: Buffer, _type: string, vis: string) => {
      store.set(`${vis}/${key}`, body);
      return Promise.resolve();
    }),
    remove: jest.fn((key: string, vis: string) => {
      store.delete(`${vis}/${key}`);
      return Promise.resolve();
    }),
  };
}

describe('EncryptHlsService', () => {
  const prisma = { mediaAsset: { findMany: jest.fn() } };
  let storage: ReturnType<typeof bucket>;
  const serviceOf = () =>
    new EncryptHlsService(prisma as unknown as PrismaService, storage as unknown as ObjectStorage);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.mediaAsset.findMany.mockResolvedValue([{ id: 'a1' }]);
    storage = bucket({
      'public/hls/a1/master.m3u8': '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n720p/index.m3u8',
      'public/hls/a1/720p/index.m3u8': VARIANT,
      'public/hls/a1/720p/seg_000.ts': 'zero',
      'public/hls/a1/720p/seg_001.ts': 'one',
    });
  });

  it('only counts on a dry run', async () => {
    const report = await serviceOf().run({ apply: false });
    expect(report).toMatchObject({ found: 1, encrypted: [], skipped: [] });
    expect(storage.putBuffer).not.toHaveBeenCalled();
  });

  it('stores the key first, switches the playlist to encrypted copies, then drops the plain segments', async () => {
    const report = await serviceOf().run({ apply: true });
    expect(report.encrypted).toEqual(['a1']);

    const key = storage.store.get('private/hls-keys/a1.key')!;
    expect(key).toHaveLength(16);
    expect(storage.putBuffer.mock.calls[0][0]).toBe('hls-keys/a1.key');
    const playlist = storage.store.get('public/hls/a1/720p/index.m3u8')!.toString();
    expect(isEncryptedPlaylist(playlist)).toBe(true);
    expect(playlist).toContain('enc_seg_001.ts');
    expect(decryptSegment(storage.store.get('public/hls/a1/720p/enc_seg_001.ts')!, key, 1).toString()).toBe('one');
    expect(storage.store.has('public/hls/a1/720p/seg_000.ts')).toBe(false);

    // Run again: nothing left to do, the key is not replaced.
    const again = await serviceOf().run({ apply: true });
    expect(again).toMatchObject({ encrypted: [], skipped: ['a1'] });
    expect(storage.store.get('private/hls-keys/a1.key')!.equals(key)).toBe(true);
  });

  it('reuses the key of a run that broke off and reports a missing master as a failure', async () => {
    const kept = Buffer.alloc(16, 7);
    storage.store.set('private/hls-keys/a1.key', kept);
    prisma.mediaAsset.findMany.mockResolvedValue([{ id: 'a1' }, { id: 'gone' }]);

    const report = await serviceOf().run({ apply: true, limit: 5 });
    expect(report.encrypted).toEqual(['a1']);
    expect(report.failed).toEqual([{ id: 'gone', reason: expect.stringContaining('NoSuchKey') }]);
    expect(decryptSegment(storage.store.get('public/hls/a1/720p/enc_seg_000.ts')!, kept, 0).toString()).toBe('zero');
  });
});

describe('renditionFolders', () => {
  it('reads the folders a master names and ignores anything outside the asset', () => {
    expect(renditionFolders('#EXTM3U\n#X\n1080p/index.m3u8\n720p/index.m3u8?x=1\n../x/index.m3u8\nindex.m3u8')).toEqual(
      ['1080p', '720p'],
    );
  });
});
