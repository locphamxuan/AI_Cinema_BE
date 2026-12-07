import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { paginate, PaginateQuery } from '@nestarc/pagination';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { CreateGenreRequestDto } from './dto/create-genre.request.dto';
import type { GenreStatus } from './dto/genre-list.query.dto';

const STATUS_WHERE: Record<GenreStatus, object> = {
  active: { archivedAt: null },
  archived: { archivedAt: { not: null } },
  all: {},
};

/**
 * The shared genre catalog. A genre films already carry is never taken off them: the Admin archives it (pickers stop
 * offering it, films keep it) or merges it into another genre. Only a genre no film carries can be deleted (07/12/2026).
 */
@Injectable()
export class GenreService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(query: PaginateQuery, status: GenreStatus = 'active') {
    const page = await paginate(query, this.prisma.genre, {
      sortableColumns: ['id', 'name', 'description'],
      defaultSortBy: [['name', 'ASC']],
      searchableColumns: ['name', 'description'],
      filterableColumns: { name: ['$eq', '$in'] },
      where: STATUS_WHERE[status],
    });
    const ids = page.data.map((genre) => genre.id);
    const counts = ids.length
      ? await this.prisma.movieGenre.groupBy({ by: ['genreId'], where: { genreId: { in: ids } }, _count: true })
      : [];
    const countOf = new Map(counts.map((row) => [row.genreId, row._count]));
    return { ...page, data: page.data.map((genre) => ({ ...genre, movieCount: countOf.get(genre.id) ?? 0 })) };
  }

  /** Creates the genre, or returns the existing one with the same name (ignoring case); an archived one is refused. */
  async create(dto: CreateGenreRequestDto) {
    const existing = await this.prisma.genre.findFirst({
      where: { name: { equals: dto.name, mode: 'insensitive' } },
    });
    if (existing?.archivedAt) throw archivedConflict(existing.name);
    if (existing) return existing;
    return this.prisma.genre.create({ data: { name: dto.name, description: dto.description } });
  }

  /** Stops offering the genre in the pickers; every film that has it keeps it. */
  async archive(id: string) {
    await this.find(this.prisma, id);
    return this.prisma.genre.update({ where: { id }, data: { archivedAt: new Date() } });
  }

  async restore(id: string) {
    await this.find(this.prisma, id);
    return this.prisma.genre.update({ where: { id }, data: { archivedAt: null } });
  }

  /**
   * Moves the films and the member preferences of `id` to `targetId` (a member who followed both keeps the higher
   * score), then deletes `id`. A film never gains a genre count, so the five-genre cap still holds.
   */
  async merge(id: string, targetId: string): Promise<void> {
    if (id === targetId) throw new BadRequestException('Pick another genre to merge into');
    await this.prisma.$transaction(async (tx) => {
      await this.find(tx, id);
      const target = await this.find(tx, targetId);
      if (target.archivedAt) throw archivedConflict(target.name);

      const films = await tx.movieGenre.findMany({ where: { genreId: id }, select: { movieId: true } });
      await tx.movieGenre.createMany({
        data: films.map(({ movieId }) => ({ movieId, genreId: targetId })),
        skipDuplicates: true,
      });
      await tx.movieGenre.deleteMany({ where: { genreId: id } });

      const prefs = await tx.userGenrePreference.findMany({ where: { genreId: id } });
      for (const pref of prefs) {
        await tx.userGenrePreference.upsert({
          where: { userId_genreId: { userId: pref.userId, genreId: targetId } },
          create: { userId: pref.userId, genreId: targetId, preferenceScore: pref.preferenceScore },
          update: {},
        });
        await tx.userGenrePreference.updateMany({
          where: { userId: pref.userId, genreId: targetId, preferenceScore: { lt: pref.preferenceScore } },
          data: { preferenceScore: pref.preferenceScore },
        });
      }
      await tx.genre.delete({ where: { id } });
    });
  }

  /** Deletes a genre no film carries; one in use answers 409 with the film count, to be archived or merged instead. */
  async remove(id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.find(tx, id);
      const movieCount = await tx.movieGenre.count({ where: { genreId: id } });
      if (movieCount > 0) {
        throw new ConflictException({
          message: 'The genre is still on films; archive it or merge it into another genre',
          details: { reason: 'GENRE_IN_USE', movieCount },
        });
      }
      await tx.genre.delete({ where: { id } });
    });
  }

  private async find(db: PrismaService | PrismaTx, id: string) {
    const genre = await db.genre.findUnique({ where: { id }, select: { id: true, name: true, archivedAt: true } });
    if (!genre) throw new NotFoundException('Genre not found');
    return genre;
  }
}

function archivedConflict(name: string) {
  return new ConflictException({
    message: `The genre "${name}" is archived; ask an Admin to restore it`,
    details: { reason: 'GENRE_ARCHIVED' },
  });
}
