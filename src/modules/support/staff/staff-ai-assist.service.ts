import {
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { SupportAudience, SupportSenderType } from '@prisma/client';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { AccessControlService } from 'src/modules/identity/access-control/access-control.service';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import { SupportAiUnavailableError } from '../ai/ai-errors';
import { SupportAgentService } from '../ai/support-agent.service';
import { redactMemberSecrets } from '../ai/summary.service';
import { SupportMessageService } from '../chat/support-message.service';
import { withBuiltInKnowledge } from '../knowledge/built-in-knowledge';
import { RetrievalService } from '../knowledge/retrieval.service';
import { toolsAllowedBy } from '../ai/tools/tool-permissions';
import { assertNotOthersCase } from './staff-support.service';

/** What the Staff member sees next to the reply box; nothing here reaches the member until Staff sends it. */
export interface StaffAiSuggestion {
  conversationId: string;
  /** Goes into the reply box; empty when the draft was dropped (then `staffNote` says why). */
  draft: string;
  /** For the Staff member only, never sent: what the AI checked, what Staff must do or watch out for. */
  staffNote: string | null;
  confidence: number;
  /** false when the AI found neither an article nor tool data and answered with the scope message. */
  grounded: boolean;
  sources: { articleId: string; title: string; heading: string }[];
  toolsUsed: string[];
  model: string;
}

/**
 * The AI assistant for Staff (2026-11-12): drafts a reply to a support case from the same grounded agent the
 * member chat uses, but with the Staff-only knowledge articles retrieved too and the read-only tools scoped to
 * the case's member. The draft is returned to the Staff member and never stored or sent on its own.
 */
@Injectable()
export class StaffAiAssistService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
    private readonly messages: SupportMessageService,
    private readonly retrieval: RetrievalService,
    private readonly agent: SupportAgentService,
    private readonly settings: PlatformSettingService,
    private readonly accessControl: AccessControlService,
  ) {}

  async suggest(conversationId: string, user: AuthenticatedUser, question?: string): Promise<StaffAiSuggestion> {
    const conversation = await this.prisma.supportConversation.findUnique({ where: { id: conversationId } });
    if (!conversation) throw new NotFoundException('Support case not found');
    // 21/12/2026: drafting reads the member's data, so it follows the same rules as answering the case.
    assertNotOthersCase(conversation, user);
    const allowedTools = toolsAllowedBy(await this.accessControl.permissionsOf(user.role));

    const history = await this.messages.recentForAi(conversationId, this.config.support.aiHistoryMessages);
    const lastMember = [...history].reverse().find((m) => m.senderType === SupportSenderType.MEMBER)?.content;
    const message = question?.trim() || lastMember;
    if (!message) {
      throw new UnprocessableEntityException({
        message: 'There is no member message to answer yet; ask the assistant a question instead',
        details: { reason: 'NOTHING_TO_ANSWER' },
      });
    }
    const query = [...history.slice(-3).map((m) => m.content), question ?? ''].join('\n');
    const [retrieved, platformFacts] = await Promise.all([
      this.retrieval
        .retrieve(query, { audience: SupportAudience.STAFF })
        .then((found) => withBuiltInKnowledge(query, found)),
      this.platformFacts(),
    ]);

    try {
      const reply = await this.agent.reply({
        conversationId,
        memberId: conversation.memberId,
        message,
        history: history.map(({ senderType, content }) => ({ senderType, content })),
        platformFacts,
        retrieved,
        audience: 'STAFF',
        allowedTools,
      });
      const toolsUsed = reply.metadata.toolCalls.map((call) => call.name);
      const toolData = reply.metadata.toolCalls.some((c) => (c.result as { ok?: boolean } | null)?.ok === true);
      return {
        conversationId,
        draft: redactMemberSecrets(reply.reply),
        staffNote: reply.handoffSummary ? redactMemberSecrets(reply.handoffSummary) : null,
        confidence: reply.confidence,
        grounded: retrieved.length > 0 || toolData,
        sources: reply.metadata.sources,
        toolsUsed,
        model: reply.metadata.model,
      };
    } catch (error) {
      if (error instanceof SupportAiUnavailableError) {
        throw new ServiceUnavailableException({
          message: 'The AI assistant is not available right now',
          details: { reason: 'AI_UNAVAILABLE', cause: error.cause },
        });
      }
      throw error;
    }
  }

  private async platformFacts(): Promise<Record<string, unknown>> {
    const s = await this.settings.get();
    return {
      coinRateVnd: s.coinRateVnd,
      bonusCoinsNeverExpire: true,
      subscriptionCancelWindowHours: s.subscriptionCancelWindowHours,
      refundOnRemoval: s.refundOnRemoval,
    };
  }
}
