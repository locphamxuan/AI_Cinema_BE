import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { StreamingSessionStatus } from '@prisma/client';

/** Who is calling a session-owned route: the signed-in Member, or nobody. */
export interface SessionCaller {
  userId?: string;
}

/** The one answer for a row that is no longer ACTIVE, whichever path notices it. */
export function sessionNotActive(): never {
  throw new ForbiddenException({
    message: 'The streaming session is no longer active',
    details: { reason: 'SESSION_NOT_ACTIVE' },
  });
}

export function assertLiveSessionOf(
  session: { userId: string | null; status: StreamingSessionStatus },
  caller: SessionCaller,
): void {
  // An expired access token arrives as "no caller": answer 401 so the player can refresh and retry.
  if (session.userId && !caller.userId) {
    throw new UnauthorizedException({
      message: 'Sign in again to keep playing this session',
      details: { reason: 'SESSION_SIGN_IN_REQUIRED' },
    });
  }
  const mine = Boolean(session.userId && caller.userId && session.userId === caller.userId);
  if (!mine) {
    throw new ForbiddenException({
      message: 'This session belongs to someone else',
      details: { reason: 'SESSION_NOT_OWNER' },
    });
  }
  if (session.status !== StreamingSessionStatus.ACTIVE) sessionNotActive();
}
