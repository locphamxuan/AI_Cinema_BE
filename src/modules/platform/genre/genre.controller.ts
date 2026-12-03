import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { PERMISSION } from 'src/common/auth/permissions';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiPaginatedResponse, Paginate, type PaginateQuery } from '@nestarc/pagination';
import { GenreDto } from './dto/genre.dto';
import { CreateGenreRequestDto } from './dto/create-genre.request.dto';
import { GenreService } from './genre.service';

@ApiTags('genres')
@Controller('genres')
export class GenreController {
  constructor(private readonly genreService: GenreService) {}

  @Get()
  @ApiBearerAuth()
  @ApiPaginatedResponse(GenreDto)
  async findAll(@Paginate() query: PaginateQuery) {
    return this.genreService.findAll(query);
  }

  @Post()
  @ApiBearerAuth()
  @RequirePermission(PERMISSION.GENRE_MANAGE)
  @ApiOperation({
    summary: 'Add a genre the list does not have yet (Content Reviewer, when creating a project)',
    description: 'A name that already exists, ignoring case, returns that genre instead of a duplicate.',
  })
  async create(@Body() dto: CreateGenreRequestDto) {
    return this.genreService.create(dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @RequirePermission(PERMISSION.PLATFORM_SETTINGS_MANAGE)
  @ApiOperation({
    summary: 'Admin: delete a genre for good',
    description:
      'Every film loses the genre, released ones included, and members stop following it; nobody is notified (03/12/2026).',
  })
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.genreService.remove(id);
  }
}
