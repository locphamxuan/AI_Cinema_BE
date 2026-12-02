/** Most days the Admin may give the check-in ladder (owner, 2026-12-01: the length is the Admin's, not fixed). */
export const MAX_LADDER_DAYS = 31;

/**
 * How many days the ladder runs: its last active day. After that day a streak starts again at day 1; with no active day
 * there is no ladder at all (0).
 */
export function ladderLength(rules: { streakDay: number }[]): number {
  return rules.reduce((longest, rule) => Math.max(longest, rule.streakDay), 0);
}

/** The streak day a check-in carries after `previous` (0 after a gap) on a ladder of `length` days. */
export function nextStreakDay(previous: number, length: number): number {
  return length ? (previous % length) + 1 : 1;
}

/** Most bonus Coins one rung or one wheel prize may pay; keeps the amount inside the integer column. */
export const MAX_REWARD_BONUS_COINS = 100_000;
