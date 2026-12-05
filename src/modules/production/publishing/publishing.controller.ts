import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import {
  PublishEpisodeRequestDto,
  SetAccessFlagsRequestDto,
  SetCoinPriceRequestDto,
  UnpublishRequestDto,
} from './dto/publishing.request.dto';
import { PricingService } from './pricing.service';
import { PublicationService } from './publication.service';
import { ReleaseAllService } from './release-all.service';

const ID = new ParseUUIDPipe({ version: '4' });

@ApiTags('publishing')
@ApiBearerAuth()
@Controller()
export class PublishingController {
  constructor(
    private readonly pricing: PricingService,
    private readonly publications: PublicationService,
    private readonly releases: ReleaseAllService,
  ) {}

  @Patch('episodes/:episodeId/coin-price')
  @RequirePermission(PERMISSION.EPISODE_PRICE)
  @ApiOperation({ summary: 'Set the Coin price; outside the Admin range it is kept and flagged (BR-29, BR-47)' })
  setPrice(
    @Param('episodeId', ID) episodeId: string,
    @Body() dto: SetCoinPriceRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.pricing.setPrice(episodeId, dto.coinPrice, user);
  }

  @Patch('episodes/:episodeId/access-flags')
  @RequirePermission(PERMISSION.EPISODE_PRICE)
  @ApiOperation({ summary: 'Content Manager makes an episode free for members (price cleared) or paid again' })
  setAccessFlags(
    @Param('episodeId', ID) episodeId: string,
    @Body() dto: SetAccessFlagsRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.pricing.setAccessFlags(episodeId, dto, user);
  }

  @Patch('admin/episodes/:episodeId/coin-price')
  @RequirePermission(PERMISSION.PROJECT_OVERSEE)
  @ApiOperation({ summary: 'Admin reprices a listed episode from the film list, in the Admin range' })
  adminSetPrice(
    @Param('episodeId', ID) episodeId: string,
    @Body() dto: SetCoinPriceRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.pricing.setPrice(episodeId, dto.coinPrice, user, 'read');
  }

  @Patch('admin/episodes/:episodeId/access-flags')
  @RequirePermission(PERMISSION.PROJECT_OVERSEE)
  @ApiOperation({ summary: 'Admin makes a listed episode free for members (a paid one is repriced instead)' })
  adminSetAccessFlags(
    @Param('episodeId', ID) episodeId: string,
    @Body() dto: SetAccessFlagsRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.pricing.setAccessFlags(episodeId, dto, user, 'read');
  }

  @Get('episodes/:episodeId/publications')
  @ApiOperation({ summary: 'Every release of an episode, newest first' })
  list(@Param('episodeId', ID) episodeId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.publications.list(episodeId, user);
  }

  @Post('episodes/:episodeId/publications')
  @RequirePermission(PERMISSION.EPISODE_PUBLISH)
  @ApiOperation({ summary: 'Publish now, or schedule (again) at scheduledAt (steps 12–14, BR-19)' })
  publish(
    @Param('episodeId', ID) episodeId: string,
    @Body() dto: PublishEpisodeRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.publications.publish(episodeId, dto, user);
  }

  @Post('projects/:projectId/publications')
  @RequirePermission(PERMISSION.EPISODE_PUBLISH)
  @ApiOperation({ summary: 'Release now every confirmed Final Film of the project once all its episodes are done' })
  releaseAll(@Param('projectId', ID) projectId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.releases.releaseAll(projectId, user);
  }

  @Post('publications/:publicationId/unpublish')
  @HttpCode(200)
  @RequirePermission(PERMISSION.EPISODE_PUBLISH)
  @ApiOperation({ summary: 'Take a published episode down, or cancel a scheduled release' })
  unpublish(
    @Param('publicationId', ID) publicationId: string,
    @Body() dto: UnpublishRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.publications.unpublish(publicationId, dto, user);
  }
}
