import { Module } from '@nestjs/common';
import { UserModule } from 'src/modules/identity/user/user.module';
import { FinanceController } from './finance.controller';
import { FinanceJobs } from './finance.jobs';
import { RevenueAllocationModule } from './revenue-allocation.module';
import { SettlementModule } from './settlement/settlement.module';

/** MF-5, Admin only: profit per movie (with its BR-48 Monthly-plan share by watch time) and the studio statements. */
@Module({
  imports: [UserModule, RevenueAllocationModule, SettlementModule],
  controllers: [FinanceController],
  providers: [FinanceJobs],
})
export class FinanceModule {}
