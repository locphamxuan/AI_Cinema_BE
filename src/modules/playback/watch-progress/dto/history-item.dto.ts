import { ApiProperty } from '@nestjs/swagger';

/** One row of the member's watch history, newest first. */
export class HistoryItemDto {
  @ApiProperty({ example: '0f9c8e2a-2f1b-4a53-9d4f-6f0b6a1d2c33' })
  episodeId: string;

  @ApiProperty({ example: 'Tập 5: Thành phố Neon' })
  episodeTitle: string;

  @ApiProperty({ example: 5 })
  episodeNumber: number;

  @ApiProperty({ example: null, nullable: true })
  thumbnailUrl: string | null;

  @ApiProperty({
    example: '/uploads/movies/poster.jpg',
    nullable: true,
    description: 'Poster of the movie; clients fall back to it when the episode has no thumbnail.',
  })
  posterUrl: string | null;

  @ApiProperty({ example: '3a71f0d4-9c22-4c6b-8f31-1a2b3c4d5e6f' })
  movieId: string;

  @ApiProperty({ example: 'Sài Gòn 2046' })
  movieTitle: string;

  @ApiProperty({ example: 320 })
  positionSeconds: number;

  @ApiProperty({ example: 1320, nullable: true })
  durationSeconds: number | null;

  @ApiProperty({ example: false })
  completed: boolean;

  @ApiProperty({
    example: true,
    description: 'False when the episode was taken down; the row stays in history but must not be opened.',
  })
  available: boolean;

  @ApiProperty({
    example: false,
    description: 'The episode was taken down for good: kept in the history, left out of "Đang xem dở".',
  })
  removed: boolean;

  @ApiProperty({
    example: null,
    nullable: true,
    description: 'Why the row cannot be opened when available is false (under revision or removed).',
  })
  notice: string | null;

  @ApiProperty({ example: '2026-10-15T10:00:00.000Z', nullable: true })
  lastWatchedAt: Date | null;
}
