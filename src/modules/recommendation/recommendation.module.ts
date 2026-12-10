import { Module } from '@nestjs/common';
import { AiModule } from 'src/infrastructure/ai/ai.module';
import { MovieEmbeddingJob } from './ai/movie-embedding.job';
import { MovieEmbeddingService } from './ai/movie-embedding.service';
import { RecommendationAiAdminController } from './ai/recommendation-ai.admin.controller';
import { RecommendationController } from './recommendation.controller';
import { RecommendationService } from './recommendation.service';
import { ViewingHistoryModule } from 'src/modules/viewing-history/viewing-history.module';
import { UserPreferenceModule } from 'src/modules/user-preference/user-preference.module';

@Module({
  imports: [AiModule, ViewingHistoryModule, UserPreferenceModule],
  controllers: [RecommendationController, RecommendationAiAdminController],
  providers: [RecommendationService, MovieEmbeddingService, MovieEmbeddingJob],
  exports: [RecommendationService],
})
export class RecommendationModule {}
