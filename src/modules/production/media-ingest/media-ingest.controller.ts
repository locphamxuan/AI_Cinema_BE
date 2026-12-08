import { Controller, Get, Inject, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { withPreviewUrls } from 'src/modules/playback/streaming-session/preview-url';
import { MediaIngestService } from './media-ingest.service';

const ID = new ParseUUIDPipe({ version: '4' });

/**
 * The deliveries of an episode, read by the project team. Only the studio delivers (and retries a failed delivery),
 * through /studio-portal, since 08/11/2026. A self-hosted version's `streamUrl` is answered as a signed back-office
 * preview URL: the bucket is reachable only through the playback Worker, which asks a token for every HLS file.
 */
@ApiTags('media-ingest')
@ApiBearerAuth()
@Controller()
export class MediaIngestController {
  constructor(
    private readonly media: MediaIngestService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('episodes/:episodeId/media')
  @ApiOperation({ summary: 'Every delivered version of an episode, newest first, with its processing steps' })
  async list(@Param('episodeId', ID) episodeId: string, @CurrentUser() user: AuthenticatedUser) {
    return withPreviewUrls(this.config, user.id, await this.media.list(episodeId, user));
  }

  @Get('media-assets/:mediaAssetId')
  @ApiOperation({ summary: 'One delivered version with its processing steps' })
  async get(@Param('mediaAssetId', ID) mediaAssetId: string, @CurrentUser() user: AuthenticatedUser) {
    const [asset] = withPreviewUrls(this.config, user.id, [await this.media.get(mediaAssetId, user)]);
    return asset;
  }
}
