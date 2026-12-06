import { Controller, Delete, Get, HttpCode, HttpStatus, Post, UploadedFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { MySignatureService } from './my-signature.service';
import { SignatureUpload } from './signature-upload';

/**
 * The signature image of the signed-in Admin or Studio account, kept in its profile. The Admin's is the one drawn into
 * AI Cinema's block of every contract a Content Manager signs; Content Managers keep none (06/12/2026).
 */
@ApiTags('profile')
@ApiBearerAuth()
@Controller('me/signature')
@RequirePermission(PERMISSION.PLATFORM_SETTINGS_MANAGE, PERMISSION.STUDIO_PORTAL)
export class MySignatureController {
  constructor(private readonly signatures: MySignatureService) {}

  @Get()
  @ApiOperation({ summary: 'Whether a signature image is on file, and when it was last changed' })
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.signatures.get(user.id);
  }

  @Get('content')
  @ApiOperation({ summary: 'The signature image on file' })
  content(@CurrentUser() user: AuthenticatedUser) {
    return this.signatures.content(user.id);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @SignatureUpload()
  @ApiOperation({
    summary:
      "Upload or replace the signature image (PNG/JPEG): the Admin's is drawn into AI Cinema's block of every contract, the studio's into its own",
  })
  upload(@UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: AuthenticatedUser) {
    return this.signatures.upload(user.id, file);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove the signature image from your profile' })
  remove(@CurrentUser() user: AuthenticatedUser) {
    return this.signatures.remove(user.id);
  }
}
