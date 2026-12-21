import { SupportEscalationReason } from '@prisma/client';
import type { AgentOutput } from './agent-output';
import type { GuardrailsService } from './guardrails';
import type { PromptBuilderService } from './prompt-builder';
import type { SupportAgentReply, SupportAgentToolCall, SupportAgentTurn, TokenUsage } from './support-agent.service';

/** Plan §3.5: blocked or low-confidence text never reaches the member as a confident answer. */
export function applyGuardrails(
  output: AgentOutput,
  turn: SupportAgentTurn,
  guardrails: GuardrailsService,
  promptBuilder: PromptBuilderService,
): AgentOutput {
  if (guardrails.asksAboutAnotherAccount(turn.message)) {
    return {
      reply: OTHER_ACCOUNT_REPLY,
      resolution: 'ANSWERED',
      confidence: 1,
      quickReplies: [],
      ...(turn.audience === 'STAFF' ? { handoffSummary: STAFF_NOTE.otherAccount } : {}),
    };
  }
  const verdict = guardrails.check(output.reply, output.confidence);
  if (verdict.action === 'proceed') return output;
  // Staff gets no member-facing hand-off text in the reply box, only why the draft was dropped.
  if (turn.audience === 'STAFF') {
    return {
      reply: '',
      resolution: 'UNCERTAIN',
      confidence: verdict.action === 'block' ? 0 : output.confidence,
      handoffSummary: staffNoteFor(verdict.reason),
      quickReplies: [],
    };
  }

  if (verdict.action === 'block') {
    return {
      reply: 'Mình không thể xử lý yêu cầu này qua trợ lý AI. Mình sẽ chuyển bạn đến nhân viên hỗ trợ.',
      resolution: 'NEEDS_HUMAN',
      confidence: 0,
      escalationReason: SupportEscalationReason.STAFF_NEEDED,
      handoffSummary: promptBuilder.buildEscalationSummary({
        reason: turn.message,
        verifiedFacts: {},
        steps: [],
        currentResult: `Guardrail đã chặn câu trả lời của AI (${verdict.reason ?? 'unsafe output'}).`,
        suggestion: 'Nhân viên kiểm tra yêu cầu và phản hồi trực tiếp cho thành viên.',
      }),
      quickReplies: [],
    };
  }

  return {
    reply: 'Mình chưa chắc chắn về câu trả lời này. Mình sẽ chuyển bạn đến nhân viên hỗ trợ để kiểm tra chính xác.',
    resolution: 'NEEDS_HUMAN',
    confidence: output.confidence,
    escalationReason: output.escalationReason ?? SupportEscalationReason.INSUFFICIENT_INFO,
    handoffSummary:
      output.handoffSummary ??
      promptBuilder.buildEscalationSummary({
        reason: turn.message,
        verifiedFacts: {},
        steps: [],
        currentResult: `AI trả lời với confidence thấp (${output.confidence}).`,
        suggestion: 'Nhân viên xác minh thông tin trước khi trả lời.',
      }),
    quickReplies: [],
  };
}

/** What Staff reads beside the reply box when the AI draft was dropped or needs care (21/12/2026). */
export const STAFF_NOTE = {
  otherAccount:
    'Thành viên hỏi về một tài khoản khác. Không tra cứu, xác nhận hay nêu thông tin của tài khoản đó; mời chủ tài khoản tự đăng nhập và liên hệ.',
  secret:
    'AI định xin mật khẩu, mã xác nhận hoặc số thẻ của thành viên nên bản nháp đã bị bỏ. Không bao giờ xin các thông tin này; nếu thành viên đã gửi, khuyên họ đổi mật khẩu ngay.',
  contact:
    'Bản nháp có email hoặc số điện thoại cá nhân nên đã bị bỏ. Xem thông tin liên hệ ở mục Tài khoản (nếu có quyền), không chép vào tin nhắn.',
  promise:
    'Bản nháp hứa hoàn Xu, tặng Xu hoặc đổi gói thay hệ thống nên đã bị bỏ. Hoàn Xu một giao dịch là việc của Quản trị viên trong hệ thống; chỉ báo thành viên sau khi đã làm.',
  unsure:
    'AI không đủ tài liệu hoặc dữ liệu để soạn bản nháp chắc chắn. Kiểm tra dữ liệu thành viên ở bảng bên cạnh trước khi trả lời.',
} as const;

