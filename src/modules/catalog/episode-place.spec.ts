import { episodePlace } from './episode-place';

describe('episodePlace', () => {
  it('counts the episode within its season, not across the film', () => {
    const season = { seasonNumber: 3, episodes: [{ episodeNumber: 7 }, { episodeNumber: 5 }, { episodeNumber: 6 }] };
    expect(episodePlace({ episodeNumber: 6, season })).toEqual({ seasonNumber: 3, numberInSeason: 2 });
  });

  it('gives a single-season film its own episode number', () => {
    const season = { seasonNumber: 1, episodes: [{ episodeNumber: 1 }, { episodeNumber: 2 }] };
    expect(episodePlace({ episodeNumber: 2, season })).toEqual({ seasonNumber: 1, numberInSeason: 2 });
  });
});
