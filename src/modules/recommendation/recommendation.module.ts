import { Module } from '@nestjs/common';
import { RecommendationController } from './recommendation.controller';
import { RecommendationService } from './recommendation.service';
import { ViewingHistoryModule } from 'src/modules/viewing-history/viewing-history.module';
import { UserPreferenceModule } from 'src/modules/user-preference/user-preference.module';

@Module({
  imports: [ViewingHistoryModule, UserPreferenceModule],
  controllers: [RecommendationController],
  providers: [RecommendationService],
  exports: [RecommendationService],
})
export class RecommendationModule {}
