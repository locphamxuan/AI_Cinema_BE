import { builtInKnowledge, withBuiltInKnowledge } from '../knowledge/built-in-knowledge';
import { applyGuardrails, applyScopeGate, STAFF_NOTE } from './agent-replies';
import { GuardrailsService } from './guardrails';
import { PromptBuilderService, STAFF_DRAFT_INSTRUCTION } from './prompt-builder';
import { redactMemberSecrets, SummaryService } from './summary.service';
import type { SupportAgentTurn } from './support-agent.service';

const guardrails = new GuardrailsService();
const promptBuilder = new PromptBuilderService();
const HOW_TO_RESET =
  'Bạn mở màn Đăng nhập, bấm "Quên mật khẩu?", nhập email rồi bấm "Gửi mã". Mã xác nhận 6 số được gửi về email, ' +
  'nhập mã và mật khẩu mới rồi bấm "Đặt mật khẩu mới". Không chia sẻ mật khẩu hay mã xác nhận với ai.';
const answer = (reply: string) => ({ reply, resolution: 'ANSWERED' as const, confidence: 0.9, quickReplies: [] });
const turn = (message: string, audience?: 'STAFF') => ({ message, audience }) as SupportAgentTurn;

describe('Forgot-password questions are answered, not handed to Staff (21/12/2026)', () => {
  it.each(['Tôi quên mật khẩu thì làm sao?', 'quen mat khau', 'Làm sao đổi password?', 'Tôi không đăng nhập được'])(
    'grounds "%s" with the built-in password article',
    (question) => {
      expect(builtInKnowledge(question).map((a) => a.articleId)).toEqual(['builtin:password']);
    },
  );

  it('adds nothing to a question on another topic, and puts the article before the Knowledge Base', () => {
    expect(builtInKnowledge('Số dư Xu của tôi là bao nhiêu?')).toEqual([]);
    const kb = { articleId: 'a1', title: 'Tài khoản', chunkIndex: 0, heading: 'x', content: 'y', score: 0.5 };
    expect(withBuiltInKnowledge('quên mật khẩu', [kb]).map((a) => a.articleId)).toEqual(['builtin:password', 'a1']);
  });

  it('lets the reset steps through the guardrails and the scope gate', () => {
    expect(guardrails.check(HOW_TO_RESET, 0.9).action).toBe('proceed');
    const output = applyGuardrails(answer(HOW_TO_RESET), turn('Tôi quên mật khẩu'), guardrails, promptBuilder);
    const gated = applyScopeGate(output, { retrieved: builtInKnowledge('Tôi quên mật khẩu') }, []);
    expect(gated).toMatchObject({ reply: HOW_TO_RESET, resolution: 'ANSWERED' });
  });

  it.each([
    'AI Cinema không bao giờ yêu cầu bạn cung cấp mật khẩu.',
    'Đừng chia sẻ mã OTP cho bất kỳ ai.',
    'Hệ thống gửi tin nhắn chứa mã xác nhận về email của bạn.',
  ])('does not take a safety tip or an instruction for a request: %s', (reply) => {
    expect(guardrails.check(reply, 0.9).action).toBe('proceed');
  });

  it.each([
    'Vui lòng cung cấp OTP của bạn.',
    'Bạn cho mình xin mật khẩu để kiểm tra nhé.',
    'Bạn gửi cho mình số thẻ và CVV.',
    'Hãy nhập mã xác nhận vào đây.',
    'Bạn gửi mật khẩu cho nhân viên để được hỗ trợ.',
  ])('still blocks a reply asking for a secret: %s', (reply) => {
    expect(guardrails.check(reply, 0.9)).toMatchObject({ action: 'block', reason: 'asks for a secret' });
  });
});

