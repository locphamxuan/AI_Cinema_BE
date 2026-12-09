import { AI_LABEL_LEGAL_BASIS } from 'src/modules/production/content-review/ai-label-rules';
import type { PlayableAsset } from './playlist-origin';

/** The label columns the master playlist carries as machine-readable metadata. */
export const AI_LABEL_TAG_SELECT = {
  labelType: true,
  labelText: true,
  policy: { select: { version: true } },
} as const;

/** What the playlist routes read of an asset: where its stream is, how long it is, and its AI label. */
export const PLAYABLE_ASSET_SELECT = {
  id: true,
  streamUrl: true,
  isSelfHosted: true,
  durationSeconds: true,
  aiContentLabel: { select: AI_LABEL_TAG_SELECT },
} as const;

export interface AiLabelTag {
  labelType: string;
  labelText: string;
  policy: { version: string };
}

/** An asset the master playlist is rendered for, with the AI label of that version (none before step 10). */
export type LabelledAsset = PlayableAsset & { durationSeconds: number | null; aiLabel: AiLabelTag | null };

/** DATA-ID prefix of the AI label tags, reverse-DNS as RFC 8216 §4.3.4.4 asks. */
export const AI_LABEL_DATA_ID = 'vn.aicinema.ai-label';

/** An HLS quoted-string may hold neither a double quote nor a line break. */
function quoted(value: string): string {
  return `"${value.replace(/[\r\n]+/g, ' ').replace(/"/g, "'")}"`;
}

/**
 * Điều 44 Luật 134/2025/QH15, Điều 18 NĐ 142/2026/NĐ-CP: besides the label drawn over the video, the stream itself
 * says it is AI-made. `#EXT-X-SESSION-DATA` lines in the master playlist travel with every playback, are read by
 * any HLS tool, and follow the label of the version at once, with no re-encoding.
 */
export function aiLabelSessionData(label: AiLabelTag | null): string[] {
  if (!label) return [];
  const tag = (name: string, value: string, language?: string) =>
    `#EXT-X-SESSION-DATA:DATA-ID=${quoted(`${AI_LABEL_DATA_ID}.${name}`)},VALUE=${quoted(value)}` +
    (language ? `,LANGUAGE=${quoted(language)}` : '');
  return [
    tag('type', label.labelType),
    tag('text', label.labelText, 'vi'),
    tag('basis', AI_LABEL_LEGAL_BASIS, 'vi'),
    tag('policy-version', label.policy.version),
  ];
}
