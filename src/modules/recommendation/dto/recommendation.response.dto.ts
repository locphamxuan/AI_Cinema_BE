import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RecommendationResponseDto {
  @ApiProperty({ example: '0f9c8e2a-2f1b-4a53-9d4f-6f0b6a1d2c33' })
  movieId: string;

  @ApiProperty({ example: 'The Last Starlight' })
  title: string;

  @ApiPropertyOptional({ example: 'P', description: 'Age rating after the age gate' })
  ageRating?: string | null;

  @ApiPropertyOptional({ example: 'https://cdn.example.com/posters/m1.jpg' })
  posterUrl?: string | null;

  @ApiProperty({ example: 0.87, description: 'Hybrid score, 0..1' })
  score: number;

  @ApiPropertyOptional({ enum: ['FREE', 'PREMIUM'], description: 'Content access classification for Home Feed' })
  accessType?: string;

  @ApiProperty({ enum: ['hybrid', 'trending', 'similar', 'after'] })
  source: string;

  @ApiPropertyOptional({ example: 'Hợp gu Hành động bạn hay xem', description: 'Why the movie is suggested' })
  reason?: string | null;

  @ApiPropertyOptional({ enum: ['semantic', 'rerank'], description: 'AI mode used for this item' })
  aiMode?: 'semantic' | 'rerank';

  @ApiPropertyOptional({ example: 1, description: 'Rank after LLM rerank, 1-based' })
  aiRank?: number;

  @ApiPropertyOptional({ example: 'gemini-3.1-flash-lite', description: 'Model used for the explanation' })
  aiModel?: string;

  @ApiPropertyOptional({
    example: false,
    description: 'True when the AI layer fell back to rule-based ranking for this item',
  })
  aiFallback?: boolean;

  constructor(partial: Partial<RecommendationResponseDto>) {
    Object.assign(this, partial);
  }

  static from(
    movie: { id: string; title: string; ageRating: string | null; posterUrl?: string | null; accessType?: string },
    score: number,
    source: string,
    reason: string | null = null,
    ai?: Pick<RecommendationResponseDto, 'aiMode' | 'aiRank' | 'aiModel' | 'aiFallback'>,
  ): RecommendationResponseDto {
    return new RecommendationResponseDto({
      movieId: movie.id,
      title: movie.title,
      ageRating: movie.ageRating,
      posterUrl: movie.posterUrl ?? null,
      accessType: movie.accessType,
      score: Math.round(score * 1000) / 1000,
      source,
      reason,
      ...(ai?.aiMode ? { aiMode: ai.aiMode } : {}),
      ...(ai?.aiRank != null ? { aiRank: ai.aiRank } : {}),
      ...(ai?.aiModel ? { aiModel: ai.aiModel } : {}),
      ...(ai?.aiFallback != null ? { aiFallback: ai.aiFallback } : {}),
    });
  }
}
