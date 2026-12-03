import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { unicodeFontPath } from 'src/infrastructure/pdf/unicode-font';
import { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { type BriefContent, renderBriefPdf } from './brief-pdf';

export interface BriefStudio {
  name: string;
  contactName: string | null;
}

/** Who the brief comes from and the fee it offers. */
export interface BriefContext {
  /** The Admin changing the studio: named in the PDF as the studio's contact. */
  senderId: string;
  /** Production fee (VND) offered to the studio, already checked against the budget left. */
  offeredFeeVnd: number;
}

export interface PreparedBrief {
  briefKey: string;
  offeredFeeVnd: number;
}

/**
 * Builds the brief a new studio receives when the Admin changes the studio: the Admin is its contact. The PDF is
 * generated from the project as it is now and stored privately; the new studio reads it on Studio Web, since no
 * email goes to studios any more (03/12/2026).
 */
@Injectable()
export class BriefService {
  private readonly logger = new Logger(BriefService.name);
  private readonly fontPath: string | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.fontPath = unicodeFontPath(config.briefFontPath);
    if (!this.fontPath) this.logger.warn('No font with Vietnamese glyphs found; briefs drop diacritics');
  }

  /** `seasonId` limits the brief to one season; null briefs every episode of the project. */
  async prepare(
    projectId: string,
    studio: BriefStudio,
    seasonId: string | null,
    context: BriefContext,
  ): Promise<PreparedBrief> {
    const sender = await this.prisma.user.findUniqueOrThrow({
      where: { id: context.senderId },
      select: { fullName: true, email: true },
    });
    const project = await this.prisma.movieProject.findUniqueOrThrow({
      where: { id: projectId },
      include: {
        movie: {
          include: {
            genres: { include: { genre: { select: { name: true } } } },
            episodes: {
              where: seasonId ? { seasonId } : {},
              orderBy: { episodeNumber: 'asc' },
              include: { season: { select: { seasonNumber: true } } },
            },
          },
        },
      },
    });
    const { movie } = project;

    const content: BriefContent = {
      movieTitle: movie.title,
      scope: seasonId ? `Mùa ${movie.episodes[0]?.season.seasonNumber ?? ''}` : 'Toàn bộ dự án',
      studioName: studio.name,
      studioContact: studio.contactName,
      contactName: sender.fullName,
      contactEmail: sender.email,
      ideaDescription: project.ideaDescription,
      genres: movie.genres.map(({ genre }) => genre.name),
      offeredFeeVnd: context.offeredFeeVnd,
      episodes: movie.episodes.map((episode) => ({
        episodeNumber: episode.episodeNumber,
        seasonNumber: episode.season.seasonNumber,
        title: episode.title,
        targetDurationSeconds: episode.targetDurationSeconds,
        dueDate: episode.deliveryDeadline,
      })),
      issuedAt: new Date(),
    };

    const briefKey = `movies/${projectId}/briefs/${randomUUID()}.pdf`;
    await this.storage.putBuffer(briefKey, await renderBriefPdf(content, this.fontPath), 'application/pdf', 'private');

    return { briefKey, offeredFeeVnd: context.offeredFeeVnd };
  }
}
