import os from 'node:os';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import { HLS_LADDER, type QualityRung } from 'src/common/hls/quality-ladder';
import type { SubtitleStream } from './subtitle-streams';

const SEGMENT_SECONDS = 4;

export interface ProbedFile {
  durationSeconds: number;
  height: number;
  /** Picture width; absent when ffprobe did not say, then the height alone picks the rungs. */
  width?: number;
  hasAudio: boolean;
  /** ffprobe codec names, e.g. 'h264' / 'aac'; absent when unknown. */
  videoCodec?: string;
  pixelFormat?: string;
  audioCodec?: string;
  /** Bits per second of the video stream (or of the whole file when the stream does not say). */
  videoBitrate?: number;
  /** The picture carries a rotation (phone footage): HLS segments cannot keep it, so it must be encoded. */
  rotated?: boolean;
  /** Soft subtitle streams muxed into the file (mov_text, subrip, ...), in file order. */
  subtitles?: SubtitleStream[];
}

export interface TranscodedHls {
  /** Folder holding master.m3u8 and one sub-folder per rendition. */
  outputDir: string;
  /** Lowest first, e.g. ['360p', '720p']. */
  qualities: string[];
}

/** Reads and transcodes delivered video files with FFmpeg (the e2e suites swap in a stand-in). */
export abstract class MediaProcessor {
  /** Duration, picture height and audio of a local video or an http(s) link; rejects one that holds no video. */
  abstract probe(inputPath: string): Promise<ProbedFile>;

  /** Encodes `inputPath` into an HLS master playlist under `outputDir`. */
  abstract transcode(inputPath: string, outputDir: string, probed: ProbedFile): Promise<TranscodedHls>;

  /** Writes subtitle stream `position` of `inputPath` to `outputPath` as WebVTT. */
  abstract extractSubtitle(inputPath: string, position: number, outputPath: string): Promise<void>;
}

type Frame = Pick<ProbedFile, 'width' | 'height'>;

/**
 * Whether a picture fills a rung by its long side or its short side: a cinema-wide 1920×800 film is 1080p as much as
 * 1920×1080 is (owner, 2026-12-01), and a 4:3 1440×1080 one too. Portrait pictures compare the same way.
 */
const fills = ({ width = 0, height }: Frame, rung: QualityRung) =>
  Math.max(width, height) >= rung.width || Math.min(width || height, height) >= rung.height;

/** Rungs worth encoding: never upscale, but always keep at least the lowest one. */
export function ladderFor(source: Frame) {
  const rungs = HLS_LADDER.filter((rung) => fills(source, rung));
  return rungs.length ? rungs : HLS_LADDER.slice(-1);
}

/** A copied stream may run at most this much above the bitrate of its rung, so phones can still play it. */
const COPY_BITRATE_HEADROOM = 1.6;

const bitsPerSecond = (bitrate: string) => Number.parseInt(bitrate, 10) * 1000;

/**
 * Whether the top rung can be the source video as it is, without encoding it again: H.264 in 8-bit
 * 4:2:0 (what most editors export), already the size of the rung and not far above its bitrate.
 * Encoding the top rung is most of the work, so a delivery like that is ready several times sooner.
 */
/** The picture already is what scaling into the rung's frame would give: it touches the frame and fits inside it. */
function fitsFrameExactly({ width, height }: Frame, rung: QualityRung): boolean {
  if (width === undefined) return height === rung.height;
  return (width === rung.width && height <= rung.height) || (height === rung.height && width <= rung.width);
}

export function copiesTopRung(probed: ProbedFile): boolean {
  const top = ladderFor(probed)[0];
  return (
    probed.videoCodec === 'h264' &&
    !probed.rotated &&
    probed.pixelFormat === 'yuv420p' &&
    fitsFrameExactly(probed, top) &&
    (probed.videoBitrate ?? 0) > 0 &&
    probed.videoBitrate! <= bitsPerSecond(top.bitrate) * COPY_BITRATE_HEADROOM
  );
}

/**
 * FFmpeg arguments that encode one input into an HLS VOD master playlist with one rendition
 * per rung. Keyframes are forced every segment so every rendition switches cleanly.
 * Output paths are relative: ffmpeg runs inside the output folder.
 */
