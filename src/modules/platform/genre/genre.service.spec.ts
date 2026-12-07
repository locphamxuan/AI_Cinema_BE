import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { GenreService } from './genre.service';

describe('GenreService.create', () => {
  const prisma = { genre: { findFirst: jest.fn(), create: jest.fn() } };
  const service = new GenreService(prisma as unknown as PrismaService);

  beforeEach(() => jest.clearAllMocks());

  it('adds a genre the list does not have', async () => {
    prisma.genre.findFirst.mockResolvedValue(null);
    prisma.genre.create.mockResolvedValue({ id: 'new', name: 'Hậu tận thế' });

    await expect(service.create({ name: 'Hậu tận thế' })).resolves.toEqual({ id: 'new', name: 'Hậu tận thế' });
    expect(prisma.genre.findFirst).toHaveBeenCalledWith({
      where: { name: { equals: 'Hậu tận thế', mode: 'insensitive' } },
    });
  });

  it('returns the existing genre instead of a duplicate differing only in case', async () => {
    prisma.genre.findFirst.mockResolvedValue({ id: 'kinh-di', name: 'Kinh dị', archivedAt: null });

    await expect(service.create({ name: 'KINH DỊ' })).resolves.toMatchObject({ id: 'kinh-di' });
    expect(prisma.genre.create).not.toHaveBeenCalled();
  });

  it('refuses the name of an archived genre', async () => {
    prisma.genre.findFirst.mockResolvedValue({ id: 'cu', name: 'Cũ', archivedAt: new Date() });

    await expect(service.create({ name: 'cũ' })).rejects.toMatchObject({
      status: 409,
      response: { details: { reason: 'GENRE_ARCHIVED' } },
    });
    expect(prisma.genre.create).not.toHaveBeenCalled();
  });
});

describe('GenreService archive / restore / merge / remove', () => {
  const tx = {
    genre: { findUnique: jest.fn(), update: jest.fn(), delete: jest.fn() },
    movieGenre: { count: jest.fn(), findMany: jest.fn(), createMany: jest.fn(), deleteMany: jest.fn() },
    userGenrePreference: { findMany: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() },
  };
  const prisma = { ...tx, $transaction: jest.fn((work: (db: typeof tx) => Promise<unknown>) => work(tx)) };
  const service = new GenreService(prisma as unknown as PrismaService);
  const active = (id: string) => ({ id, name: id, archivedAt: null });

  beforeEach(() => jest.clearAllMocks());

  it('archives and restores a genre without touching the films that carry it', async () => {
    tx.genre.findUnique.mockResolvedValue(active('g1'));

    await service.archive('g1');
    expect(tx.genre.update).toHaveBeenCalledWith({ where: { id: 'g1' }, data: { archivedAt: expect.any(Date) } });
    await service.restore('g1');
    expect(tx.genre.update).toHaveBeenLastCalledWith({ where: { id: 'g1' }, data: { archivedAt: null } });
    expect(tx.movieGenre.deleteMany).not.toHaveBeenCalled();
  });

  it('refuses to delete a genre films still carry, with the film count', async () => {
    tx.genre.findUnique.mockResolvedValue(active('g1'));
    tx.movieGenre.count.mockResolvedValue(3);

    await expect(service.remove('g1')).rejects.toMatchObject({
      status: 409,
      response: { details: { reason: 'GENRE_IN_USE', movieCount: 3 } },
    });
    expect(tx.movieGenre.deleteMany).not.toHaveBeenCalled();
    expect(tx.genre.delete).not.toHaveBeenCalled();
  });

  it('deletes a genre no film carries', async () => {
    tx.genre.findUnique.mockResolvedValue(active('g1'));
    tx.movieGenre.count.mockResolvedValue(0);

    await service.remove('g1');
    expect(tx.genre.delete).toHaveBeenCalledWith({ where: { id: 'g1' } });
  });

  it('answers 404 for a genre that is not there', async () => {
    tx.genre.findUnique.mockResolvedValue(null);
    await expect(service.remove('nope')).rejects.toMatchObject({ status: 404 });
    expect(tx.genre.delete).not.toHaveBeenCalled();
  });

  it('merges the films and preferences into the target, keeping the higher score, then deletes the source', async () => {
    tx.genre.findUnique.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve(active(where.id)));
    tx.movieGenre.findMany.mockResolvedValue([{ movieId: 'm1' }, { movieId: 'm2' }]);
    tx.userGenrePreference.findMany.mockResolvedValue([{ userId: 'u1', genreId: 'src', preferenceScore: 0.8 }]);

    await service.merge('src', 'dst');

    expect(tx.movieGenre.createMany).toHaveBeenCalledWith({
      data: [
        { movieId: 'm1', genreId: 'dst' },
        { movieId: 'm2', genreId: 'dst' },
      ],
      skipDuplicates: true,
    });
    expect(tx.movieGenre.deleteMany).toHaveBeenCalledWith({ where: { genreId: 'src' } });
    expect(tx.userGenrePreference.upsert).toHaveBeenCalledWith({
      where: { userId_genreId: { userId: 'u1', genreId: 'dst' } },
      create: { userId: 'u1', genreId: 'dst', preferenceScore: 0.8 },
      update: {},
    });
    expect(tx.userGenrePreference.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', genreId: 'dst', preferenceScore: { lt: 0.8 } },
      data: { preferenceScore: 0.8 },
    });
    expect(tx.genre.delete).toHaveBeenCalledWith({ where: { id: 'src' } });
  });

  it('refuses to merge a genre into itself or into an archived genre', async () => {
    await expect(service.merge('g1', 'g1')).rejects.toMatchObject({ status: 400 });
    tx.genre.findUnique.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve(where.id === 'dst' ? { id: 'dst', name: 'Cũ', archivedAt: new Date() } : active(where.id)),
    );
    await expect(service.merge('src', 'dst')).rejects.toMatchObject({ status: 409 });
    expect(tx.genre.delete).not.toHaveBeenCalled();
  });
});
