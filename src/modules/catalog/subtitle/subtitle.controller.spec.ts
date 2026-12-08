import { NotFoundException } from '@nestjs/common';
import { publicKeyOf, readSubtitleFile } from './subtitle.controller';

describe('readSubtitleFile', () => {
  it('returns the WebVTT text', async () => {
    const fetcher = jest.fn().mockResolvedValue({ ok: true, text: () => Promise.resolve('WEBVTT') });
    await expect(readSubtitleFile('https://cdn/x.vtt', fetcher as unknown as typeof fetch)).resolves.toBe('WEBVTT');
    expect(fetcher).toHaveBeenCalledWith('https://cdn/x.vtt', expect.objectContaining({ signal: expect.anything() }));
  });

  it('answers 404 SUBTITLE_FILE_UNAVAILABLE when the storage misses the file', async () => {
    const fetcher = jest.fn().mockResolvedValue({ ok: false });
    await expect(readSubtitleFile('https://cdn/x.vtt', fetcher as unknown as typeof fetch)).rejects.toMatchObject({
      response: { details: { reason: 'SUBTITLE_FILE_UNAVAILABLE' } },
    });
  });

  it('answers 404 instead of 500 when the storage cannot be reached or times out', async () => {
    const fetcher = jest.fn().mockRejectedValue(new TypeError('fetch failed'));
    await expect(readSubtitleFile('https://cdn/x.vtt', fetcher as unknown as typeof fetch)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('reads our own file straight from the bucket, whichever host its URL names', async () => {
    const fetcher = jest.fn();
    const storage = { read: jest.fn().mockResolvedValue(Buffer.from('WEBVTT bucket')) };
    const url = 'https://pub-abc.r2.dev/public/hls/a1/subtitles/vi.vtt';
    await expect(readSubtitleFile(url, fetcher as unknown as typeof fetch, storage)).resolves.toBe('WEBVTT bucket');
    expect(storage.read).toHaveBeenCalledWith('hls/a1/subtitles/vi.vtt', 'public');
    expect(fetcher).not.toHaveBeenCalled();

    storage.read.mockRejectedValue(new Error('NoSuchKey'));
    await expect(readSubtitleFile(url, fetcher as unknown as typeof fetch, storage)).rejects.toMatchObject({
      response: { details: { reason: 'SUBTITLE_FILE_UNAVAILABLE' } },
    });
  });
});

describe('publicKeyOf', () => {
  it('finds the key after /public/ and refuses anything else', () => {
    expect(publicKeyOf('https://worker.example/public/hls/a1/subtitles/vi.vtt')).toBe('hls/a1/subtitles/vi.vtt');
    expect(publicKeyOf('http://localhost:3001/media/public/hls/a1/x.vtt')).toBe('hls/a1/x.vtt');
    expect(publicKeyOf('https://studio.example/subs/vi.vtt')).toBeNull();
    // The URL parser resolves dot segments first; whatever is left is read as a *public* key, never private/.
    expect(publicKeyOf('https://x.example/public/hls/%2E%2E/private/k')).toBe('private/k');
    expect(publicKeyOf('https://x.example/public/hls//vi.vtt')).toBeNull();
    expect(publicKeyOf('not a url')).toBeNull();
  });
});