export function hlsArguments(inputPath: string, probed: ProbedFile): string[] {
  const rungs = ladderFor(probed);
  const copied = copiesTopRung(probed) ? 1 : 0;
  // Output stream i is rung i; the copied one (if any) is 0 and the rest are scaled from the source.
  const encoded = rungs.map((_, i) => i).slice(copied);
  const split = `[0:v]split=${encoded.length}${encoded.map((i) => `[s${i}]`).join('')}`;
  // Each rung keeps the film's shape inside its frame: 1920×800 stays 1920×800 at 1080p and is 1280×532 at 720p.
  const scaled = encoded.map(
    (i) =>
      `[s${i}]scale=${rungs[i].width}:${rungs[i].height}:force_original_aspect_ratio=decrease:force_divisible_by=2[o${i}]`,
  );
  const audio = probed.hasAudio;
  const encode = (i: number) => [
    ...['-map', `[o${i}]`, `-c:v:${i}`, 'libx264', `-b:v:${i}`, rungs[i].bitrate],
    ...[`-preset:v:${i}`, 'veryfast', `-pix_fmt:v:${i}`, 'yuv420p', `-sc_threshold:v:${i}`, '0'],
    ...[`-force_key_frames:v:${i}`, `expr:gte(t,n_forced*${SEGMENT_SECONDS})`],
    // libx264 carries the source's closed captions over by default: the app's WebVTT tracks are the only subtitles.
    ...[`-a53cc:v:${i}`, '0'],
  ];

  return [
    '-y',
    ...['-i', inputPath],
    ...(encoded.length ? ['-filter_complex', [split, ...scaled].join(';')] : []),
    // A copied picture keeps its SEI units, closed captions among them: drop them (NAL type 6), the picture stays.
    ...(copied ? ['-map', '0:v:0', '-c:v:0', 'copy', '-bsf:v:0', 'filter_units=remove_types=6'] : []),
    ...encoded.flatMap(encode),
    ...(audio ? rungs.flatMap(() => ['-map', '0:a:0']) : []),
    ...(audio && probed.audioCodec === 'aac' ? ['-c:a', 'copy'] : []),
    ...(audio && probed.audioCodec !== 'aac' ? ['-c:a', 'aac', '-b:a', '128k', '-ac', '2'] : []),
    // Muxed subtitles become WebVTT files of their own (subtitleArguments); none rides along in the HLS output.
    '-sn',
    '-dn',
    ...['-f', 'hls', '-hls_time', String(SEGMENT_SECONDS), '-hls_playlist_type', 'vod'],
    ...['-hls_segment_filename', '%v/seg_%03d.ts', '-master_pl_name', 'master.m3u8'],
    ...['-var_stream_map', rungs.map((r, i) => `v:${i},${audio ? `a:${i},` : ''}name:${r.name}`).join(' ')],
    '%v/index.m3u8',
  ];
}

/** FFmpeg arguments that convert one subtitle stream (N in `0:s:N`) to a WebVTT file. */
export function subtitleArguments(inputPath: string, position: number, outputPath: string): string[] {
  return [
    '-y',
    '-v',
    'error',
    '-i',
    inputPath,
    '-map',
    `0:s:${position}`,
    '-c:s',
    'webvtt',
    '-f',
    'webvtt',
    outputPath,
  ];
}

interface FfprobeOutput {
  format?: { duration?: string; bit_rate?: string };
  streams?: {
    codec_type?: string;
    codec_name?: string;
    pix_fmt?: string;
    height?: number;
    width?: number;
    bit_rate?: string;
    tags?: { rotate?: string; language?: string; title?: string };
    side_data_list?: { rotation?: number }[];
  }[];
}

export function parseFfprobe(json: string): ProbedFile {
  const output = JSON.parse(json) as FfprobeOutput;
  const video = output.streams?.find((stream) => stream.codec_type === 'video');
  const duration = Number(output.format?.duration);
  if (!video?.height) throw new Error('The file holds no video stream');
  if (!(duration > 0)) throw new Error('The duration of the video cannot be read');
  const audio = output.streams?.find((stream) => stream.codec_type === 'audio');
  const bitrate = Number(video.bit_rate ?? output.format?.bit_rate);
  return {
    durationSeconds: Math.round(duration),
    height: video.height,
    width: video.width,
    hasAudio: Boolean(audio),
    videoCodec: video.codec_name,
    pixelFormat: video.pix_fmt,
    audioCodec: audio?.codec_name,
    videoBitrate: bitrate > 0 ? bitrate : undefined,
    rotated: Boolean(Number(video.tags?.rotate) || video.side_data_list?.some((data) => Number(data.rotation))),
    subtitles: (output.streams ?? [])
      .filter((stream) => stream.codec_type === 'subtitle')
      .map((stream, position) => ({
        position,
        codec: stream.codec_name,
        language: stream.tags?.language,
        title: stream.tags?.title,
      })),
  };
}

/** Nice 10 on Linux, "below normal" on Windows; a platform that refuses keeps the default priority. */
function lowerPriority(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    os.setPriority(pid, 10);
  } catch {
    // Not permitted here: ffmpeg runs at the normal priority.
  }
}

function run(binary: string, args: string[], options: { cwd?: string; timeoutMs: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    // Encoding runs at a lower priority, so the API (signing a contract, playback) stays responsive meanwhile.
    lowerPriority(child.pid);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-4000)));
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`Cannot start ${path.basename(binary)}: ${error.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${path.basename(binary)} exited with ${code}: ${stderr.split('\n').slice(-4).join(' ')}`));
    });
  });
}

export class FfmpegMediaProcessor extends MediaProcessor {
  constructor(
    private readonly ffmpegPath: string,
    private readonly ffprobePath: string,
  ) {
    super();
  }

  async probe(inputPath: string): Promise<ProbedFile> {
    const json = await run(
      this.ffprobePath,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', inputPath],
      { timeoutMs: 60_000 },
    ).catch((error: Error) => {
      throw new Error(`The file is not a readable video (${error.message})`);
    });
    return parseFfprobe(json);
  }

  async transcode(inputPath: string, outputDir: string, probed: ProbedFile): Promise<TranscodedHls> {
    await mkdir(outputDir, { recursive: true });
    // Encoding takes a few times the running length on a small worker; give it room, but not forever.
    const timeoutMs = Math.max(10 * 60_000, probed.durationSeconds * 6_000);
    await run(this.ffmpegPath, hlsArguments(path.resolve(inputPath), probed), { cwd: outputDir, timeoutMs });
    return {
      outputDir,
      qualities: ladderFor(probed)
        .map((rung) => rung.name)
        .reverse(),
    };
  }

  async extractSubtitle(inputPath: string, position: number, outputPath: string): Promise<void> {
    await run(this.ffmpegPath, subtitleArguments(path.resolve(inputPath), position, path.resolve(outputPath)), {
      timeoutMs: 2 * 60_000,
    });
  }
}
