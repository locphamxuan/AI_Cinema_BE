import { Injectable } from '@nestjs/common';
import type { SupportMessage } from '@prisma/client';
import { PromptBuilderService } from './prompt-builder';

/**
 * Plan §5.5: the hand-off summary Staff reads first. When the LLM has not produced one, this
 * deterministic fallback still gives Staff the issue, what was checked and where it stopped.
 */
@Injectable()
export class SummaryService {
  constructor(private readonly promptBuilder: PromptBuilderService) {}

  fromTranscript(input: {
    messages: SupportMessage[];
    reason: string;
    verifiedFacts?: Record<string, unknown>;
    steps?: string[];
    suggestion?: string;
  }): string {
    const memberLines = input.messages
      .filter((message) => message.senderType === 'MEMBER' && !message.isInternal)
      .slice(-3)
      .map((message) => truncate(message.content, 300));
    const lastProblem = memberLines.length ? memberLines.join(' / ') : input.reason;

    return this.promptBuilder.buildEscalationSummary({
      reason: lastProblem,
      verifiedFacts: input.verifiedFacts ?? {},
      steps: input.steps ?? [],
      currentResult: input.reason,
      suggestion: input.suggestion,
    });
  }

  /**
   * OTPs, card numbers and passwords never reach the member, the summary Staff reads or the logs. 21/12/2026: it used
   * to mask every 6-digit and 9-19-digit number, so "nạp 100000 VND" or a VNPay order code came out as "******".
   */
  redact(text: string): string {
    return redactMemberSecrets(text);
  }
}

/**
 * 21/12/2026: a secret typed in the chat or written by the AI ("mật khẩu của tôi là …", "mã OTP: 123456", a card number) is
 * masked before the message is stored, so neither Staff nor the AI provider ever reads it. Only a value said to be
 * a secret is masked: a bare amount like "100000" stays, the AI needs it.
 */
export function redactMemberSecrets(text: string): string {
  return (
    text
      .replace(
        /((?:mật\s*khẩu|mat\s*khau|password|pass|\bmk\b|\botp\b|mã\s*(?:otp|xác\s*nhận|xác\s*thực|xac\s*nhan))(?:\s+(?:của|cua)\s+(?:tôi|toi|mình|minh|em))?(?:\s+(?:mới|cũ|moi|cu))?\s*(?:(?:là|la)(?=\s)|:|=)\s*)\S+/gi,
        '$1****',
      )
      // "mã OTP 482913", with no "là" or ":" between
      .replace(/((?:\botp\b|mã\s*(?:otp|xác\s*nhận|xác\s*thực|xac\s*nhan))\s+)\d{4,8}\b/gi, '$1****')
      // a card number: 13-19 digits, maybe in groups, said to be a card or passing the Luhn check (an order code
      // like 20261221153045 is neither)
      .replace(/\b\d(?:[ -]?\d){12,18}\b/g, (digits: string, at: number, whole: string) =>
        CARD_WORD.test(whole.slice(Math.max(0, at - 20), at)) || passesLuhn(digits.replace(/\D/g, ''))
          ? '****'
          : digits,
      )
  );
}

const CARD_WORD = /(thẻ|\bthe|card)(?![a-zà-ỹ])[^\d]*$/i;

function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}
