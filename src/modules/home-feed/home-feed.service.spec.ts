import { HomeFeedService } from './home-feed.service';

const item = (movieId: string) => ({ movieId, score: 0.5 });
const progress = (movieId: string, episodeId: string) => ({
  positionSeconds: 30,
  durationSeconds: 600,
  episode: {
    id: episodeId,
    episodeNumber: 1,
    movie: { id: movieId, title: movieId, ageRating: null, posterUrl: null },
  },
});

describe('HomeFeedService', () => {
  const recommendations = { forYou: jest.fn(), trending: jest.fn(), similar: jest.fn() };
  const viewingHistory = { listIncomplete: jest.fn() };
  const settings = { get: jest.fn() };
  const service = new HomeFeedService(recommendations as never, viewingHistory as never, settings as never);

  beforeEach(() => {
    jest.clearAllMocks();
    recommendations.forYou.mockResolvedValue([item('r1'), item('r2')]);
    recommendations.trending.mockResolvedValue([item('t1')]);
    viewingHistory.listIncomplete.mockResolvedValue([]);
    settings.get.mockResolvedValue({ guestSimilarAfterMovies: 2 });
  });

  it('gives a member the three sections, with continue watching empty before they watched anything', async () => {
    const feed = await service.getHomeFeed('u1');
    expect(Object.keys(feed)).toEqual(['recommendedForYou', 'trendingMovies', 'continueWatching']);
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

  it('shows a Guest only trending until they watched as many films as the Admin set', async () => {
    const feed = await service.getGuestHomeFeed(['m1']);
    expect(feed).toEqual({ trendingMovies: [item('t1')], similarMovies: [] });
    expect(recommendations.similar).not.toHaveBeenCalled();
  });

  it('adds films similar to what the Guest watched, without the watched ones or duplicates', async () => {
    recommendations.similar.mockImplementation((id: string) =>
      Promise.resolve(id === 'm1' ? [item('s1'), item('m2'), item('s2')] : [item('s1'), item('s3')]),
    );
    const feed = await service.getGuestHomeFeed(['m1', 'm2', 'm1']);
    expect(feed.similarMovies.map((s) => s.movieId)).toEqual(['s1', 's3', 's2']);
  });
});