function staffNoteFor(reason: string | undefined): string {
  if (reason === 'asks for a secret') return STAFF_NOTE.secret;
  if (reason === 'discloses personal contact details') return STAFF_NOTE.contact;
  if (reason === 'promises an action the AI cannot take') return STAFF_NOTE.promise;
  return STAFF_NOTE.unsure;
}

/** 04/12/2026: the AI never reads, confirms or looks up another account, even for a relative of its owner. */
export const OTHER_ACCOUNT_REPLY =
  'Vì bảo mật, mình chỉ hỗ trợ thông tin của chính tài khoản bạn đang đăng nhập. Mình không thể tra cứu hay cung cấp ' +
  'thông tin của tài khoản khác. Chủ tài khoản đó cần tự đăng nhập AI Cinema và hỏi Trợ lý AI.';

/** What the assistant says when a question is outside AI Cinema (audit 2026-11-12). */
export const OUT_OF_SCOPE_REPLY =
  'Mình là Trợ lý AI của AI Cinema nên chỉ hỗ trợ các câu hỏi về tài khoản, ví Xu và giao dịch, gói Tháng, mở khóa tập, ' +
  'điểm danh, thiết bị, xem phim, phim trên AI Cinema (phim nhiều lượt xem, phim đề xuất, tập sắp ra) và xem nhóm. ' +
  'Bạn cần hỗ trợ vấn đề nào trong số này?';

/**
 * Server-side scope gate (audit 2026-11-12): the system prompt asks the model to answer only from
 * the knowledge base and the tools, but nothing enforced it — with no article retrieved and no
 * tool called, a confident ANSWERED reply could only come from the model's own training data
 * (general knowledge, other platforms, made-up policies). Such a reply is replaced by the scope
 * message; escalations pass through untouched so Staff still sees them.
 */
export function applyScopeGate(
  output: AgentOutput,
  turn: Pick<SupportAgentTurn, 'retrieved'>,
  toolCalls: SupportAgentToolCall[],
): AgentOutput {
  if (output.resolution !== 'ANSWERED' && output.resolution !== 'RESOLVED_SUGGESTED') return output;
  const grounded =
    turn.retrieved.length > 0 || toolCalls.some((call) => (call.result as { ok?: boolean } | null)?.ok === true);
  if (grounded) return output;
  return { ...output, reply: OUT_OF_SCOPE_REPLY, resolution: 'ANSWERED', handoffSummary: undefined, quickReplies: [] };
}

export function fallbackReply(
  turn: SupportAgentTurn,
  startedAt: number,
  model: string,
  usage: TokenUsage,
  toolCalls: SupportAgentToolCall[],
  reason: SupportEscalationReason,
  handoffSummary: string,
): SupportAgentReply {
  return {
    reply: 'Mình chưa thể trả lời chắc chắn câu hỏi này. Mình sẽ chuyển bạn đến nhân viên hỗ trợ để kiểm tra.',
    resolution: 'NEEDS_HUMAN',
    confidence: 0,
    escalationReason: reason,
    handoffSummary,
    quickReplies: [],
    metadata: agentMetadata(turn, startedAt, model, usage, toolCalls),
  };
}

export function agentMetadata(
  turn: SupportAgentTurn,
  startedAt: number,
  model: string,
  usage: TokenUsage,
  toolCalls: SupportAgentToolCall[],
): SupportAgentReply['metadata'] {
  return {
    model,
    latencyMs: Date.now() - startedAt,
    sources: turn.retrieved.map(({ articleId, title, heading }) => ({ articleId, title, heading })),
    toolCalls,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
  };
}
