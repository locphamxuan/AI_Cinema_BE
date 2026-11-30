import { Module } from '@nestjs/common';
import { HomeFeedController } from './home-feed.controller';
import { HomeFeedService } from './home-feed.service';
import { RecommendationModule } from 'src/modules/recommendation/recommendation.module';
import { ViewingHistoryModule } from 'src/modules/viewing-history/viewing-history.module';
import { PlatformSettingModule } from 'src/modules/platform/platform-setting/platform-setting.module';

@Module({
  imports: [RecommendationModule, ViewingHistoryModule, PlatformSettingModule],
  controllers: [HomeFeedController],
  providers: [HomeFeedService],
  exports: [HomeFeedService],
})
export class HomeFeedModule {}
