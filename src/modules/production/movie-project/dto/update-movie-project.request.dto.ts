import { ApiPropertyOptional } from '@nestjs/swagger';
import { MovieProjectType } from '@prisma/client';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { IfSent } from 'src/common/validation/if-sent';
import { Trim } from 'src/common/validation/trim';
import { TrimEach } from './calendar-day';

/** The only age rating left (owner, 2026-12-01): T18 marks an adults-only film; no rating means any member may watch. */
export const AGE_RATINGS = ['T18'] as const;

/** Only the fields sent are changed; title, idea, genres and studio cannot be cleared (null is refused). */
export class UpdateMovieProjectRequestDto {
  @ApiPropertyOptional()
  @IfSent()
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  title?: string;

  @ApiPropertyOptional()
  @IfSent()
  @Trim()
  @IsString()
  @MinLength(20)
  @MaxLength(20000)
  ideaDescription?: string;

  @ApiPropertyOptional({ type: [String] })
  @IfSent()
  @IsArray()
  @ArrayMaxSize(5)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  genreIds?: string[];

  @ApiPropertyOptional({ type: [String], description: 'A genre name the table lacks is added on the spot.' })
  @IfSent()
  @TrimEach()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(100, { each: true })
  genreNames?: string[];

  @ApiPropertyOptional({ description: 'Catalog synopsis, required before the first episode is published.' })
  @Trim()
  @IsString()
  @MaxLength(5000)
  @IsOptional()
  synopsis?: string;

  @ApiPropertyOptional({
    enum: AGE_RATINGS,
    nullable: true,
    description: 'T18 for an adults-only film; null clears it.',
  })
  @IsIn(AGE_RATINGS)
  @IsOptional()
  ageRating?: (typeof AGE_RATINGS)[number];

  @ApiPropertyOptional({ example: 2026 })
  @IsInt()
  @Min(2000)
  @Max(2100)
  @IsOptional()
  releaseYear?: number;

  @ApiPropertyOptional({
    enum: MovieProjectType,
    description: 'Film format; only before the script is completed, and the planned seasons and episodes must fit it.',
  })
  @IfSent()
  @IsEnum(MovieProjectType)
  projectType?: MovieProjectType;

  @ApiPropertyOptional({ description: 'Active studio from the catalog; only before the hand-off (BR-59).' })
  @IfSent()
  @IsUUID('4')
  studioId?: string;
}
