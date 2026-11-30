import { Injectable } from '@nestjs/common';
import { PlatformSettingService } from 'src/modules/platform/platform-setting/platform-setting.service';
import type { RecommendationResponseDto } from 'src/modules/recommendation/dto/recommendation.response.dto';
import { RecommendationService } from 'src/modules/recommendation/recommendation.service';
import { ViewingHistoryService } from 'src/modules/viewing-history/viewing-history.service';

const SECTION_SIZE = 10;
/** A film watched across several episodes shows once, on its latest one. */
const CONTINUE_ROWS = 30;

/**
 * Home of the Mobile app (owner's rules, 2026-11-30).
 * - Member: "Đề xuất dành riêng cho bạn" (declared genres, blended with behaviour once there is one), "Đang trending"
 *   (views) and, only once they watched something, "Đang xem dở".
 * - Guest: only "Đang trending" until they watched the number of films the Admin set, then also "Phim tương tự".
 */
@Injectable()
export class HomeFeedService {
  constructor(
    private readonly recommendations: RecommendationService,
    private readonly viewingHistory: ViewingHistoryService,
    private readonly settings: PlatformSettingService,
  ) {}

  async getHomeFeed(userId: string) {
    const [recommended, trending, continueRows] = await Promise.all([
      this.recommendations.forYou(userId),
      this.recommendations.trending(),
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
        positionSeconds: row.positionSeconds,
        durationSeconds: row.durationSeconds,
      }));

    return {
      recommendedForYou: recommended.slice(0, SECTION_SIZE),
      trendingMovies: trending.slice(0, SECTION_SIZE),
      continueWatching,
    };
  }

  /** `watchedMovieIds`: the films the Guest watched on this device, newest first (the app keeps them locally). */
  async getGuestHomeFeed(watchedMovieIds: string[]) {
    const watched = [...new Set(watchedMovieIds)];
    const [trending, { guestSimilarAfterMovies }] = await Promise.all([
      this.recommendations.trending(),
      this.settings.get(),
    ]);
    const trendingMovies = trending.slice(0, SECTION_SIZE);
    if (watched.length < guestSimilarAfterMovies) return { trendingMovies, similarMovies: [] };

    const lists = await Promise.all(watched.map((movieId) => this.recommendations.similar(movieId).catch(() => [])));
    const exclude = new Set(watched);
    const similarMovies: RecommendationResponseDto[] = [];
    // Round-robin over the watched films so the newest one leads without hiding the others.
    for (let rank = 0; similarMovies.length < SECTION_SIZE && lists.some((list) => rank < list.length); rank++) {
      for (const list of lists) {
        const item = list[rank];
        if (!item || exclude.has(item.movieId)) continue;
        exclude.add(item.movieId);
        similarMovies.push(item);
        if (similarMovies.length === SECTION_SIZE) break;
      }
    }
    return { trendingMovies, similarMovies };
  }
}
