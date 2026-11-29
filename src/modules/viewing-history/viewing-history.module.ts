import { Module } from '@nestjs/common';
import { ViewingHistoryService } from './viewing-history.service';

@Module({
  providers: [ViewingHistoryService],
  exports: [ViewingHistoryService],
})
export class ViewingHistoryModule {}
