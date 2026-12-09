import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';

/** The audit events the regulatory AI label report is made of, with how a regulator reads each one. */
export const AI_LABEL_REPORT_EVENTS: Record<string, string> = {
  [CONTENT_EVENT.AI_LABEL_APPLIED]: 'Gắn / đổi nhãn AI',
  [CONTENT_EVENT.COMPLIANCE_PASSED]: 'Kiểm tra pháp lý đạt',
  [CONTENT_EVENT.COMPLIANCE_FAILED]: 'Kiểm tra pháp lý không đạt',
  [CONTENT_EVENT.AI_LABEL_PUBLISHED]: 'Nhãn AI hiển thị công khai',
  [CONTENT_EVENT.AI_LABEL_WITHDRAWN]: 'Nhãn AI ngừng hiển thị (gỡ tập)',
};

export interface AiLabelReportEvent {
  id: string;
  at: Date;
  action: string;
  actionLabel: string;
  actorName: string | null;
  actorRole: string | null;
  movieId: string | null;
  movieTitle: string | null;
  episodeId: string | null;
  episodeNumber: number | null;
  labelType: string | null;
  labelText: string | null;
  policyVersion: string | null;
  legalBasis: string | null;
  detail: string | null;
}

type Payload = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** What the event says beyond the label itself: the previous label, the compliance results, the take-down mode. */
export function eventDetail(action: string, payload: Payload): string | null {
  if (action === CONTENT_EVENT.AI_LABEL_APPLIED) {
    const previous = payload.previous as { labelType?: string; labelText?: string } | null | undefined;
    const proposed = text(payload.proposedLabelType);
    const parts = [proposed && `Hãng phim đề xuất: ${proposed}`, previous && `Nhãn trước: ${previous.labelText}`];
    return parts.filter(Boolean).join('; ') || null;
  }
  if (action === CONTENT_EVENT.COMPLIANCE_PASSED || action === CONTENT_EVENT.COMPLIANCE_FAILED) {
    const results = (payload.results ?? {}) as Record<string, string>;
    return Object.entries(results)
      .map(([item, result]) => `${item}: ${result}`)
      .join('; ');
  }
  if (action === CONTENT_EVENT.AI_LABEL_WITHDRAWN) {
    const mode = text(payload.mode);
    return mode === 'REVISION' ? 'Gỡ để sửa' : mode === 'REMOVAL' ? 'Gỡ hẳn' : null;
  }
  return null;
}

/** The label columns a payload carries; events written before 09/12/2026 may lack the policy and legal basis. */
export function labelColumns(payload: Payload) {
  return {
    labelType: text(payload.labelType),
    labelText: text(payload.labelText),
    policyVersion: text(payload.policyVersion),
    legalBasis: text(payload.legalBasis),
  };
}
