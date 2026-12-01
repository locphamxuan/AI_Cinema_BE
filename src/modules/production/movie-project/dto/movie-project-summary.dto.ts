import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MovieProjectType, ProjectStatus } from '@prisma/client';

/** One row of the project list. */
export class MovieProjectSummaryDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ example: 'Căn Hộ Số 13' })
  title: string;

  @ApiProperty({ enum: ProjectStatus })
  status: ProjectStatus;

  @ApiPropertyOptional({ enum: MovieProjectType, nullable: true })
  projectType: MovieProjectType | null;

  @ApiPropertyOptional({ example: { id: '8c1b2f3e-…', name: 'Studio Ánh Trăng' }, nullable: true })
  studio: { id: string; name: string } | null;

  @ApiProperty({ description: 'The Content Manager who owns the project.' })
  managerId: string;

  @ApiProperty({ example: { episodes: 12 } })
  _count: { episodes: number };

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({ description: 'Newest change of the project: its latest content event, else its own update time.' })
  lastActivityAt: Date;
}
