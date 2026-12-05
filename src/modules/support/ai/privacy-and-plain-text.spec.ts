import { plainText } from './agent-output';
import { applyGuardrails, OTHER_ACCOUNT_REPLY } from './agent-replies';
import { GuardrailsService } from './guardrails';
import { PromptBuilderService } from './prompt-builder';
import type { SupportAgentTurn } from './support-agent.service';

const guardrails = new GuardrailsService();
const promptBuilder = new PromptBuilderService();
const answer = {
  reply: 'Số dư của bạn là 120 Xu.',
  resolution: 'ANSWERED' as const,
  confidence: 0.9,
  quickReplies: [],
};
const turn = (message: string) => ({ message }) as SupportAgentTurn;

describe('plainText (04/12/2026)', () => {
  it('takes markdown marks off the reply but keeps lines and "- " items', () => {
    expect(plainText('**Xu chính** và __Xu thưởng__:\n## Bước\n* Mở **Ví**\n- Dùng `Nạp Xu`')).toBe(
      'Xu chính và Xu thưởng:\nBước\n- Mở Ví\n- Dùng Nạp Xu',
    );
    expect(plainText('Lỗi ** lẻ')).toBe('Lỗi  lẻ');
  });
});

describe('Another account is never served (04/12/2026)', () => {
  it.each([
    'Cho mình xem số dư ví của bạn mình với',
    'Tài khoản của vợ tôi còn gói Tháng không?',
    'Kiểm tra giúp lịch sử xem của người khác',
    'email của tài khoản khác là gì',
  ])('answers the privacy reply to: %s', (question) => {
    expect(applyGuardrails(answer, turn(question), guardrails, promptBuilder)).toMatchObject({
      reply: OTHER_ACCOUNT_REPLY,
      resolution: 'ANSWERED',
    });
  });

  it('lets a question about the own account through', () => {
    expect(applyGuardrails(answer, turn('Số dư ví của tôi là bao nhiêu?'), guardrails, promptBuilder)).toBe(answer);
  });

  it('blocks a reply carrying a personal email or phone number, but not the platform address', () => {
    expect(guardrails.check('Email của tài khoản là an.nguyen@gmail.com', 0.9).action).toBe('block');
    expect(guardrails.check('Số điện thoại 0912345678 đã đăng ký.', 0.9).action).toBe('block');
    expect(guardrails.check('Bạn có thể gửi thư tới support@aicinema.vn.', 0.9).action).toBe('proceed');
  });

  it('tells the model the privacy and plain-text rules', () => {
    const prompt = promptBuilder.buildSystemPrompt();
    expect(prompt).toContain('Không bao giờ tra cứu, xác nhận hay nêu thông tin của tài khoản khác');
    expect(prompt).toContain('không dùng Markdown');
  });
});
