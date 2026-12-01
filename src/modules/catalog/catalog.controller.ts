import { Controller, Get, Param, ParseEnumPipe, ParseIntPipe, ParseUUIDPipe, Query } from '@nestjs/common';
import { MovieProjectType } from '@prisma/client';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Paginate, type PaginateQuery } from '@nestarc/pagination';
import { CatalogService } from './catalog.service';

const ID = new ParseUUIDPipe({ version: '4' });

@ApiTags('catalog')
@ApiBearerAuth()
@Controller()
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('movies')
  @ApiQuery({ name: 'genreId', required: false })
  @ApiQuery({ name: 'projectType', required: false, enum: MovieProjectType })
  @ApiOperation({
    summary: 'Movies with at least one released episode; search, filter by genre, format and age rating',
  })
  movies(
    @Paginate() query: PaginateQuery,
    @Query('genreId', new ParseUUIDPipe({ optional: true })) genreId?: string,
    @Query('projectType', new ParseEnumPipe(MovieProjectType, { optional: true })) projectType?: MovieProjectType,
  ) {
    return this.catalog.listMovies(query, genreId, projectType);
  }

  // Declared before movies/:movieId so "ranking" is not read as an id.
  @Get('movies/ranking')
  @ApiOperation({ summary: 'Listed movies ranked by plays, most first' })
  ranking() {
    return this.catalog.ranking();
  }

  @Get('movies/:movieId')
  @ApiOperation({ summary: 'A listed movie with its seasons' })
  movie(@Param('movieId', ID) movieId: string) {
    return this.catalog.movie(movieId);
  }

  @Get('movies/:movieId/seasons')
  seasons(@Param('movieId', ID) movieId: string) {
    return this.catalog.seasons(movieId);
  }

  @Get('movies/:movieId/episodes')
  @ApiQuery({ name: 'season', required: false, type: Number })
  @ApiOperation({ summary: 'Released episodes, with free-starter flag, AI label and the under-maintenance notice' })
  episodes(
    @Param('movieId', ID) movieId: string,
    @Query('season', new ParseIntPipe({ optional: true })) season?: number,
  ) {
    return this.catalog.episodes(movieId, season);
  }

  @Get('episodes/:episodeId')
  @ApiOperation({ summary: 'A released episode, or one under maintenance (BR-56)' })
  episode(@Param('episodeId', ID) episodeId: string) {
    return this.catalog.episode(episodeId);
  }
}
