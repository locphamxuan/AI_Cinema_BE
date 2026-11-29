import { UserPreferenceService } from './user-preference.service';

describe('UserPreferenceService', () => {
  const prisma = {
    movieLike: { findMany: jest.fn() },
    savedMovie: { findMany: jest.fn() },
  };
  const viewingHistory = { listForTaste: jest.fn() };
  const service = new UserPreferenceService(prisma as never, viewingHistory as never);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.movieLike.findMany.mockResolvedValue([]);
    prisma.savedMovie.findMany.mockResolvedValue([]);
    viewingHistory.listForTaste.mockResolvedValue([]);
  });

  it('returns computed preferences', async () => {
    const res = await service.getGenrePreferences('u1');
    expect(Array.isArray(res)).toBe(true);
  });

  it('stores overrides', async () => {
    const res = service.updateGenrePreferences('u1', [{ genre: 'Drama', score: 0.9 }]);
    expect(res).toEqual([{ genre: 'Drama', score: 0.9 }]);
    await expect(service.getGenrePreferences('u1')).resolves.toEqual([{ genre: 'Drama', score: 0.9 }]);
  });
});
