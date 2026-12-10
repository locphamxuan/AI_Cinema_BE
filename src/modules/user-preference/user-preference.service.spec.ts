import { TASTE_PROFILE_JOB } from 'src/modules/recommendation/ai/taste-profile.service';
import { DECLARED_GENRE_WEIGHT, UserPreferenceService } from './user-preference.service';

const movie = (id: string, ...genres: string[]) => ({ id, genres: genres.map((name) => ({ genre: { name } })) });

describe('UserPreferenceService', () => {
  const prisma = {
    movieLike: { findMany: jest.fn() },
    savedMovie: { findMany: jest.fn() },
    genre: { count: jest.fn() },
    userGenrePreference: { findMany: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn() },
    $transaction: jest.fn((ops: unknown[]) => Promise.all(ops)),
  };
  const viewingHistory = { listForTaste: jest.fn() };
  const queue = { add: jest.fn().mockResolvedValue(undefined) };
  const service = new UserPreferenceService(prisma as never, viewingHistory as never, queue as never);
  const declare = (...names: string[]) =>
    prisma.userGenrePreference.findMany.mockResolvedValue(names.map((name) => ({ genre: { id: `g-${name}`, name } })));

  beforeEach(() => {
    jest.clearAllMocks();
    queue.add.mockResolvedValue(undefined);
    prisma.movieLike.findMany.mockResolvedValue([]);
    prisma.savedMovie.findMany.mockResolvedValue([]);
    viewingHistory.listForTaste.mockResolvedValue([]);
    declare();
  });

  it('uses only the declared genres for a new member with no behaviour', async () => {
    declare('Kinh dị', 'Tình cảm');
    await expect(service.getGenrePreferences('u1')).resolves.toEqual(
      expect.arrayContaining([
        { genre: 'Kinh dị', score: 1 },
        { genre: 'Tình cảm', score: 1 },
      ]),
    );
  });

  it('blends the declared genres with what the member liked once there is a behaviour', async () => {
    declare('Kinh dị');
    prisma.movieLike.findMany.mockResolvedValue([{ movie: movie('m1', 'Hành động') }]);
    const prefs = await service.getGenrePreferences('u1');
    const score = (genre: string) => prefs.find((p) => p.genre === genre)?.score;
    expect(score('Kinh dị')).toBeCloseTo(DECLARED_GENRE_WEIGHT);
    expect(score('Hành động')).toBeGreaterThan(0);
    expect(prefs.map((p) => p.genre)).toEqual(expect.arrayContaining(['Kinh dị', 'Hành động']));
  });

  it('stores the declared genres, replacing the previous choice', async () => {
    prisma.genre.count.mockResolvedValue(2);
    declare('Kinh dị', 'Tình cảm');
    await expect(service.declareGenres('u1', ['g1', 'g2', 'g1'])).resolves.toHaveLength(2);
    expect(prisma.userGenrePreference.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } });
    expect(prisma.userGenrePreference.createMany).toHaveBeenCalledWith({
      data: [
        { userId: 'u1', genreId: 'g1', preferenceScore: 1 },
        { userId: 'u1', genreId: 'g2', preferenceScore: 1 },
      ],
    });
    expect(queue.add).toHaveBeenCalledWith(TASTE_PROFILE_JOB, { userId: 'u1' }, 'taste-u1');
  });

  it('refuses an unknown or archived genre and stores nothing', async () => {
    prisma.genre.count.mockResolvedValue(1);
    await expect(service.declareGenres('u1', ['g1', 'nope'])).rejects.toMatchObject({
      response: { details: { reason: 'UNKNOWN_GENRE' } },
    });
    expect(prisma.genre.count).toHaveBeenCalledWith({ where: { id: { in: ['g1', 'nope'] }, archivedAt: null } });
    expect(prisma.userGenrePreference.deleteMany).not.toHaveBeenCalled();
  });

  it('leaves archived genres out of the declared list', async () => {
    declare('Kinh dị');
    await service.declaredGenres('u1');
    expect(prisma.userGenrePreference.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1', genre: { archivedAt: null } } }),
    );
  });
});
