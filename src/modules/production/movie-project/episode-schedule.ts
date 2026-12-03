import { BadRequestException } from '@nestjs/common';
import { businessDay } from 'src/common/time/business-day';

/** A delivery deadline (YYYY-MM-DD) as a date column holds it; today in Vietnam is the earliest allowed. */
export function deadlineDay(value: string, now: Date = new Date()): Date {
  const day = new Date(value);
  if (day < businessDay(now)) throw new BadRequestException('A delivery deadline cannot be in the past');
  return day;
}

/** An optional calendar day (YYYY-MM-DD); null clears it, undefined leaves it unchanged. */
export function optionalDay(value: string | null | undefined): Date | null | undefined {
  return value === undefined || value === null ? value : new Date(value);
}

/** The day a PATCH sets: undefined keeps the stored one, null clears it. */
export function changedDay(value: string | null | undefined, current: Date | null): Date | null {
  const day = optionalDay(value);
  return day === undefined ? current : day;
}

/** BR-60 (2026-12-02): a season is released on one day the Content Manager may set; no window, no per-episode day. */
export function seasonRelease(season: { releaseStartDate?: string | null }): { releaseStartDate: Date | null } {
  return { releaseStartDate: optionalDay(season.releaseStartDate) ?? null };
}

/** The studio delivers every episode before its season is released (03/12/2026): deadline strictly before release. */
export function assertDeliveredBeforeRelease(deadlines: (Date | null)[], release: Date | null | undefined): void {
  if (!release) return;
  if (deadlines.some((deadline) => deadline && deadline >= release)) {
    throw new BadRequestException({
      message: 'A delivery deadline must be before the season release day',
      details: { reason: 'DEADLINE_NOT_BEFORE_RELEASE' },
    });
  }
}
