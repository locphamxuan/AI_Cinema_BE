import { Injectable, NotFoundException } from '@nestjs/common';
import { paginate, PaginateQuery } from '@nestarc/pagination';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { CreateGenreRequestDto } from './dto/create-genre.request.dto';

@Injectable()
export class GenreService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(query: PaginateQuery) {
    return paginate(query, this.prisma.genre, {
      sortableColumns: ['id', 'name', 'description'],
      defaultSortBy: [['name', 'ASC']],
      searchableColumns: ['name', 'description'],
      filterableColumns: {
        name: ['$eq', '$in'],
      },
    });
  }

  /** Creates the genre, or returns the existing one with the same name (ignoring case). */
  async create(dto: CreateGenreRequestDto) {
    const existing = await this.prisma.genre.findFirst({
      where: { name: { equals: dto.name, mode: 'insensitive' } },
    });
    if (existing) return existing;
    return this.prisma.genre.create({ data: { name: dto.name, description: dto.description } });
  }

  /**
   * Admin (owner, 03/12/2026): deletes the genre. Films keep playing without it, the Mobile app simply stops showing
   * it, and the members who followed it are not told; their preference for it goes with it.
   */
  async remove(id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const genre = await tx.genre.findUnique({ where: { id }, select: { id: true } });
      if (!genre) throw new NotFoundException('Genre not found');
      await tx.movieGenre.deleteMany({ where: { genreId: id } });
      await tx.genre.delete({ where: { id } });
    });
  }
}
