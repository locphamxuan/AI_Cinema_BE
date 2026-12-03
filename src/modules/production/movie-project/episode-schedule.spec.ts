import { BadRequestException } from '@nestjs/common';
import { assertDeliveredBeforeRelease, changedDay, deadlineDay, optionalDay, seasonRelease } from './episode-schedule';

const day = (value: string) => new Date(value);

describe('episode schedule', () => {
  const now = new Date('2026-10-02T09:00:00Z');

  describe('deadlineDay', () => {
    it('accepts today and later, as a calendar day', () => {
      expect(deadlineDay('2026-10-02', now)).toEqual(day('2026-10-02'));
      expect(deadlineDay('2026-11-30', now)).toEqual(day('2026-11-30'));
    });

    it('refuses a day already past in Vietnam', () => {
      expect(() => deadlineDay('2026-10-01', now)).toThrow(BadRequestException);
      // 18:30 UTC is already the 3rd in Vietnam.
      expect(() => deadlineDay('2026-10-02', new Date('2026-10-02T18:30:00Z'))).toThrow(BadRequestException);
    });
  });

  it('optionalDay keeps undefined and null apart', () => {
    expect(optionalDay(undefined)).toBeUndefined();
    expect(optionalDay(null)).toBeNull();
    expect(optionalDay('2026-12-01')).toEqual(day('2026-12-01'));
  });

  it('changedDay keeps the stored day for undefined and clears it for null', () => {
    const stored = day('2026-12-01');
    expect(changedDay(undefined, stored)).toBe(stored);
    expect(changedDay(null, stored)).toBeNull();
    expect(changedDay('2026-12-05', stored)).toEqual(day('2026-12-05'));
  });

  it('seasonRelease keeps one optional release day', () => {
    expect(seasonRelease({ releaseStartDate: '2026-12-01' })).toEqual({ releaseStartDate: day('2026-12-01') });
    expect(seasonRelease({})).toEqual({ releaseStartDate: null });
  });

  describe('assertDeliveredBeforeRelease', () => {
    it('accepts deadlines before the release day, or no release day', () => {
      expect(() => assertDeliveredBeforeRelease([day('2026-12-05')], day('2026-12-06'))).not.toThrow();
      expect(() => assertDeliveredBeforeRelease([day('2026-12-09')], null)).not.toThrow();
    });

    it('refuses a deadline on or after the release day', () => {
      expect(() => assertDeliveredBeforeRelease([day('2026-12-06')], day('2026-12-06'))).toThrow(BadRequestException);
      expect(() => assertDeliveredBeforeRelease([day('2026-12-01'), day('2026-12-07')], day('2026-12-06'))).toThrow(
        BadRequestException,
      );
    });
  });
});
