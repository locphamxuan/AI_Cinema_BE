import { Module } from '@nestjs/common';
import { UserPreferenceController } from './user-preference.controller';
import { UserPreferenceService } from './user-preference.service';
import { ViewingHistoryModule } from 'src/modules/viewing-history/viewing-history.module';

@Module({
  imports: [ViewingHistoryModule],
  controllers: [UserPreferenceController],
  providers: [UserPreferenceService],
  exports: [UserPreferenceService],
})
export class UserPreferenceModule {}
