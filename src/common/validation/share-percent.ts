import { applyDecorators } from '@nestjs/common';
import { IsInt, Max, Min } from 'class-validator';

/** A studio revenue share: a whole percent from 0 to 100 (the Admin's ceiling is checked by the service). */
export function IsSharePercent(): PropertyDecorator {
  return applyDecorators(IsInt(), Min(0), Max(100));
}
