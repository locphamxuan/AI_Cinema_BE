import { Injectable } from '@nestjs/common';

export type SupportIntent = 'answer' | 'tool' | 'escalate' | 'resolve';

/**
 * Cheap pre-filter of plan §5.4: a direct staff request escalates before the LLM is asked.
 * Matching ignores Vietnamese diacritics, so "huy goi" and "hủy gói" reach the same branch.
 */
@Injectable()
export class IntentRouterService {
  route(content: string): SupportIntent {
    const lower = normalize(content);

    if (asksForStaff(lower)) return 'escalate';
    if (RESOLVE.some((keyword) => lower.includes(keyword))) return 'resolve';
    if (NEEDS_ACCOUNT_DATA.some((keyword) => lower.includes(keyword))) return 'tool';
    return 'answer';
  }
}

/**
 * 21/12/2026: a bare "nhân viên" used to hand the case over, so "AI có phải nhân viên không?" or "không cần nhân
 * viên, mình chỉ hỏi…" never reached the AI. Only a request for a person (or a complaint) does now, and not when
 * the member says they do not need one.
 */
const STAFF_REQUEST = [
  /(gap|noi chuyen voi|chat voi|ket noi( voi)?|chuyen( cho| sang| qua)?|goi|can|muon|xin|cho (toi|minh|em) gap) (mot |1 )?(nhan vien|nguoi that|staff|tu van vien)/,
  /(nhan vien|nguoi that|tu van vien) (ho tro|tu van|giup|xu ly) (toi|minh|em)/,
  /\b(khieu nai|bao cao su co|lien he ho tro)\b/,
];
const NO_STAFF = /(khong|chua|chang) (can|muon) (gap |chuyen |noi chuyen voi )?(nhan vien|nguoi that|staff)/;

function asksForStaff(text: string): boolean {
  return !NO_STAFF.test(text) && STAFF_REQUEST.some((pattern) => pattern.test(text));
}

const RESOLVE = ['da giai quyet', 'da xong', 'khong can ho tro nua', 'cam on da giup'].map(normalize);

const NEEDS_ACCOUNT_DATA = [
  'so du',
  'coin',
  // The UI calls Coins "Xu" since 2026-12-01; a bare "xu" would also match "xuat", so only its phrases.
  'vi xu',
  'so xu',
  'nap xu',
  'xu chinh',
  'xu thuong',
  'goi',
  'subscription',
  'quyen xem',
  'thanh toan',
  'giao dich',
  'thiet bi',
  'phien xem',
  'mo khoa',
].map(normalize);

/** Lowercase, strip tone marks and map đ → d; `NFD` splits a letter from its combining mark. */
function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}
