import { Module } from '@nestjs/common';
import { UserModule } from 'src/modules/identity/user/user.module';
import { CommissionModule } from './commission/commission.module';
import { FinanceController } from './finance.controller';

/** MF-5, Admin only: profit per film, the platform's Monthly-plan revenue, and what the studios are owed. */
@Module({
  imports: [UserModule, CommissionModule],
  controllers: [FinanceController],
})
export class FinanceModule {}
