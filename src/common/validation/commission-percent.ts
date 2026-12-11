import { applyDecorators } from '@nestjs/common';
import { IsInt, Max, Min } from 'class-validator';

/** A studio commission on episode unlocks: a whole percent from 0 to 100 (11/12/2026). */
export function IsCommissionPercent(): PropertyDecorator {
  return applyDecorators(IsInt(), Min(0), Max(100));
}
