import { Module } from '@nestjs/common';
import { AiModule } from 'src/infrastructure/ai/ai.module';
import { MovieEmbeddingJob } from './ai/movie-embedding.job';
import { MovieEmbeddingService } from './ai/movie-embedding.service';
import { AiRerankerService } from './ai/ai-reranker.service';
import { RecommendationLogCleanupJob } from './ai/recommendation-log-cleanup.job';
import { RecommendationWarmJob } from './ai/recommendation-warm.job';
import { RecommendationAiLogService } from './ai/recommendation-ai.log.service';
import { RecommendationAiOrchestrator } from './ai/recommendation-ai.orchestrator';
import { SemanticRecallService } from './ai/semantic-recall.service';
import { TasteProfileJob } from './ai/taste-profile.job';
import { TasteProfileService } from './ai/taste-profile.service';
import { RecommendationAiAdminController } from './ai/recommendation-ai.admin.controller';
import { RecommendationController } from './recommendation.controller';
import { RecommendationService } from './recommendation.service';
import { ViewingHistoryModule } from 'src/modules/viewing-history/viewing-history.module';
import { UserPreferenceModule } from 'src/modules/user-preference/user-preference.module';

@Module({
  imports: [AiModule, ViewingHistoryModule, UserPreferenceModule],
  controllers: [RecommendationController, RecommendationAiAdminController],
  providers: [
    RecommendationService,
    MovieEmbeddingService,
    MovieEmbeddingJob,
    TasteProfileService,
    TasteProfileJob,
    SemanticRecallService,
    RecommendationAiOrchestrator,
    AiRerankerService,
    RecommendationAiLogService,
    RecommendationWarmJob,
    RecommendationLogCleanupJob,
  ],
  exports: [RecommendationService],
})
export class RecommendationModule {}
