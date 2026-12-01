import { BadRequestException } from '@nestjs/common';
import type { StreamingSession, StreamingSessionStatus } from '@prisma/client';
import type { SessionStateViewDto } from 'src/modules/playback/watch-progress/dto/session-state.view.dto';
import type { DeviceIdentity } from '../playback-access/device-eligibility.port';
import type { VerifiedPlayback } from '../playback-access/playback-access.service';
import type { StreamingSessionViewDto } from './dto/streaming-session.dto';

/** What a client sends to open a streaming session (step 11). */
export interface CreateSessionInput {
  episodeId: string;
  userId: string;
  device?: DeviceIdentity;
  idempotencyKey?: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const MAX_IDEMPOTENCY_KEY_LENGTH = 100;

/** Playback sessions require a signed-in Member. */
export function assertCreateSessionInput(input: Pick<CreateSessionInput, 'userId' | 'idempotencyKey'>) {
  const { userId, idempotencyKey } = input;
  if (!userId) {
    throw new BadRequestException({
      message: 'Sign in is required to start playback',
      details: { reason: 'SIGN_IN_REQUIRED' },
    });
  }
  if (idempotencyKey && idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new BadRequestException({
      message: 'Idempotency-Key must be at most 100 characters',
      details: { reason: 'IDEMPOTENCY_KEY_TOO_LONG' },
    });
  }
}

/** The state a heartbeat, stop or complete call answers with. */
export function sessionState(session: StreamingSession, completed: boolean): SessionStateViewDto {
  return {
    sessionId: session.id,
    episodeId: session.episodeId,
    status: session.status,
    positionSeconds: session.lastPositionSeconds,
    totalWatchedSeconds: session.totalWatchedSeconds,
    completed,
  };
}

/** The answer of `POST /playback/sessions`; flags appear only when they are true or known. */
export function sessionView(
  session: { id: string; status: StreamingSessionStatus; startPositionSeconds: number },
  verified: VerifiedPlayback,
  masterUrl: string,
  extra: {
    reused: boolean;
    resumePositionSeconds?: number | null;
    idempotent?: boolean;
  },
): StreamingSessionViewDto {
  const { reused, resumePositionSeconds = null, idempotent = false } = extra;
  return {
    sessionId: session.id,
    episodeId: verified.episodeId,
    movieId: verified.movieId,
    accessType: verified.accessType,
    planCode: verified.planCode,
    status: session.status,
    startPositionSeconds: session.startPositionSeconds,
    stream: {
      masterUrl,
      qualities: verified.qualities,
      durationSeconds: verified.durationSeconds,
    },
    subtitles: verified.subtitles.map((subtitle) => ({
      language: subtitle.language,
      url: subtitle.fileUrl,
      isDefault: subtitle.isDefault,
    })),
    aiLabel: verified.aiLabel,
    ...(reused ? { reused: true } : {}),
    ...(idempotent ? { idempotent: true } : {}),
    ...(resumePositionSeconds !== null ? { resumePositionSeconds } : {}),
  };
}
