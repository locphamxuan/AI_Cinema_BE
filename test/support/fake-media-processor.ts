import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { HLS_LADDER } from 'src/common/hls/quality-ladder';
import { MediaProcessor, type ProbedFile, type TranscodedHls } from 'src/infrastructure/media/media-processor';

/**
 * The e2e stand-in for FFmpeg: accepts any file as a 60-second 1080p video with English and Vietnamese subtitle tracks
 * (English is the one a delivery must carry)
 * and writes placeholder master and rendition playlists.
 */
export class FakeMediaProcessor extends MediaProcessor {
  probe(): Promise<ProbedFile> {
    return Promise.resolve({
      durationSeconds: 60,
      width: 1920,
      height: 1080,
      hasAudio: true,
      subtitles: [
        { position: 0, codec: 'mov_text', language: 'eng' },
        { position: 1, codec: 'mov_text', language: 'vie' },
      ],
    });
  }

  async transcode(_inputPath: string, outputDir: string): Promise<TranscodedHls> {
    await mkdir(outputDir, { recursive: true });
    await writeFile(
      path.join(outputDir, 'master.m3u8'),
      HLS_LADDER.map((r) => `#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1x${r.height}\n${r.name}/index.m3u8`)
        .reverse()
        .join('\n')
        .replace(/^/, '#EXTM3U\n'),
    );
    // One rendition playlist per rung, so the signed playlist routes have segments to rewrite.
    for (const rung of HLS_LADDER) {
      await mkdir(path.join(outputDir, rung.name), { recursive: true });
      await writeFile(
        path.join(outputDir, rung.name, 'index.m3u8'),
        ['#EXTM3U', '#EXT-X-TARGETDURATION:4', '#EXTINF:4.0,', 'seg_000.ts', '#EXT-X-ENDLIST', ''].join('\n'),
      );
      // With signed playback on, the pipeline encrypts the segments a rendition names, so they must exist.
      await writeFile(path.join(outputDir, rung.name, 'seg_000.ts'), Buffer.alloc(188, 0x47));
    }
    return { outputDir, qualities: [...HLS_LADDER].reverse().map((rung) => rung.name) };
  }

  async extractSubtitle(_inputPath: string, _position: number, outputPath: string): Promise<void> {
    await writeFile(outputPath, 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nPhụ đề mẫu\n');
  }
}
