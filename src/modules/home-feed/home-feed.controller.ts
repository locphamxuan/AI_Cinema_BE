import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { Public } from 'src/common/decorators/public.decorator';
import { HomeFeedService } from './home-feed.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_WATCHED = 20;

@ApiTags('home-feed')
@Controller('home-feed')
export class HomeFeedController {
  constructor(private readonly homeFeed: HomeFeedService) {}

  @Get()
  @ApiOperation({ summary: 'Member Home: recommended for you, trending and, once they watched, continue watching' })
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.homeFeed.getHomeFeed(user.id);
  }

  @Get('guest')
  @Public()
  @ApiOperation({ summary: 'Guest Home: trending, plus similar films once the Guest watched enough (Admin setting)' })
  @ApiQuery({
    name: 'watched',
    required: false,
    description: 'Comma-separated ids of the films watched on this device',
  })
  guest(@Query('watched') watched?: string) {
    const ids = (watched ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => UUID.test(id))
      .slice(0, MAX_WATCHED);
    return this.homeFeed.getGuestHomeFeed(ids);
  }
}
