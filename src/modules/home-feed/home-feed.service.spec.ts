import { HomeFeedService } from './home-feed.service';

describe('HomeFeedService', () => {
  const recommendations = {
    forYou: jest.fn(),
    trending: jest.fn(),
  };
  const viewingHistory = { listIncomplete: jest.fn() };
  const service = new HomeFeedService(recommendations as never, viewingHistory as never);

  beforeEach(() => {
    jest.clearAllMocks();
    recommendations.forYou.mockResolvedValue([
      { movieId: 'f1', accessType: 'FREE', score: 0.9 },
      { movieId: 'p1', accessType: 'PREMIUM', score: 0.8 },
    ]);
    recommendations.trending.mockResolvedValue([{ movieId: 't1', accessType: 'FREE', score: 0.7 }]);
    viewingHistory.listIncomplete.mockResolvedValue([]);
  });

  it('builds home feed sections', async () => {
    const feed = await service.getHomeFeed('u1');
    expect(feed.recommendedForYou).toHaveLength(2);
    expect(feed.freeMoviesForYou).toHaveLength(1);
    expect(feed.premiumPicks).toHaveLength(1);
    expect(feed.trendingMovies).toHaveLength(1);
    expect(feed.continueWatching).toEqual([]);
  });
});
