import { isInForce } from 'src/modules/platform/policy/active-policy';

/** The legal basis every AI label, its metadata tag and its audit trail cite (BR-10, BR-40). */
export const AI_LABEL_LEGAL_BASIS = 'Điều 44 Luật số 134/2025/QH15; Điều 18 Nghị định số 142/2026/NĐ-CP';

/** A label must tell the viewer the content is AI-made: it names "AI" or "trí tuệ nhân tạo". */
const AI_WORDING = /(^|[^\p{L}\p{N}])AI($|[^\p{L}\p{N}])|trí tuệ nhân tạo/iu;

export function saysAiMade(text: string): boolean {
  return AI_WORDING.test(text);
}

/** The columns a release needs to judge the label of the approved version. */
export const LABEL_FOR_RELEASE = {
  id: true,
  labelType: true,
  labelText: true,
  displayLocation: true,
  policy: { select: { id: true, name: true, version: true, isActive: true, effectiveFrom: true, effectiveTo: true } },
} as const;

export interface LabelForRelease {
  id: string;
  labelType: string;
  labelText: string;
  displayLocation: string | null;
  policy: {
    id: string;
    name: string;
    version: string;
    isActive: boolean;
    effectiveFrom: Date | null;
    effectiveTo: Date | null;
  };
}

/**
 * Why the label cannot go out with a release, or null when it is valid: there is one, it says the content is AI-made,
 * and the AI labeling policy it followed is still in force (an Admin may retire a policy after the label was set).
 */
export function labelProblem(label: LabelForRelease | null, now = new Date()): string | null {
  if (!label) return 'an AI label (BR-40)';
  if (!saysAiMade(label.labelText)) return 'an AI label that says the content is AI-made (BR-40)';
  if (!isInForce(label.policy, now)) {
    return `an AI label under an AI labeling policy in force; "${label.policy.name}" no longer is, label the version again (BR-40)`;
  }
  return null;
}

/** The label as the audit trail keeps it, so a regulatory report reads it without joining live rows. */
export function labelSnapshot(label: LabelForRelease) {
  return {
    labelId: label.id,
    labelType: label.labelType,
    labelText: label.labelText,
    displayLocation: label.displayLocation,
    policyId: label.policy.id,
    policyName: label.policy.name,
    policyVersion: label.policy.version,
    legalBasis: AI_LABEL_LEGAL_BASIS,
  };
}
