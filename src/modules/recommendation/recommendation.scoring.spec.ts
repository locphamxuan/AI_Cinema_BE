import { genreSimilarity, recommendationScore, SCORING_WEIGHTS } from './recommendation.scoring';

describe('recommendationScore', () => {
  const base = {
    movieGenres: ['Drama'],
    releaseYear: null,
    preferences: new Map([['Drama', 1]]),
    taste: { genre: new Map<string, number>(), positiveGenre: 0 },
    popularity: 0,
  };

  it('keeps the classic genre-based score when no semantic score is given', () => {
    expect(recommendationScore(base)).toBeCloseTo(SCORING_WEIGHTS.genre * 1);
    expect(genreSimilarity(['Drama'], base.preferences)).toBe(1);
  });

  it('lets the semantic score take the genre slot', () => {
    expect(recommendationScore({ ...base, semanticScore: 0.4 })).toBeCloseTo(SCORING_WEIGHTS.genre * 0.4);
  });

  it('clamps the semantic score to 0..1', () => {
    expect(recommendationScore({ ...base, semanticScore: 1.7 })).toBeCloseTo(SCORING_WEIGHTS.genre);
    expect(recommendationScore({ ...base, semanticScore: -0.5 })).toBeCloseTo(0);
  });
});
