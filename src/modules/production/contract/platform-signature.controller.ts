import { Controller, Delete, Get, HttpCode, HttpStatus, Post, UploadedFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { PlatformSignatureService } from './platform-signature.service';
import { SignatureUpload } from './signature-upload';

/** AI Cinema's signature image, on the contract tab of the platform settings (11/12/2026). Admin only. */
@ApiTags('platform-settings')
@ApiBearerAuth()
@Controller('admin/platform-settings/contract-signature')
@RequirePermission(PERMISSION.PLATFORM_SETTINGS_MANAGE)
export class PlatformSignatureController {
  constructor(private readonly signatures: PlatformSignatureService) {}

  @Get()
  @ApiOperation({ summary: "Whether AI Cinema's signature image is on file, and when it was last changed" })
  get() {
    return this.signatures.get();
  }

  @Get('content')
  @ApiOperation({ summary: "AI Cinema's signature image" })
  content() {
    return this.signatures.content();
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @SignatureUpload()
  @ApiOperation({
    summary: "Upload or replace AI Cinema's signature image (PNG/JPEG), drawn into Bên A of every contract",
  })
  upload(@UploadedFile() file: Express.Multer.File | undefined, @CurrentUser('id') userId: string) {
    return this.signatures.upload(file, userId);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: "Remove AI Cinema's signature image; Content Managers cannot sign until a new one is uploaded",
  })
  remove(@CurrentUser('id') userId: string) {
    return this.signatures.remove(userId);
  }
}
