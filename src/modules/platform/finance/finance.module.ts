import { Module } from '@nestjs/common';
import { UserModule } from 'src/modules/identity/user/user.module';
import { FilmFinanceService } from './film-finance.service';
import { FinanceController } from './finance.controller';
import { FinanceJobs } from './finance.jobs';
import { RevenueAllocationModule } from './revenue-allocation.module';

/** MF-5, Admin only: profit per movie (with its BR-48 Monthly-plan share by watch time). */
@Module({
  imports: [UserModule, RevenueAllocationModule],
  controllers: [FinanceController],
  providers: [FilmFinanceService, FinanceJobs],
})
export class FinanceModule {}
