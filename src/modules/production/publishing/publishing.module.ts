import { Module } from '@nestjs/common';
import { EntitlementModule } from 'src/modules/episode-access/entitlement/entitlement.module';
import { WatchRoomModule } from 'src/modules/playback/watch-room/watch-room.module';
import { ContentReviewModule } from 'src/modules/production/content-review/content-review.module';
import { MovieProjectModule } from 'src/modules/production/movie-project/movie-project.module';
import { PlatformSettingModule } from 'src/modules/platform/platform-setting/platform-setting.module';
import { EpisodeRevisionService } from './episode-revision.service';
import { FinalFilmController } from './final-film.controller';
import { FinalFilmService } from './final-film.service';
import { PricingService } from './pricing.service';
import { ProjectDeletionController } from './project-deletion.controller';
import { ProjectDeletionService } from './project-deletion.service';
import { PublicationSweepJob } from './publication-sweep.job';
import { PublicationService } from './publication.service';
import { PublishingController } from './publishing.controller';
import { ReleaseAllService } from './release-all.service';

@Module({
  imports: [MovieProjectModule, PlatformSettingModule, ContentReviewModule, EntitlementModule, WatchRoomModule],
  controllers: [PublishingController, FinalFilmController, ProjectDeletionController],
  providers: [
    PricingService,
    PublicationService,
    ReleaseAllService,
    EpisodeRevisionService,
    PublicationSweepJob,
    FinalFilmService,
    ProjectDeletionService,
  ],
})
export class PublishingModule {}
