import { Module } from '@nestjs/common';
import { RecommendationController } from './recommendation.controller';
import { RecommendationService } from './recommendation.service';
import { ViewingHistoryModule } from 'src/modules/viewing-history/viewing-history.module';

/** MF-3 extension: the hybrid recommendation engine over the R2-sourced catalog (BR-68). */
@Module({
  imports: [ViewingHistoryModule],
  controllers: [RecommendationController],
  providers: [RecommendationService],
  exports: [RecommendationService],
})
export class RecommendationModule {}
