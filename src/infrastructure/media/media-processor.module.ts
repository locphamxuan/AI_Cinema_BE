import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from 'src/config/app-config';
import { FfmpegMediaProcessor, MediaProcessor } from './media-processor';

/** FFmpeg: shared by episode ingest and by ad videos, whose length it reads. */
@Module({
  providers: [
    {
      provide: MediaProcessor,
      inject: [APP_CONFIG],
      useFactory: ({ media }: AppConfig): MediaProcessor =>
        new FfmpegMediaProcessor(media.ffmpegPath, media.ffprobePath),
    },
  ],
  exports: [MediaProcessor],
})
export class MediaProcessorModule {}
