import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { PERMISSION } from 'src/common/auth/permissions';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ApiPaginatedResponse, Paginate, type PaginateQuery } from '@nestarc/pagination';
import { GenreDto } from './dto/genre.dto';
import { CreateGenreRequestDto } from './dto/create-genre.request.dto';
import { MergeGenreRequestDto } from './dto/merge-genre.request.dto';
import { UpdateGenreRequestDto } from './dto/update-genre.request.dto';
import { GENRE_STATUS, parseGenreStatus } from './dto/genre-list.query.dto';
import { GenreService } from './genre.service';

@ApiTags('genres')
@Controller('genres')
export class GenreController {
  constructor(private readonly genreService: GenreService) {}

  @Get()
  @ApiBearerAuth()
  @ApiPaginatedResponse(GenreDto)
  @ApiQuery({
    name: 'status',
    required: false,
    enum: GENRE_STATUS,
    description: 'Default active (what pickers offer).',
  })
  async findAll(@Paginate() query: PaginateQuery, @Query('status') status?: string) {
    return this.genreService.findAll(query, parseGenreStatus(status));
  }

  @Post()
  @ApiBearerAuth()
  @RequirePermission(PERMISSION.GENRE_MANAGE)
  @ApiOperation({
    summary: 'Add a genre the list does not have yet (Content Reviewer, when creating a project)',
    description: 'A name that already exists, ignoring case, returns that genre; an archived one answers 409.',
  })
  async create(@CurrentUser('id') actorId: string, @Body() dto: CreateGenreRequestDto) {
    return this.genreService.create(actorId, dto);
  }

  @Patch(':id')
  @ApiBearerAuth()
  @RequirePermission(PERMISSION.PLATFORM_SETTINGS_MANAGE)
  @ApiOperation({
    summary: 'Admin: rename a genre or edit its description',
    description: 'Films keep the same genre; a name another genre has (ignoring case) answers 409 GENRE_NAME_TAKEN.',
  })
  async update(
    @CurrentUser('id') actorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateGenreRequestDto,
  ) {
    return this.genreService.update(actorId, id, dto);
  }

  @Post(':id/archive')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @RequirePermission(PERMISSION.PLATFORM_SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Admin: stop offering a genre; films that have it keep it' })
  async archive(@CurrentUser('id') actorId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.genreService.archive(actorId, id);
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @RequirePermission(PERMISSION.PLATFORM_SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Admin: offer an archived genre again' })
  async restore(@CurrentUser('id') actorId: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.genreService.restore(actorId, id);
  }

  @Post(':id/merge')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @RequirePermission(PERMISSION.PLATFORM_SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Admin: move the films and member preferences of a genre to another, then delete it' })
  async merge(
    @CurrentUser('id') actorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MergeGenreRequestDto,
  ): Promise<void> {
    await this.genreService.merge(actorId, id, dto.targetId);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @RequirePermission(PERMISSION.PLATFORM_SETTINGS_MANAGE)
  @ApiOperation({
    summary: 'Admin: delete a genre no film carries',
    description: 'A genre still on films answers 409 GENRE_IN_USE with the film count; archive or merge it instead.',
  })
  async remove(@CurrentUser('id') actorId: string, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.genreService.remove(actorId, id);
  }
}
