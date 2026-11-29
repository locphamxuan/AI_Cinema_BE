import { Module } from '@nestjs/common';
import { HomeFeedController } from './home-feed.controller';
import { HomeFeedService } from './home-feed.service';
import { RecommendationModule } from 'src/modules/recommendation/recommendation.module';
import { ViewingHistoryModule } from 'src/modules/viewing-history/viewing-history.module';

@Module({
  imports: [RecommendationModule, ViewingHistoryModule],
  controllers: [HomeFeedController],
  providers: [HomeFeedService],
  exports: [HomeFeedService],
})
export class HomeFeedModule {}
