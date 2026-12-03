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
    prisma.genre.findFirst.mockResolvedValue({ id: 'kinh-di', name: 'Kinh dị' });

    await expect(service.create({ name: 'KINH DỊ' })).resolves.toEqual({ id: 'kinh-di', name: 'Kinh dị' });
    expect(prisma.genre.create).not.toHaveBeenCalled();
  });
});

describe('GenreService.remove', () => {
  const tx = {
    genre: { findUnique: jest.fn(), delete: jest.fn() },
    movieGenre: { deleteMany: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((work: (db: typeof tx) => Promise<unknown>) => work(tx)) };
  const service = new GenreService(prisma as unknown as PrismaService);

  beforeEach(() => jest.clearAllMocks());

  it('takes the genre off every film, released ones included, then deletes it', async () => {
    tx.genre.findUnique.mockResolvedValue({ id: 'g1' });

    await service.remove('g1');

    expect(tx.movieGenre.deleteMany).toHaveBeenCalledWith({ where: { genreId: 'g1' } });
    expect(tx.genre.delete).toHaveBeenCalledWith({ where: { id: 'g1' } });
    expect(tx.movieGenre.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.genre.delete.mock.invocationCallOrder[0],
    );
  });

  it('answers 404 for a genre that is not there', async () => {
    tx.genre.findUnique.mockResolvedValue(null);
    await expect(service.remove('nope')).rejects.toMatchObject({ status: 404 });
    expect(tx.genre.delete).not.toHaveBeenCalled();
  });
});
