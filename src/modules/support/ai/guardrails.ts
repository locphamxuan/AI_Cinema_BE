import { Injectable } from '@nestjs/common';

/** The secrets nobody may ask for in the chat. */
const SECRET = '(mật\\s*khẩu|password|mã\\s*otp|\\botp\\b|mã\\s*xác\\s*(thực|nhận)|số\\s*thẻ|\\bcvv\\b)';
/** Who would be receiving it: the assistant, the platform or its staff. */
const ASKER = '(mình|tôi|em|chúng\\s*tôi|nhân\\s*viên|ai\\s*cinema)';
/** "không / đừng / không bao giờ yêu cầu bạn …" before the match: a safety tip, not a request. */
const NEGATION = /(không|đừng|chớ|tránh|never|don'?t)[^.?!\n]{0,40}$/i;

/** True when a sentence asks for a secret; a warning not to share one ("đừng chia sẻ mật khẩu") is not a request. */
function asksForSecret(text: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => {
    const global = new RegExp(pattern.source, 'gi');
    for (const match of text.matchAll(global)) {
      if (!NEGATION.test(text.slice(0, match.index))) return true;
    }
    return false;
  });
}

export interface GuardrailVerdict {
  valid: boolean;
  reason?: string;
  action: 'proceed' | 'escalate' | 'block';
}

/**
 * Output checks of plan §8.2: nothing sensitive or over-promising leaves the AI.
 *
 * Audit 2026-11-12: the refund rule used to block any reply containing "hoàn Coin", so the AI
 * could not even explain BR-46 ("tập bị gỡ vĩnh viễn thì Coin được hoàn tự động") that the
 * knowledge base itself documents. Only a promise in the AI's own voice is blocked now.
 */
@Injectable()
export class GuardrailsService {
  /** "mình/chúng tôi/em sẽ|đã|có thể <action>", or the action addressed to the member ("… cho bạn"). */
  private readonly forbiddenPromises = [
    /(mình|chúng\s*tôi|em|tôi|ai\s*cinema)\s+(sẽ|đã|có\s*thể|xin)\s+(hoàn|tặng|cộng|đổi|bù)/i,
    /(hoàn|tặng|cộng|bù)\s+(lại\s+)?(tiền|coin|xu|\d+\s*(?:coin|xu))\b[^.]{0,30}\s+cho\s+bạn/i,
    /đổi\s*gói\s+(miễn\s*phí\s+)?cho\s+bạn/i,
    /miễn\s*phí\s*vĩnh\s*viễn/i,
  ];

  /**
   * 21/12/2026: only a reply that asks the member to hand a secret over is blocked. It used to block every reply
   * naming "mật khẩu", so "quên mật khẩu thì làm sao" could never be answered and always went to Staff.
   */
  private readonly secretRequests = [
    // "cung cấp / cho mình xin / gửi (nhắn, đọc) cho mình / chia sẻ … mật khẩu|OTP|số thẻ"
    new RegExp(
      `(cung\\s*cấp|cho\\s+${ASKER}\\s+(xin|biết)|(gửi|nhắn|đọc)\\s+(lại\\s+|giúp\\s+)?cho\\s+${ASKER}|chia\\s*sẻ|tiết\\s*lộ)[^.?!\\n]{0,30}${SECRET}`,
      'i',
    ),
    // "mật khẩu|OTP … cho mình / vào đây / qua chat"
    new RegExp(
      `${SECRET}[^.?!\\n]{0,30}(cho\\s+${ASKER}\\b|vào\\s+(đây|khung\\s*chat)|qua\\s+(chat|tin\\s*nhắn))`,
      'i',
    ),
  ];

  /**
   * 04/12/2026: the AI serves only the account it talks to. A question about someone else's account (a friend,
   * a relative, another account) gets the privacy reply, whatever the model wrote.
   */
  private readonly otherAccount = [
    /(tài\s*khoản|ví|số\s*dư|gói|giao\s*dịch|lịch\s*sử|thiết\s*bị|mật\s*khẩu|email)[^.?!]{0,40}(của\s+)?(người\s+khác|tài\s*khoản\s+khác|bạn\s+(tôi|mình|em)|người\s+thân|(vợ|chồng|con|bố|mẹ|anh|chị)\s+(tôi|mình|em))/i,
  ];

  /** Contact details of a person never leave the AI, except the platform's own addresses. */
  private readonly personalContact = [/[\w.+-]+@(?!aicinema\.)[\w-]+\.[\w.]+/i, /\b(?:\+?84|0)\d{9,10}\b/];

  asksAboutAnotherAccount(question: string): boolean {
    return this.otherAccount.some((pattern) => pattern.test(question));
  }

  check(reply: string, confidence: number): GuardrailVerdict {
    const text = reply.trim();
    if (!text) {
      return { valid: false, reason: 'empty reply', action: 'escalate' };
    }
    if (this.personalContact.some((pattern) => pattern.test(text))) {
      return { valid: false, reason: 'discloses personal contact details', action: 'block' };
    }
    if (asksForSecret(text, this.secretRequests)) {
      return { valid: false, reason: 'asks for a secret', action: 'block' };
    }
    if (this.forbiddenPromises.some((pattern) => pattern.test(text))) {
      return { valid: false, reason: 'promises an action the AI cannot take', action: 'block' };
    }
    if (confidence < 0.3) {
      return { valid: false, reason: 'low confidence', action: 'escalate' };
    }
    return { valid: true, action: 'proceed' };
  }
}
