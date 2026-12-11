import { Module } from '@nestjs/common';
import { AiModule } from 'src/infrastructure/ai/ai.module';
import { AccessDecisionModule } from 'src/modules/episode-access/access-decision/access-decision.module';
import { MembershipPlanModule } from 'src/modules/episode-access/membership-plan/membership-plan.module';
import { CatalogModule } from 'src/modules/catalog/catalog.module';
import { PlatformSettingModule } from 'src/modules/platform/platform-setting/platform-setting.module';
import { SupportAgentService } from './ai/support-agent.service';
import { GuardrailsService } from './ai/guardrails';
import { IntentRouterService } from './ai/intent-router';
import { PromptBuilderService } from './ai/prompt-builder';
import { SummaryService } from './ai/summary.service';
import { ActivityTools } from './ai/tools/activity-tools';
import { RecommendationModule } from 'src/modules/recommendation/recommendation.module';
import { DailyRewardModule } from 'src/modules/episode-access/daily-reward/daily-reward.module';
import { DeviceModule } from 'src/modules/playback/device/device.module';
import { HandoffSummaryAiService } from './ai/handoff-summary-ai.service';
import { SupportTools } from './ai/tools/support-tools.service';
import { EscalationService } from './chat/escalation.service';
import { MemberSupportController } from './chat/member-support.controller';
import { ResolutionService } from './chat/resolution.service';
import { SupportAiTurnService } from './chat/support-ai-turn.service';
import { SupportChatService } from './chat/support-chat.service';
import { SupportConversationService } from './chat/support-conversation.service';
import { SupportMessageService } from './chat/support-message.service';
import { SupportTurnLockService } from './chat/support-turn-lock.service';
import { ChunkingService } from './knowledge/chunking.service';
import { KnowledgeController } from './knowledge/knowledge.controller';
import { KnowledgeIndexJob } from './knowledge/knowledge-index.job';
import { KnowledgeService } from './knowledge/knowledge.service';
import { RetrievalService } from './knowledge/retrieval.service';
import { SupportRecipientsService } from './staff/support-recipients.service';
import { MemberContextService } from './staff/member-context.service';
import { StaffSupportController } from './staff/staff-support.controller';
import { StaffAiAssistService } from './staff/staff-ai-assist.service';
import { StaffSupportService } from './staff/staff-support.service';
import { SupportAutoCloseSweep } from './support-auto-close.sweep';
import { AiAnswerLogService } from './ai-console/ai-answer-log.service';
import { AiConsoleController } from './ai-console/ai-console.controller';
import { SupportRealtimeGateway } from './realtime/support-realtime.gateway';
import { AiPlaygroundService } from './ai-console/ai-playground.service';

@Module({
  imports: [
    AiModule,
    PlatformSettingModule,
    AccessDecisionModule,
    MembershipPlanModule,
    CatalogModule,
    RecommendationModule,
    DailyRewardModule,
    DeviceModule,
  ],
  controllers: [MemberSupportController, StaffSupportController, KnowledgeController, AiConsoleController],
  providers: [
    SupportRealtimeGateway,
    SupportAgentService,
    PromptBuilderService,
    IntentRouterService,
    GuardrailsService,
    SummaryService,
    ActivityTools,
    HandoffSummaryAiService,
    SupportTools,
    // Conversation core
    SupportChatService,
    SupportAiTurnService,
    SupportConversationService,
    SupportMessageService,
    SupportTurnLockService,
    EscalationService,
    ResolutionService,
    // Staff side
    StaffSupportService,
    StaffAiAssistService,
    MemberContextService,
    SupportRecipientsService,
    // Knowledge / RAG
    KnowledgeService,
    ChunkingService,
    RetrievalService,
    KnowledgeIndexJob,
    // Admin AI console
    AiPlaygroundService,
    AiAnswerLogService,
    SupportAutoCloseSweep,
  ],
  exports: [SupportChatService, SupportConversationService, SupportMessageService, KnowledgeService],
})
export class SupportModule {}
