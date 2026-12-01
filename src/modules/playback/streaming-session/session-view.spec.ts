import { BadRequestException } from '@nestjs/common';
import { StreamingSessionStatus, type StreamingSession } from '@prisma/client';
import type { VerifiedPlayback } from '../playback-access/playback-access.service';
import { assertCreateSessionInput, sessionState, sessionView } from './session-view';

function reasonOf(run: () => void): string | undefined {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return ((error as BadRequestException).getResponse() as { details: { reason: string } }).details.reason;
  }
  return undefined;
}

describe('session-view', () => {
  it('requires a Member and bounds the idempotency key', () => {
    expect(reasonOf(() => assertCreateSessionInput({ userId: 'u1' }))).toBeUndefined();
    expect(reasonOf(() => assertCreateSessionInput({ userId: '' }))).toBe('SIGN_IN_REQUIRED');
    expect(reasonOf(() => assertCreateSessionInput({ userId: 'u1', idempotencyKey: 'k'.repeat(101) }))).toBe(
      'IDEMPOTENCY_KEY_TOO_LONG',
    );
  });

  it('maps a session row to its state view', () => {
    const row = {
      id: 's1',
      episodeId: 'e1',
      status: StreamingSessionStatus.ACTIVE,
      lastPositionSeconds: 42,
      totalWatchedSeconds: 30,
    } as StreamingSession;
    expect(sessionState(row, false)).toEqual({
      sessionId: 's1',
      episodeId: 'e1',
      status: StreamingSessionStatus.ACTIVE,
      positionSeconds: 42,
      totalWatchedSeconds: 30,
      completed: false,
    });
    expect(sessionState(row, true)).toMatchObject({ completed: true });
  });

  it('only adds the reused, idempotent and resume flags when they apply', () => {
    const verified = {
      episodeId: 'e1',
      movieId: 'm1',
      accessType: 'FREE_STARTER',
      planCode: null,
      qualities: ['720p'],
      durationSeconds: 600,
      subtitles: [{ language: 'vi', fileUrl: 'https://x/vi.vtt', isDefault: true }],
      aiLabel: { text: 'AI' },
    } as unknown as VerifiedPlayback;
    const session = { id: 's1', status: StreamingSessionStatus.ACTIVE, startPositionSeconds: 0 };

    const fresh = sessionView(session, verified, 'https://api/master.m3u8', { reused: false });
    expect(fresh).toEqual({
      sessionId: 's1',
      episodeId: 'e1',
      movieId: 'm1',
      accessType: 'FREE_STARTER',
      planCode: null,
      status: StreamingSessionStatus.ACTIVE,
      startPositionSeconds: 0,
      stream: { masterUrl: 'https://api/master.m3u8', qualities: ['720p'], durationSeconds: 600 },
      subtitles: [{ language: 'vi', url: 'https://x/vi.vtt', isDefault: true }],
      aiLabel: { text: 'AI' },
    });

    const replay = sessionView(session, verified, 'u', { reused: true, idempotent: true, resumePositionSeconds: 90 });
    expect(replay).toMatchObject({ reused: true, idempotent: true, resumePositionSeconds: 90 });
  });
});
