import { HomeFeedService } from './home-feed.service';

const item = (movieId: string) => ({ movieId, score: 0.5 });
const progress = (movieId: string, episodeId: string) => ({
  positionSeconds: 30,
  durationSeconds: 600,
  episode: {
    id: episodeId,
    episodeNumber: 3,
    season: { seasonNumber: 2, episodes: [{ episodeNumber: 2 }, { episodeNumber: 3 }] },
    movie: { id: movieId, title: movieId, ageRating: null, posterUrl: null, project: { projectType: 'MULTI_SEASON' } },
  },
});

describe('HomeFeedService', () => {
  const recommendations = { forYou: jest.fn(), trending: jest.fn() };
  const viewingHistory = { listIncomplete: jest.fn() };
  const service = new HomeFeedService(recommendations as never, viewingHistory as never);

  beforeEach(() => {
    jest.clearAllMocks();
    recommendations.forYou.mockResolvedValue([item('r1'), item('r2')]);
    recommendations.trending.mockResolvedValue([item('t1')]);
    viewingHistory.listIncomplete.mockResolvedValue([]);
  });

  it('gives a member the three sections, with continue watching empty before they watched anything', async () => {
    const feed = await service.getHomeFeed('u1');
    expect(Object.keys(feed)).toEqual(['recommendedForYou', 'trendingMovies', 'continueWatching']);
    expect(recommendations.trending).toHaveBeenCalledWith('u1');
    expect(feed.recommendedForYou).toHaveLength(2);
    expect(feed.trendingMovies).toHaveLength(1);
    expect(feed.continueWatching).toEqual([]);
  });

  it('lists each film once in continue watching, on its latest episode', async () => {
    viewingHistory.listIncomplete.mockResolvedValue([progress('m1', 'e2'), progress('m1', 'e1'), progress('m2', 'e9')]);
    const feed = await service.getHomeFeed('u1');
    expect(feed.continueWatching.map((c) => [c.movieId, c.episodeId])).toEqual([
      ['m1', 'e2'],
      ['m2', 'e9'],
    ]);
  });

  it('tells the episode by its season, as the viewer counts it', async () => {
    viewingHistory.listIncomplete.mockResolvedValue([progress('m1', 'e2')]);
    const feed = await service.getHomeFeed('u1');
    expect(feed.continueWatching[0]).toMatchObject({ seasonNumber: 2, numberInSeason: 2, projectType: 'MULTI_SEASON' });
  });
});
