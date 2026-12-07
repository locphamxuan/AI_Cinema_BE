import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { paginate, PaginateQuery } from '@nestarc/pagination';
import { PrismaService, type PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT, type ContentEvent } from 'src/modules/platform/audit-log/content-events';
import { CreateGenreRequestDto } from './dto/create-genre.request.dto';
import type { GenreStatus } from './dto/genre-list.query.dto';
import { UpdateGenreRequestDto } from './dto/update-genre.request.dto';

const STATUS_WHERE: Record<GenreStatus, object> = {
  active: { archivedAt: null },
  archived: { archivedAt: { not: null } },
  all: {},
};

/**
 * The shared genre catalog. A genre films already carry is never taken off them: the Admin archives it (pickers stop
 * offering it, films keep it) or merges it into another genre. Only a genre no film carries can be deleted. Every
 * change is written to the audit log in its own transaction (07/12/2026).
 */
@Injectable()
export class GenreService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
  ) {}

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
  async create(actorId: string, dto: CreateGenreRequestDto) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await this.sameName(tx, dto.name);
      if (existing?.archivedAt) throw archivedConflict(existing.name);
      if (existing) return existing;
      const genre = await tx.genre.create({ data: { name: dto.name, description: dto.description } });
      await this.record(tx, CONTENT_EVENT.GENRE_CREATED, genre.id, actorId, { name: genre.name });
      return genre;
    });
  }

  /** Renames the genre or edits its description; films keep pointing at the same genre. */
  async update(actorId: string, id: string, dto: UpdateGenreRequestDto) {
    return this.prisma.$transaction(async (tx) => {
      const before = await this.find(tx, id);
      if (dto.name !== undefined) {
        const clash = await this.sameName(tx, dto.name);
        if (clash && clash.id !== id) {
          throw new ConflictException({
            message: `A genre named "${clash.name}" already exists; merge into it instead`,
            details: { reason: 'GENRE_NAME_TAKEN' },
          });
        }
      }
      const description = dto.description === undefined ? undefined : dto.description || null;
      const genre = await tx.genre.update({ where: { id }, data: { name: dto.name, description } });
      await this.record(tx, CONTENT_EVENT.GENRE_UPDATED, id, actorId, {
        from: { name: before.name, description: before.description },
        to: { name: genre.name, description: genre.description },
      });
      return genre;
    });
  }

  /** Stops offering the genre in the pickers; every film that has it keeps it. */
  async archive(actorId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const genre = await this.find(tx, id);
      const updated = await tx.genre.update({ where: { id }, data: { archivedAt: new Date() } });
      await this.record(tx, CONTENT_EVENT.GENRE_ARCHIVED, id, actorId, {
        name: genre.name,
        movieCount: await tx.movieGenre.count({ where: { genreId: id } }),
      });
      return updated;
    });
  }

  async restore(actorId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const genre = await this.find(tx, id);
      const updated = await tx.genre.update({ where: { id }, data: { archivedAt: null } });
      await this.record(tx, CONTENT_EVENT.GENRE_RESTORED, id, actorId, { name: genre.name });
      return updated;
    });
  }

  /**
   * Moves the films and the member preferences of `id` to `targetId` (a member who followed both keeps the higher
   * score), then deletes `id`. A film never gains a genre count, so the five-genre cap still holds.
   */
  async merge(actorId: string, id: string, targetId: string): Promise<void> {
    if (id === targetId) throw new BadRequestException('Pick another genre to merge into');
    await this.prisma.$transaction(async (tx) => {
      const source = await this.find(tx, id);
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
      // Filed under the target: the merged genre's id no longer exists.
      await this.record(tx, CONTENT_EVENT.GENRE_MERGED, targetId, actorId, {
        from: { id, name: source.name },
        into: target.name,
        movieCount: films.length,
        memberCount: prefs.length,
      });
    });
  }

  /** Deletes a genre no film carries; one in use answers 409 with the film count, to be archived or merged instead. */
  async remove(actorId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const genre = await this.find(tx, id);
      const movieCount = await tx.movieGenre.count({ where: { genreId: id } });
      if (movieCount > 0) {
        throw new ConflictException({
          message: 'The genre is still on films; archive it or merge it into another genre',
          details: { reason: 'GENRE_IN_USE', movieCount },
        });
      }
      await tx.genre.delete({ where: { id } });
      await this.record(tx, CONTENT_EVENT.GENRE_DELETED, id, actorId, { name: genre.name });
    });
  }

  private record(
    tx: PrismaTx,
    action: ContentEvent,
    entityId: string,
    actorId: string,
    payload: Record<string, unknown>,
  ) {
    return this.auditLog.record({ action, entityType: 'Genre', entityId, projectId: null, actorId, payload }, tx);
  }

  private sameName(db: PrismaService | PrismaTx, name: string) {
    return db.genre.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
  }

  private async find(db: PrismaService | PrismaTx, id: string) {
    const genre = await db.genre.findUnique({
      where: { id },
      select: { id: true, name: true, description: true, archivedAt: true },
    });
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
