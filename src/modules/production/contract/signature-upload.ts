import { applyDecorators, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { SIGNATURE_BODY } from './dto/contract.request.dto';
import { SIGNATURE_MAX_BYTES } from './signature-image';

/**
 * The `file` field of the profile signature upload: one signature image (PNG/JPEG), kept in memory so it can be checked
 * before anything is stored. memoryStorage is named on purpose — the studio portal also registers a disk-backed
 * MulterModule for episode videos, which would otherwise swallow the buffer.
 */
export function SignatureUpload() {
  return applyDecorators(
    UseInterceptors(
      FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: SIGNATURE_MAX_BYTES, files: 1 } }),
    ),
    ApiConsumes('multipart/form-data'),
    ApiBody(SIGNATURE_BODY),
  );
}
