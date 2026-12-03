import { PAUSED_RELEASE_SECONDS, releasedByPause } from './playing-streams';

describe('playing streams (BR-34: only a playing stream holds a slot)', () => {
  const now = new Date('2026-12-02T10:00:00Z');
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);

  it('frees the slot of a player paused longer than two minutes', () => {
    expect(releasedByPause({ lastPlayedAt: ago(PAUSED_RELEASE_SECONDS + 1), startedAt: ago(600) }, now)).toBe(true);
    expect(releasedByPause({ lastPlayedAt: ago(30), startedAt: ago(600) }, now)).toBe(false);
  });

  it('counts a row from before last_played_at from its start', () => {
    expect(releasedByPause({ lastPlayedAt: null, startedAt: ago(10) }, now)).toBe(false);
    expect(releasedByPause({ lastPlayedAt: null, startedAt: ago(600) }, now)).toBe(true);
  });
});
