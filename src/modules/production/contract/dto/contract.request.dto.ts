import { ApiProperty, ApiPropertyOptional, type ApiBodyOptions } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { IsSharePercent } from 'src/common/validation/share-percent';
import { Trim } from 'src/common/validation/trim';
import { IsVnd } from 'src/modules/production/production-cost/dto/vnd';

/** Content Manager: open the negotiation of a hand-off with a template contract (no cost yet). */
export class CreateContractRequestDto {
  @ApiPropertyOptional({ description: 'Working terms shown to the studio; a standard clause is used when left out.' })
  @Trim()
  @IsString()
  @MaxLength(5000)
  @IsOptional()
  terms?: string;
}

/**
 * The offer either side counter-proposes: the cost (VND, whole thousands) and the studio's two revenue shares
 * (11/12/2026), at least one of them changed; the signer's profile signature image is drawn into the copy it signs.
 */
export class ContractOfferRequestDto {
  @ApiProperty({ example: 170_000_000 })
  @IsVnd()
  costVnd: number;

  @ApiProperty({ example: 20, description: "Studio share of the film's Monthly-plan revenue (%)" })
  @IsSharePercent()
  svodSharePercent: number;

  @ApiProperty({ example: 25, description: "Studio share of its episodes' unlock revenue (%)" })
  @IsSharePercent()
  tvodSharePercent: number;
}

/**
 * The studio signing the contract it received: what it leaves out it signs at the value printed on it, the budget
 * ceiling and the default shares; what it fills in it proposes, which the copy it signs then prints.
 */
export class ProposeContractRequestDto {
  @ApiPropertyOptional({ example: 170_000_000, description: 'Left out: sign at the budget ceiling' })
  @IsVnd()
  @IsOptional()
  costVnd?: number;

  @ApiPropertyOptional({ example: 20, description: 'Left out: the default Monthly-plan share' })
  @IsSharePercent()
  @IsOptional()
  svodSharePercent?: number;

  @ApiPropertyOptional({ example: 25, description: 'Left out: the default episode-unlock share' })
  @IsSharePercent()
  @IsOptional()
  tvodSharePercent?: number;
}

const SIGNATURE_FILE = {
  type: 'string',
  format: 'binary',
  description: 'Signature image, PNG or JPEG (≤ 2 MB, at least 150x50 px, at most 4000 px a side)',
};

/** The multipart body of the profile signature upload: one `file` field holding the signature image. */
export const SIGNATURE_BODY: ApiBodyOptions = {
  schema: { type: 'object', required: ['file'], properties: { file: SIGNATURE_FILE } },
};
