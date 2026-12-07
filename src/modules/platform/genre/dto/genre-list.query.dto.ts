/** Which genres GET /genres lists: the active ones (pickers), the archived ones, or both (the Admin catalog). */
export const GENRE_STATUS = ['active', 'archived', 'all'] as const;
export type GenreStatus = (typeof GENRE_STATUS)[number];

export function parseGenreStatus(value: unknown): GenreStatus {
  return GENRE_STATUS.includes(value as GenreStatus) ? (value as GenreStatus) : 'active';
}
