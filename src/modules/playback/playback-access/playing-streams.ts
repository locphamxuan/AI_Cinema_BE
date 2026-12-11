import { type Prisma, StreamingSessionStatus } from '@prisma/client';

/**
 * A stream counts as "watching at the same time" (BR-34) only while it really plays: alive (beating within the
 * heartbeat timeout) and with playback in the last two minutes. A player left paused longer frees its slot but keeps
 * its session, so pressing play again resumes it when a slot is free.
 */
export const PAUSED_RELEASE_SECONDS = 120;

/** Where-clause of a member's streams that hold a slot right now. */
export function playingStreamsWhere(
  userId: string,
  heartbeatTimeoutSeconds: number,
  now: Date = new Date(),
): Prisma.StreamingSessionWhereInput {
  return { userId, ...liveStreamsWhere(heartbeatTimeoutSeconds, now) };
}

/** Where-clause of every stream on the platform that holds a slot right now, whoever plays it. */
export function liveStreamsWhere(
  heartbeatTimeoutSeconds: number,
  now: Date = new Date(),
): Prisma.StreamingSessionWhereInput {
  const playedSince = new Date(now.getTime() - PAUSED_RELEASE_SECONDS * 1000);
  return {
    status: StreamingSessionStatus.ACTIVE,
    lastHeartbeatAt: { gt: new Date(now.getTime() - heartbeatTimeoutSeconds * 1000) },
    // A row opened before last_played_at existed counts from its start.
    OR: [{ lastPlayedAt: { gt: playedSince } }, { lastPlayedAt: null, startedAt: { gt: playedSince } }],
  };
}

/** Whether a session has been paused long enough to have let its slot go. */
export function releasedByPause(
  session: { lastPlayedAt?: Date | null; startedAt?: Date | null },
  now: Date = new Date(),
): boolean {
  const played = session.lastPlayedAt ?? session.startedAt;
  return Boolean(played) && now.getTime() - played!.getTime() > PAUSED_RELEASE_SECONDS * 1000;
}
