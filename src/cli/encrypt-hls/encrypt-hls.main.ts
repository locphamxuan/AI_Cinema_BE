import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppConfigModule } from 'src/config/config.module';
import { PrismaModule } from 'src/infrastructure/prisma/prisma.module';
import { StorageModule } from 'src/infrastructure/storage/storage.module';
import { EncryptHlsService } from './encrypt-hls.service';

@Module({
  imports: [AppConfigModule, PrismaModule, StorageModule],
  providers: [EncryptHlsService],
})
class EncryptHlsModule {}

/**
 * `npm run media:encrypt-hls` counts the self-hosted episodes whose segments are still in the clear; `-- --apply`
 * encrypts them with AES-128 (`--limit=5` a few at a time). Run it on the server that holds the R2 settings, after the
 * API that serves the key routes is deployed.
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const limitArg = args.find((arg) => arg.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : undefined;
  const app = await NestFactory.createApplicationContext(EncryptHlsModule, { logger: ['log', 'error', 'warn'] });
  try {
    const report = await app.get(EncryptHlsService).run({ apply, limit });
    for (const failure of report.failed) Logger.error(`${failure.id}: ${failure.reason}`, 'encrypt-hls');
    Logger.log(
      apply
        ? `${report.encrypted.length} encrypted, ${report.skipped.length} already encrypted, ${report.failed.length} failed`
        : `${report.found} episode(s) to encrypt, ${report.skipped.length} already encrypted; add --apply to encrypt`,
      'encrypt-hls',
    );
    if (report.failed.length) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

void main();
