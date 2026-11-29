import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppConfigModule } from 'src/config/config.module';
import { MediaProcessorModule } from 'src/infrastructure/media/media-processor.module';
import { PrismaModule } from 'src/infrastructure/prisma/prisma.module';
import { StorageModule } from 'src/infrastructure/storage/storage.module';
import { Mp4ToHlsService } from './mp4-to-hls.service';

@Module({
  imports: [AppConfigModule, PrismaModule, StorageModule, MediaProcessorModule],
  providers: [Mp4ToHlsService],
})
class Mp4ToHlsModule {}

/**
 * `npm run media:mp4-to-hls` lists the MP4 episodes; `-- --apply` converts them, `-- --apply --limit=5` a few at a
 * time. Needs ffmpeg and the R2 settings of the target database's environment.
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const limitArg = args.find((arg) => arg.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : undefined;

  const app = await NestFactory.createApplicationContext(Mp4ToHlsModule, { logger: ['log', 'error', 'warn'] });
  try {
    const service = app.get(Mp4ToHlsService);
    if (!apply) {
      for (const asset of await service.pending(limit)) Logger.log(`${asset.id} ${asset.streamUrl}`, 'mp4-to-hls');
    }
    const report = await service.run({ apply, limit });
    Logger.log(
      apply
        ? `${report.converted.length}/${report.found} converted, ${report.failed.length} failed`
        : `${report.found} MP4 episode(s); add --apply to convert them`,
      'mp4-to-hls',
    );
    if (report.failed.length) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

void main();
