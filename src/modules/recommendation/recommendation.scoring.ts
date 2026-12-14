export const SCORING_WEIGHTS = {
  genre: 0.5,
  behavior: 0.2,
  popularity: 0.25,
  recency: 0.05,
} as const;

export type GenrePreferenceMap = Map<string, number>;

export function genreSimilarity(movieGenres: string[], preferences: GenrePreferenceMap): number {
  if (!preferences.size || !movieGenres.length) return 0;
  return Math.max(0, ...movieGenres.map((genre) => preferences.get(genre) ?? 0));
}

export function behaviorSimilarity(
  movieGenres: string[],
  taste: { genre: Map<string, number>; positiveGenre: number },
): number {
  if (!taste.positiveGenre || !movieGenres.length) return 0;
  const weights = movieGenres.map((genre) => taste.genre.get(genre) ?? 0);
  const best = Math.max(0, ...weights);
  const worst = Math.min(0, ...weights);
  return Math.max(0, Math.min(1, (best + worst) / taste.positiveGenre));
}

/**
 * Relevance gate of "Dành cho bạn": the movie shares a genre the member declared or one they watch. The total
 * score cannot tell, since popularity and recency alone already give an unrelated movie up to 0.30.
 */
export function hasPersonalizedSignal(
  movieGenres: string[],
  preferences: GenrePreferenceMap,
  taste: { genre: Map<string, number>; positiveGenre: number },
): boolean {
  return genreSimilarity(movieGenres, preferences) > 0 || behaviorSimilarity(movieGenres, taste) > 0;
}

export function recencyScore(releaseYear: number | null): number {
  if (!releaseYear) return 0;
  const age = new Date().getFullYear() - releaseYear;
  return Math.max(0, 1 - age / 20);
}

export function recommendationScore(input: {
  movieGenres: string[];
  releaseYear: number | null;
  preferences: GenrePreferenceMap;
  taste: { genre: Map<string, number>; positiveGenre: number };
  popularity: number;
}): number {
  const genre = genreSimilarity(input.movieGenres, input.preferences);
  const behavior = behaviorSimilarity(input.movieGenres, input.taste);
  const popularity = Math.max(0, Math.min(1, input.popularity));
  const recency = recencyScore(input.releaseYear);
  return (
    SCORING_WEIGHTS.genre * genre +
    SCORING_WEIGHTS.behavior * behavior +
    SCORING_WEIGHTS.popularity * popularity +
    SCORING_WEIGHTS.recency * recency
  );
}
