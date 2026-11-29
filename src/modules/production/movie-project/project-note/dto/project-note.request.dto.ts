import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** A message between the Admin and the Content Manager of a project. */
export class SendProjectNoteRequestDto {
  @ApiProperty({
    example: 'Phim đang bị phản ánh lỗi tiếng ở tập 4, nhờ kiểm tra và gỡ để sửa nếu cần.',
    maxLength: 2000,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  message: string;
}
