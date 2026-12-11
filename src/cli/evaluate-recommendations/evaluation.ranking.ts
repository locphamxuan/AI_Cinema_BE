import type { AppConfig } from 'src/config/app-config';
import type { AiRerankerService } from 'src/modules/recommendation/ai/ai-reranker.service';
import { buildRerankTasteContext } from 'src/modules/recommendation/ai/ai-reranker.prompt';
import {
  MMR_MAX_PER_PRIMARY_GENRE,
  MMR_POOL_SIZE,
  MMR_TOP_N,
} from 'src/modules/recommendation/ai/recommendation-ai.constants';
import { mmrReorder, semanticScoreOf } from 'src/modules/recommendation/ai/semantic-recall.service';
import {
  centroidOf,
  decayWeight,
  POSITIVE_SIGNAL_WEIGHT,
  type PositiveTasteSignal,
} from 'src/modules/recommendation/ai/taste-profile.signals';
import type { CandidateMovie } from 'src/modules/recommendation/recommendation-catalog';
import {
  genreOverlap,
  type ProgressRow,
  type Taste,
  type TasteMovie,
} from 'src/modules/recommendation/recommendation-taste';
import { recommendationScore } from 'src/modules/recommendation/recommendation.scoring';

export interface RankedItem {
  movie: CandidateMovie;
  score: number;
}

export interface Holdout {
  userId: string;
  adult: boolean;
  groundTruthId: string;
  at: Date;
  signals: PositiveTasteSignal[];
  seen: Set<string>;
  declared: Map<string, number>;
  taste: Taste;
}

export interface Dataset {
  candidates: CandidateMovie[];
  popularity: Map<string, number>;
  vectors: Map<string, number[]>;
  likesByUser: Map<string, { movieId: string; at: Date; movie: TasteMovie }[]>;
  savedByUser: Map<string, { movieId: string; at: Date; movie: TasteMovie }[]>;
  progressByUser: Map<string, { movieId: string; at: Date; row: ProgressRow }[]>;
  declaredByUser: Map<string, { genreId: string; at: Date }[]>;
  genreNameById: Map<string, string>;
  adultByUser: Map<string, boolean>;
}

type AiConfig = AppConfig['recommendationAi'];

const genreNames = (movie: CandidateMovie): string[] => movie.genres.map((item) => item.genre.name);
const allowed = (movie: CandidateMovie, adult: boolean) => adult || movie.ageRating !== 'T18';

function candidatesFor(holdout: Holdout, data: Dataset): CandidateMovie[] {
  return data.candidates.filter((m) => !holdout.seen.has(m.id) && allowed(m, holdout.adult));
}

export function rankClassicForHoldout(holdout: Holdout, data: Dataset): RankedItem[] {
  return candidatesFor(holdout, data)
    .map((movie) => ({
      movie,
      score: recommendationScore({
        movieGenres: genreNames(movie),
        releaseYear: movie.releaseYear,
        preferences: holdout.declared,
        taste: holdout.taste,
        popularity: data.popularity.get(movie.id) ?? 0,
      }),
    }))
    .sort((a, b) => b.score - a.score);
}

export function rankEmbeddingsForHoldout(
  holdout: Holdout,
  data: Dataset,
  config: AiConfig,
): { ranked: RankedItem[]; fallback: boolean } {
  const entries = holdout.signals.flatMap((signal) => {
    const vector = data.vectors.get(signal.movieId);
    if (!vector) return [];
    const weight = decayWeight(
      POSITIVE_SIGNAL_WEIGHT[signal.kind],
      holdout.at.getTime() - signal.at.getTime(),
      config.profileHalfLifeDays,
    );
    return [{ vector, weight }];
  });
  const tasteVector = centroidOf(entries);
  if (!tasteVector) return { ranked: rankClassicForHoldout(holdout, data), fallback: true };

  const scored = candidatesFor(holdout, data)
    .map((movie) => {
      const vector = data.vectors.get(movie.id);
      return {
        movie,
        score: recommendationScore({
          movieGenres: genreNames(movie),
          releaseYear: movie.releaseYear,
          preferences: holdout.declared,
          taste: holdout.taste,
          popularity: data.popularity.get(movie.id) ?? 0,
          ...(vector ? { semanticScore: semanticScoreOf(tasteVector, vector) } : {}),
        }),
      };
    })
    .sort((a, b) => b.score - a.score);

  const lambda = config.mmrLambda;
  if (lambda >= 1) return { ranked: scored, fallback: false };
  const pool = scored.slice(0, MMR_POOL_SIZE);
  const similarity = (a: RankedItem, b: RankedItem): number => {
    const va = data.vectors.get(a.movie.id);
    const vb = data.vectors.get(b.movie.id);
    return va && vb ? semanticScoreOf(va, vb) : genreOverlap(a.movie, b.movie).overlap;
  };
  const withinCap = (item: RankedItem, selected: RankedItem[]): boolean => {
    if (selected.length >= MMR_TOP_N) return true;
    const primary = item.movie.genres[0]?.genre.name;
    if (!primary) return true;
    return (
      selected.slice(0, MMR_TOP_N).filter((o) => o.movie.genres[0]?.genre.name === primary).length <
      MMR_MAX_PER_PRIMARY_GENRE
    );
  };
  const ordered = mmrReorder(pool, (item) => item.score, similarity, lambda, withinCap);
  return { ranked: [...ordered, ...scored.slice(MMR_POOL_SIZE)], fallback: false };
}

/** Full mode: embeddings order, then the live LLM re-ranker over the top pool. */
export async function applyFullRerank(
  ranked: RankedItem[],
  holdout: Holdout,
  config: AiConfig,
  reranker: AiRerankerService,
): Promise<RankedItem[]> {
  const pool = ranked.slice(0, config.rerankTopK);
  if (!pool.length) return ranked;
  const outcome = await reranker.rerank({
    surface: 'for-you',
    candidates: pool.map((item) => ({
      movieId: item.movie.id,
      title: item.movie.title,
      genres: genreNames(item.movie),
      releaseYear: item.movie.releaseYear,
      accessType: item.movie.accessType,
      ruleScore: item.score,
    })),
    tasteContext: buildRerankTasteContext(holdout.taste, holdout.declared),
  });
  if (!outcome.ok) return ranked;
  const byId = new Map(pool.map((item) => [item.movie.id, item]));
  const used = new Set<string>();
  const head: RankedItem[] = [];
  for (const item of [...outcome.items].sort((a, b) => a.rank - b.rank)) {
    const base = byId.get(item.movieId);
    if (!base || used.has(item.movieId)) continue;
    used.add(item.movieId);
    head.push(base);
  }
  return [...head, ...pool.filter((item) => !used.has(item.movie.id)), ...ranked.slice(pool.length)];
}
