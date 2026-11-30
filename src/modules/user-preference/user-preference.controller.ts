import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { UserPreferenceService } from './user-preference.service';
import { GenrePreferenceDto } from './dto/genre-preference.dto';
import { DeclareGenresRequestDto } from './dto/declare-genres.request.dto';

@ApiTags('preferences')
@Controller('users')
export class UserPreferenceController {
  constructor(private readonly preferences: UserPreferenceService) {}

  @Get('me/preferences')
  @ApiOperation({ summary: 'Genre scores recommendations use: declared genres blended with viewing behaviour' })
  @ApiOkResponse({ type: [GenrePreferenceDto] })
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.preferences.getGenrePreferences(user.id);
  }

  @Get('me/genres')
  @ApiOperation({ summary: 'Genres the member declared; empty means the app should show the genre picker' })
  genres(@CurrentUser() user: AuthenticatedUser) {
    return this.preferences.declaredGenres(user.id);
  }

  @Put('me/genres')
  @ApiOperation({ summary: 'Declare the genres the member likes (onboarding after sign-up, or a later edit)' })
  declare(@CurrentUser() user: AuthenticatedUser, @Body() dto: DeclareGenresRequestDto) {
    return this.preferences.declareGenres(user.id, dto.genreIds);
  }
}
