import { ladderLength, nextStreakDay } from './reward-ladder';

describe('reward ladder length (owner, 2026-12-01)', () => {
  it('runs as long as the last day the Admin set', () => {
    expect(ladderLength([{ streakDay: 1 }, { streakDay: 10 }, { streakDay: 4 }])).toBe(10);
    expect(ladderLength([])).toBe(0);
  });

  it('goes on day after day and starts again at day 1 after the last one', () => {
    expect(nextStreakDay(0, 10)).toBe(1);
    expect(nextStreakDay(7, 10)).toBe(8);
    expect(nextStreakDay(10, 10)).toBe(1);
    expect(nextStreakDay(3, 0)).toBe(1);
  });
});
