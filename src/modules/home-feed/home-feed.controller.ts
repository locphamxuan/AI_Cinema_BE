import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { HomeFeedService } from './home-feed.service';

@ApiTags('home-feed')
@ApiBearerAuth()
@Controller('home-feed')
export class HomeFeedController {
  constructor(private readonly homeFeed: HomeFeedService) {}

  @Get()
  @ApiOperation({ summary: 'Member Home: recommended for you, trending and, once they watched, continue watching' })
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.homeFeed.getHomeFeed(user.id);
  }
}