describe('Secrets a member types are masked before anyone reads them (21/12/2026)', () => {
  it.each([
    ['Mật khẩu của tôi là Abc@1234', 'Abc@1234'],
    ['mk: hello123 mà không vào được', 'hello123'],
    ['Mã OTP: 482913', '482913'],
    ['mã xác nhận là 123456', '123456'],
    ['thẻ 4111 1111 1111 1111 bị trừ tiền', '4111 1111 1111 1111'],
  ])('masks the secret in "%s"', (message, secret) => {
    const masked = redactMemberSecrets(message);
    expect(masked).not.toContain(secret);
    expect(masked).toContain('****');
  });

  it('masks an OTP written with no "là" or ":", and leaves "pass lại" alone', () => {
    expect(redactMemberSecrets('mã OTP 482913 không dùng được')).toBe('mã OTP **** không dùng được');
    expect(redactMemberSecrets('mình muốn pass lại gói')).toBe('mình muốn pass lại gói');
  });

  it('keeps the amounts and order codes in an AI reply (they used to come out as "******")', () => {
    const reply = 'Bạn đã nạp 100000 VND (mã giao dịch 20261221153045), số dư hiện là 150000 Xu.';
    expect(new SummaryService(promptBuilder).redact(reply)).toBe(reply);
  });

  it('keeps amounts and ordinary words the AI needs', () => {
    const message = 'Tôi nạp 100000 đồng lúc 21:30 mà chưa thấy Xu, quên mật khẩu thì làm sao?';
    expect(redactMemberSecrets(message)).toBe(message);
  });
});

describe('Staff AI draft: what Staff is told and what never reaches it (21/12/2026)', () => {
  it('drops a blocked draft from the reply box and tells Staff why', () => {
    const out = applyGuardrails(
      answer('Bạn cho mình xin mã OTP nhé.'),
      turn('Mã không tới', 'STAFF'),
      guardrails,
      promptBuilder,
    );
    expect(out).toMatchObject({ reply: '', resolution: 'UNCERTAIN', confidence: 0, handoffSummary: STAFF_NOTE.secret });
  });

  it('tells Staff when a draft promises a refund or carries a phone number', () => {
    const promise = applyGuardrails(
      answer('Mình sẽ hoàn 50 Xu cho bạn.'),
      turn('q', 'STAFF'),
      guardrails,
      promptBuilder,
    );
    expect(promise.handoffSummary).toBe(STAFF_NOTE.promise);
    const phone = applyGuardrails(answer('Số 0912345678 đã đăng ký.'), turn('q', 'STAFF'), guardrails, promptBuilder);
    expect(phone.handoffSummary).toBe(STAFF_NOTE.contact);
  });

  it('tells Staff when the AI is unsure, keeping the confidence', () => {
    const out = applyGuardrails(
      { ...answer('Có thể là lỗi mạng.'), confidence: 0.2 },
      turn('q', 'STAFF'),
      guardrails,
      promptBuilder,
    );
    expect(out).toMatchObject({ reply: '', confidence: 0.2, handoffSummary: STAFF_NOTE.unsure });
  });

  it('flags a question about another account to Staff and drafts the privacy reply', () => {
    const out = applyGuardrails(
      answer('x'),
      turn('Tài khoản của vợ tôi còn gói không?', 'STAFF'),
      guardrails,
      promptBuilder,
    );
    expect(out.handoffSummary).toBe(STAFF_NOTE.otherAccount);
  });

  it('keeps the member-facing hand-off text for the member chat', () => {
    const out = applyGuardrails(answer('Vui lòng cung cấp OTP.'), turn('q'), guardrails, promptBuilder);
    expect(out.reply).toContain('nhân viên hỗ trợ');
    expect(out.handoffSummary).toContain('Guardrail');
  });

  it('tells the model what Staff must be told and what it must never be shown', () => {
    expect(STAFF_DRAFT_INSTRUCTION).toContain('PHẢI ghi vào handoffSummary');
    expect(STAFF_DRAFT_INSTRUCTION).toContain('KHÔNG BAO GIỜ đưa vào reply hay handoffSummary');
  });
});
