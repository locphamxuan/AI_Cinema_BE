import { Module } from '@nestjs/common';
import { ViewingHistoryService } from './viewing-history.service';

/** Viewing history read model over the existing watch_progress table (no new table). */
@Module({
  providers: [ViewingHistoryService],
  exports: [ViewingHistoryService],
})
export class ViewingHistoryModule {}
