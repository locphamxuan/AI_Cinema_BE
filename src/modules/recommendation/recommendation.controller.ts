import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Paginate, PaginateDefaults, type PaginateQuery } from '@nestarc/pagination';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RecommendationService } from './recommendation.service';
import { RecommendationResponseDto } from './dto/recommendation.response.dto';

@ApiTags('recommendations')
@ApiBearerAuth()
@Controller('recommendations')
export class RecommendationController {
  constructor(private readonly recommendations: RecommendationService) {}

  @Get('for-you')
  @ApiOperation({ summary: 'Personalized recommendations; T18 filtered by the age gate (BR-68)' })
  @ApiOkResponse({ type: [RecommendationResponseDto] })
  forYou(@CurrentUser() user: AuthenticatedUser, @Paginate() query: PaginateQuery) {
    return this.recommendations.forYou(user.id, query);
  }

  @Get('trending')
  @ApiOperation({ summary: 'Trending AI sample films from the R2 catalog, age-gated for cold starts' })
  @ApiOkResponse({ type: [RecommendationResponseDto] })
  trending(@CurrentUser() user: AuthenticatedUser, @Paginate() query: PaginateQuery) {
    return this.recommendations.trending(user.id, query);
  }

  @Get('similar/:movieId')
  @PaginateDefaults({ defaultLimit: 12 })
  @ApiOperation({ summary: 'Movies similar to one movie (genres, popularity); T18 only for adults (BR-68)' })
  @ApiOkResponse({ type: [RecommendationResponseDto] })
  similar(
    @Param('movieId', ParseUUIDPipe) movieId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Paginate() query: PaginateQuery,
  ) {
    return this.recommendations.similar(movieId, user.id, query);
  }

  @Get('after/:movieId')
  @PaginateDefaults({ defaultLimit: 12 })
  @ApiOperation({
    summary:
      'AI suggestions under the player once a movie ends: close to it and to the member viewing behavior (BR-68)',
  })
  @ApiOkResponse({ type: [RecommendationResponseDto] })
  after(
    @Param('movieId', ParseUUIDPipe) movieId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Paginate() query: PaginateQuery,
  ) {
    return this.recommendations.after(movieId, user.id, query);
  }
}
