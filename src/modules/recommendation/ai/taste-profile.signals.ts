import { createHash } from 'node:crypto';
import type { Logger } from '@nestjs/common';
import type { JobQueue } from 'src/infrastructure/queue/job-queue.service';
import { engagementOf, type ProgressRow } from '../recommendation-taste';

/** BullMQ/inline job that rebuilds one member's taste vector. */
export const TASTE_PROFILE_JOB = 'recommendation.taste.refresh';

/** Queues a taste refresh. Never throws: a refused enqueue is logged and the sweep retries. */
export async function enqueueTasteRefresh(
  queue: Pick<JobQueue, 'add'>,
  userId: string,
  logger: Logger,
): Promise<boolean> {
  try {
    await queue.add(TASTE_PROFILE_JOB, { userId }, `taste-${userId}`);
    return true;
  } catch (error) {
    logger.warn(`Could not enqueue taste refresh for ${userId}: ${(error as Error).message}`);
    return false;
  }
}

/** Behaviour window and signal cap for the taste vector (plan §5.2). */
export const TASTE_WINDOW_DAYS = 180;
export const TASTE_MAX_MOVIES = 100;

export const DAY_MS = 24 * 3600 * 1000;

/** Positive signals only: a dropped/bounced movie says too little to steer the vector. */
export type PositiveSignalKind = 'LIKED' | 'SAVED' | 'FINISHED' | 'ENGAGED';

export const POSITIVE_SIGNAL_WEIGHT: Record<PositiveSignalKind, number> = {
  LIKED: 1,
  SAVED: 0.8,
  FINISHED: 1,
  ENGAGED: 0.6,
};

export interface PositiveTasteSignal {
  movieId: string;
  kind: PositiveSignalKind;
  at: Date;
}

export interface ProgressByMovie {
  movieId: string;
  at: Date;
  rows: ProgressRow[];
}

/**
 * Resolves one signal per movie with the same precedence as the classic taste builder
 * (recommendation-taste.ts): a like overrides everything, watching beats saving, and a movie
 * only dropped/bounced blocks its save signal instead of contributing it. Keeps the newest
 * `limit` signals inside the window, newest first.
 */
export function aggregatePositiveSignals(
  likes: { movieId: string; at: Date }[],
  saved: { movieId: string; at: Date }[],
  progressByMovie: ProgressByMovie[],
  now: Date,
  windowDays = TASTE_WINDOW_DAYS,
  limit = TASTE_MAX_MOVIES,
): PositiveTasteSignal[] {
  const byMovie = new Map<string, PositiveTasteSignal>();
  const watched = new Set<string>();
  for (const progress of progressByMovie) {
    watched.add(progress.movieId);
    const engagement = engagementOf(progress.rows);
    if (engagement === 'FINISHED' || engagement === 'ENGAGED') {
      byMovie.set(progress.movieId, { movieId: progress.movieId, kind: engagement, at: progress.at });
    }
  }
  for (const row of saved) {
    if (!byMovie.has(row.movieId) && !watched.has(row.movieId)) {
      byMovie.set(row.movieId, { movieId: row.movieId, kind: 'SAVED', at: row.at });
    }
  }
  for (const row of likes) {
    byMovie.set(row.movieId, { movieId: row.movieId, kind: 'LIKED', at: row.at });
  }
  const since = now.getTime() - windowDays * DAY_MS;
  return [...byMovie.values()]
    .filter((signal) => signal.at.getTime() >= since)
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, limit);
}

/** Exponential decay: a signal keeps half its weight every `halfLifeDays`. */
export function decayWeight(baseWeight: number, ageMs: number, halfLifeDays: number): number {
  const ageDays = Math.max(0, ageMs / DAY_MS);
  return baseWeight * Math.pow(0.5, ageDays / halfLifeDays);
}

export function normalizeVector(vector: number[]): number[] | null {
  if (!vector.length || vector.some((value) => !Number.isFinite(value))) return null;
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!norm) return null;
  return vector.map((value) => value / norm);
}

/** Weighted centroid of unit-normalised vectors, renormalised to unit length. */
export function centroidOf(entries: { vector: number[]; weight: number }[]): number[] | null {
  const sum: number[] = [];
  for (const { vector, weight } of entries) {
    if (!(weight > 0)) continue;
    const unit = normalizeVector(vector);
    if (!unit) continue;
    for (let i = 0; i < unit.length; i += 1) sum[i] = (sum[i] ?? 0) + weight * unit[i];
  }
  return sum.length ? normalizeVector(sum) : null;
}

/** Cheap staleness fingerprint (plan §5.2): what changed since the profile was computed. */
export function tasteSignalStamp(parts: {
  likes: number;
  saves: number;
  lastWatchAt: Date | null;
  lastPreferenceAt: Date | null;
}): string {
  const raw = `${parts.likes}|${parts.saves}|${parts.lastWatchAt?.toISOString() ?? ''}|${parts.lastPreferenceAt?.toISOString() ?? ''}`;
  return createHash('sha256').update(raw).digest('hex');
}
