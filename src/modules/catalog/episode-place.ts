/**
 * Where an episode sits in its film. Episode numbers run across the whole film; a viewer of a film of several seasons
 * counts them within the season ("Mùa 3 · Tập 3" is the film's fifth episode after seasons of 1 and 1 episodes).
 */
export const EPISODE_PLACE_SELECT = {
  // Every episode number of the season, published or not, so the number within the season never shifts.
  season: { select: { seasonNumber: true, episodes: { select: { episodeNumber: true } } } },
} as const;

export interface EpisodePlaceRow {
  episodeNumber: number;
  season: { seasonNumber: number; episodes: { episodeNumber: number }[] };
}

export function episodePlace(episode: EpisodePlaceRow): { seasonNumber: number; numberInSeason: number } {
  return {
    seasonNumber: episode.season.seasonNumber,
    numberInSeason: episode.season.episodes.filter((other) => other.episodeNumber <= episode.episodeNumber).length,
  };
}
