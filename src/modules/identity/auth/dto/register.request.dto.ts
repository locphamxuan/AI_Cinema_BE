import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsDateString, IsEmail, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { PASSWORD_HINT, PASSWORD_RULE } from './password-rule';

import { NormalizeEmail, Trim } from 'src/common/validation/trim';

/**
 * Public sign-up of a viewer account. Staff roles (Content Manager, Staff, Admin, Studio) are
 * never self-assigned: the Admin creates them.
 */
export class RegisterRequestDto {
  @ApiProperty({ example: 'thanhvien@gmail.com', description: 'Email of the new account.' })
  @NormalizeEmail()
  @IsEmail()
  @MaxLength(255)
  email: string;

  @ApiProperty({ example: 'Aicinema@123', description: PASSWORD_HINT })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  @Matches(PASSWORD_RULE, { message: PASSWORD_HINT })
  password: string;

  @ApiProperty({ example: 'Nguyen Minh Anh', description: 'Display name of the account owner.' })
  @Trim()
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  fullName: string;

  @ApiProperty({ example: '2003-05-14', description: 'Date of birth; members must be 18 or older (BR-54).' })
  @IsDateString({ strict: true })
  dateOfBirth: string;

  @ApiProperty({
    example: true,
    description: 'The member ticked "accept the terms of use"; anything but true is refused.',
  })
  @Equals(true, { message: 'You must accept the terms of use' })
  acceptedTerms: boolean;
}
