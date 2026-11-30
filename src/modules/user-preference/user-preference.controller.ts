import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { UserPreferenceService } from './user-preference.service';
import { GenrePreferenceDto } from './dto/genre-preference.dto';
import { UpdatePreferencesRequestDto } from './dto/update-preferences.request.dto';

@ApiTags('preferences')
@Controller('users')
export class UserPreferenceController {
  constructor(private readonly preferences: UserPreferenceService) {}

  @Get('me/preferences')
  @ApiOperation({ summary: 'Get the member genre preferences' })
  @ApiOkResponse({ type: [GenrePreferenceDto] })
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.preferences.getGenrePreferences(user.id);
  }

  @Put('me/preferences')
  @ApiOperation({ summary: 'Override the member genre preferences' })
  @ApiOkResponse({ type: [GenrePreferenceDto] })
  update(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdatePreferencesRequestDto) {
    return this.preferences.updateGenrePreferences(user.id, dto.preferences);
  }
}
