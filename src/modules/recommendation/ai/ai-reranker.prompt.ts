import type { ChatToolDefinition } from 'src/infrastructure/ai/llm-client';
import type { Taste } from '../recommendation-taste';

export const RANK_RECOMMENDATIONS_TOOL_NAME = 'rank_recommendations';

/** Hard cap on one reason line, whatever the model returns. */
const REASON_LIMIT = 120;

export interface RerankedItem {
  movieId: string;
  rank: number;
  reason: string;
}

export const RANK_TOOL: ChatToolDefinition = {
  name: RANK_RECOMMENDATIONS_TOOL_NAME,
  description:
    'Xếp hạng lại các phim ứng viên theo mức độ phù hợp với gu của thành viên và viết lý do ngắn cho từng phim.',
  parameters: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            movieId: { type: 'string' },
            rank: { type: 'integer' },
            reason: { type: 'string' },
          },
          required: ['movieId', 'rank', 'reason'],
        },
      },
    },
    required: ['items'],
  },
};

/** The re-ranker system prompt (plan §5.6): whitelist-only, no invented facts, short reasons. */
export const RERANK_SYSTEM_PROMPT = [
  'Bạn là biên tập viên gợi ý phim của AI Cinema.',
  'Nhiệm vụ: xếp hạng lại danh sách ứng viên theo mức độ phù hợp với gu của member và viết lý do ngắn gọn bằng tiếng Việt.',
  'Ràng buộc:',
  '- Chỉ dùng các movieId có trong danh sách ứng viên.',
  '- Không bịa tên phim, nội dung, giá, khuyến mãi.',
  '- Không tiết lộ spoiler ngoài synopsis đã cho.',
  '- Lý do tối đa 120 ký tự, xưng "bạn", giọng tự nhiên.',
  '- Nếu candidate là PREMIUM, không được nói là miễn phí.',
  '- Trả đúng schema qua tool rank_recommendations.',
].join('\n');

export interface RerankTasteContextInput {
  preferredGenres: { name: string; score: number }[];
  recent: { movieId: string; engagement: string }[];
}

/** Builds the taste context sent to the model: preferred genres and recent movies by title. */
export function buildRerankTasteContext(taste: Taste, preferences?: Map<string, number>): RerankTasteContextInput {
  const preferredGenres = preferences
    ? [...preferences.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([name, score]) => ({ name, score }))
    : [...taste.genre.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([name, weight]) => ({ name, score: taste.positiveGenre ? weight / taste.positiveGenre : 0 }));
  return {
    preferredGenres,
    recent: [...taste.behaviors.entries()].slice(0, 5).map(([movieId, engagement]) => ({ movieId, engagement })),
  };
}

/** Resolves recent-movie titles for the prompt, dropping movies that no longer exist. */
export function buildPromptTasteContext(
  context: RerankTasteContextInput,
  titles: Map<string, string>,
): {
  preferredGenres: RerankTasteContextInput['preferredGenres'];
  recentMovies: { title: string; engagement: string }[];
} {
  return {
    preferredGenres: context.preferredGenres,
    recentMovies: context.recent
      .map((item) => ({ title: titles.get(item.movieId) ?? '', engagement: item.engagement }))
      .filter((item) => item.title),
  };
}

/** Strips URLs/control characters and caps a model-written reason at REASON_LIMIT characters. */
export function sanitizeReason(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return (
    raw
      // eslint-disable-next-line no-control-regex -- stripping control characters is the point
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, REASON_LIMIT)
      .trim()
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parses and validates the tool output: unknown ids, duplicate ids/ranks are dropped;
 * throws when nothing usable remains so the caller retries once, then falls back. */
export function parseRerankItems(raw: string, candidateIds: Set<string>): RerankedItem[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('tool output is not valid JSON');
  }
  if (!isRecord(value) || !Array.isArray(value.items)) throw new Error('tool output has no items array');

  const seenIds = new Set<string>();
  const seenRanks = new Set<number>();
  const items: RerankedItem[] = [];
  for (const entry of value.items) {
    if (!isRecord(entry)) continue;
    const { movieId, rank } = entry;
    if (typeof movieId !== 'string' || !candidateIds.has(movieId) || seenIds.has(movieId)) continue;
    if (
      typeof rank !== 'number' ||
      !Number.isInteger(rank) ||
      rank < 1 ||
      rank > candidateIds.size ||
      seenRanks.has(rank)
    ) {
      continue;
    }
    seenIds.add(movieId);
    seenRanks.add(rank);
    items.push({ movieId, rank, reason: sanitizeReason(entry.reason) });
  }
  if (!items.length) throw new Error('tool output contains no valid items');
  return items.sort((a, b) => a.rank - b.rank);
}
