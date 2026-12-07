import { BadRequestException } from '@nestjs/common';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';

const MAX_GENRES_PER_MOVIE = 5;

/**
 * Checks the genres a Content Manager picked for a project: 1–5 genres of the catalog the Admin manages (a Content
 * Manager cannot add one). An archived genre cannot be picked again; `kept` lists the genres the film already has,
 * which it may keep.
 */
export async function resolveGenreIds(
  db: PrismaService | PrismaTx,
  genreIds: string[] = [],
  kept: string[] = [],
): Promise<string[]> {
  const ids = [...new Set(genreIds)];
  if (ids.length === 0) throw new BadRequestException('Choose at least one genre');
  if (ids.length > MAX_GENRES_PER_MOVIE)
    throw new BadRequestException(`A movie has at most ${MAX_GENRES_PER_MOVIE} genres`);
  const found = await db.genre.findMany({ where: { id: { in: ids } }, select: { id: true, archivedAt: true } });
  if (found.length !== ids.length) throw new BadRequestException('One of the genres does not exist');
  if (found.some((g) => g.archivedAt && !kept.includes(g.id))) {
    throw new BadRequestException({
      message: 'One of the genres is archived and can no longer be picked',
      details: { reason: 'GENRE_ARCHIVED' },
    });
  }
  return ids;
}
