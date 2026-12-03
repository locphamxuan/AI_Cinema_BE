import { Injectable } from '@nestjs/common';
import { episodePlace } from 'src/modules/catalog/episode-place';
import { RecommendationService } from 'src/modules/recommendation/recommendation.service';
import { ViewingHistoryService } from 'src/modules/viewing-history/viewing-history.service';

const SECTION_SIZE = 10;
/** A film watched across several episodes shows once, on its latest one. */
const CONTINUE_ROWS = 30;

/**
 * Home of the Mobile app (owner's rules, 2026-11-30; sign-in required since 2026-12-01).
 * "Đề xuất dành riêng cho bạn" (declared genres, blended with behaviour once there is one), "Đang trending"
 *   (views) and, only once they watched something, "Đang xem dở".
 */
@Injectable()
export class HomeFeedService {
  constructor(
    private readonly recommendations: RecommendationService,
    private readonly viewingHistory: ViewingHistoryService,
  ) {}

  async getHomeFeed(userId: string) {
    const [recommended, trending, continueRows] = await Promise.all([
      this.recommendations.forYou(userId),
      this.recommendations.trending(userId),
      this.viewingHistory.listIncomplete(userId, CONTINUE_ROWS),
    ]);

    const seen = new Set<string>();
    const continueWatching = continueRows
      .filter((row) => !seen.has(row.episode.movie.id) && seen.add(row.episode.movie.id))
      .slice(0, SECTION_SIZE)
      .map((row) => ({
        movieId: row.episode.movie.id,
        title: row.episode.movie.title,
        ageRating: row.episode.movie.ageRating,
        posterUrl: row.episode.movie.posterUrl,
        episodeId: row.episode.id,
        episodeNumber: row.episode.episodeNumber,
        ...episodePlace(row.episode),
        projectType: row.episode.movie.project?.projectType ?? null,
        positionSeconds: row.positionSeconds,
        durationSeconds: row.durationSeconds,
      }));

    return {
      recommendedForYou: recommended.slice(0, SECTION_SIZE),
      trendingMovies: trending.slice(0, SECTION_SIZE),
      continueWatching,
    };
  }
}
