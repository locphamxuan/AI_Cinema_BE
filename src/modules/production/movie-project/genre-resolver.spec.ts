import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { resolveGenreIds } from './genre-resolver';

describe('resolveGenreIds', () => {
  const genre = { findMany: jest.fn(), create: jest.fn() };
  const db = { genre } as unknown as PrismaService;
  const active = (...ids: string[]) => ids.map((id) => ({ id, archivedAt: null }));

  beforeEach(() => jest.clearAllMocks());

  it('accepts 1–5 existing genres, once each, and never adds one', async () => {
    genre.findMany.mockResolvedValue(active('a', 'b'));
    await expect(resolveGenreIds(db, ['a', 'b', 'a'])).resolves.toEqual(['a', 'b']);
    expect(genre.create).not.toHaveBeenCalled();
  });

  it('refuses an unknown id, no genre at all, or more than five', async () => {
    genre.findMany.mockResolvedValue([]);
    await expect(resolveGenreIds(db, ['missing'])).rejects.toThrow(BadRequestException);
    await expect(resolveGenreIds(db, [])).rejects.toThrow('Choose at least one genre');
    await expect(resolveGenreIds(db, ['a', 'b', 'c', 'd', 'e', 'f'])).rejects.toThrow('at most 5');
  });

  it('refuses an archived genre unless the film already has it', async () => {
    genre.findMany.mockResolvedValue([{ id: 'old', archivedAt: new Date() }]);
    await expect(resolveGenreIds(db, ['old'])).rejects.toMatchObject({
      response: { details: { reason: 'GENRE_ARCHIVED' } },
    });
    await expect(resolveGenreIds(db, ['old'], ['old'])).resolves.toEqual(['old']);
  });
});
