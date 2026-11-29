import { Injectable } from '@nestjs/common';
import { RecommendationService } from 'src/modules/recommendation/recommendation.service';
import { ViewingHistoryService } from 'src/modules/viewing-history/viewing-history.service';

@Injectable()
export class HomeFeedService {
  constructor(
    private readonly recommendations: RecommendationService,
    private readonly viewingHistory: ViewingHistoryService,
  ) {}

  async getHomeFeed(userId: string) {
    const [recommended, trending] = await Promise.all([
      this.recommendations.forYou(userId),
      this.recommendations.trending(),
    ]);

    const recommendedForYou = recommended.slice(0, 10);
    const freeMoviesForYou = recommended.filter((item) => item.accessType === 'FREE').slice(0, 10);
    const premiumPicks = recommended.filter((item) => item.accessType !== 'FREE').slice(0, 10);

    const continueRows = await this.viewingHistory.listIncomplete(userId, 10);
    const continueWatching = continueRows.map((row) => ({
      movieId: row.episode.movie.id,
      title: row.episode.movie.title,
      ageRating: row.episode.movie.ageRating,
      posterUrl: row.episode.movie.posterUrl,
      positionSeconds: row.positionSeconds,
      durationSeconds: row.durationSeconds,
    }));

    return {
      recommendedForYou,
      freeMoviesForYou,
      premiumPicks,
      trendingMovies: trending.slice(0, 10),
      continueWatching,
    };
  }
}
