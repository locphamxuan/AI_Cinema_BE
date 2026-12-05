import { Injectable } from '@nestjs/common';
import { Prisma, SupportSenderType } from '@prisma/client';
import { paginate, type PaginateQuery } from '@nestarc/pagination';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';

const AI_ANSWER = {
  senderType: SupportSenderType.AI_CHATBOT,
  isInternal: false,
} satisfies Prisma.SupportMessageWhereInput;

interface AnswerRow {
  id: string;
  conversationId: string;
  content: string;
  replyToMessageId: string | null;
  aiMetadata: Prisma.JsonValue;
  createdAt: Date;
  conversation: unknown;
}

interface StoredMetadata {
  confidence?: number;
  resolution?: string;
  model?: string;
  sources?: Array<{ articleId: string; title: string; heading: string }>;
  toolCalls?: Array<{ name: string }>;
}

interface SummaryRow {
  total: bigint;
  handed_off: bigint;
  avg_rating: number | null;
}

/**
 * Chat history of the Admin AI console: every answer the AI gave a member, next to the question it answered.
 * 04/12/2026: the Admin no longer rates answers (the "Tốt / Chưa tốt" verdict was removed).
 */
@Injectable()
export class AiAnswerLogService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: PaginateQuery) {
    const page = await paginate(query, this.prisma.supportMessage, {
      where: AI_ANSWER,
      relations: {
        conversation: {
          select: {
            id: true,
            status: true,
            satisfactionRating: true,
            member: { select: { id: true, fullName: true, email: true } },
          },
        },
      },
      sortableColumns: ['createdAt'],
      defaultSortBy: [['createdAt', 'DESC']],
      searchableColumns: ['content'],
      filterableColumns: {
        conversationId: ['$eq'],
        createdAt: ['$gte', '$lte'],
      },
    });
    const rows = page.data as unknown as AnswerRow[];
    const questionIds = rows.map((row) => row.replyToMessageId).filter((id): id is string => !!id);
    const questions = questionIds.length
      ? await this.prisma.supportMessage.findMany({
          where: { id: { in: questionIds } },
          select: { id: true, content: true },
        })
      : [];
    const questionOf = new Map(questions.map((q) => [q.id, q.content]));
    return { ...page, data: rows.map((row) => this.present(row, questionOf)) };
  }

  /** Counters above the history: how many answers the AI gave, and how many it handed to Staff. */
  async summary() {
    const [row] = await this.prisma.$queryRaw<SummaryRow[]>`
      SELECT count(*) AS total,
             count(*) FILTER (WHERE m.ai_metadata->>'resolution' IN ('NEEDS_HUMAN', 'UNCERTAIN')) AS handed_off,
             (SELECT avg(c.satisfaction_rating)::float FROM support_conversations c
               WHERE c.satisfaction_rating IS NOT NULL) AS avg_rating
        FROM support_messages m
       WHERE m.sender_type = 'AI_CHATBOT' AND m.is_internal = false`;
    return {
      totalAnswers: Number(row?.total ?? 0),
      handedOffToStaff: Number(row?.handed_off ?? 0),
      averageSatisfaction: row?.avg_rating ?? null,
    };
  }

  private present(row: AnswerRow, questionOf: Map<string, string>) {
    const meta = (row.aiMetadata ?? {}) as StoredMetadata;
    return {
      id: row.id,
      conversationId: row.conversationId,
      question: row.replyToMessageId ? (questionOf.get(row.replyToMessageId) ?? null) : null,
      answer: row.content,
      confidence: meta.confidence ?? null,
      resolution: meta.resolution ?? null,
      model: meta.model ?? null,
      sources: meta.sources ?? [],
      toolsUsed: (meta.toolCalls ?? []).map((call) => call.name),
      conversation: row.conversation,
      createdAt: row.createdAt,
    };
  }
}
