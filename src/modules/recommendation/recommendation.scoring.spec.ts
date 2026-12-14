import { hasPersonalizedSignal, recommendationScore, SCORING_WEIGHTS } from './recommendation.scoring';

const taste = (entries: [string, number][] = []) => ({
  genre: new Map(entries),
  positiveGenre: entries.reduce((sum, [, weight]) => sum + weight, 0),
});

describe('recommendation scoring (BR-59)', () => {
  it('blends genre, behavior, popularity and recency with weights adding up to 1', () => {
    const score = recommendationScore({
      movieGenres: ['Drama'],
      releaseYear: new Date().getFullYear(),
      preferences: new Map([['Drama', 1]]),
      taste: taste([['Drama', 1]]),
      popularity: 1,
    });
    expect(score).toBeCloseTo(1);
    expect(Object.values(SCORING_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  it('sees a personal signal in a declared genre or in a watched one, and in nothing else', () => {
    expect(hasPersonalizedSignal(['Drama'], new Map([['Drama', 1]]), taste())).toBe(true);
    expect(hasPersonalizedSignal(['Drama'], new Map(), taste([['Drama', 0.6]]))).toBe(true);
    expect(hasPersonalizedSignal(['Drama'], new Map([['Horror', 1]]), taste([['Action', 1]]))).toBe(false);
    expect(hasPersonalizedSignal([], new Map([['Horror', 1]]), taste([['Action', 1]]))).toBe(false);
  });
});
