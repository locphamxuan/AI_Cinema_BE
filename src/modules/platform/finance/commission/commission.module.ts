import { Module } from '@nestjs/common';
import { ProjectAccessModule } from 'src/modules/production/project-access/project-access.module';
import { FilmFinanceService } from '../film-finance.service';
import { CommissionSource } from './commission-source';
import { CommissionController } from './commission.controller';
import { CommissionService } from './commission.service';
import { ContractFeeService } from './contract-fee.service';
import { ProjectFinanceController } from './project-finance.controller';
import { ProjectFinanceService } from './project-finance.service';

/** What the platform owes the studios (11/12/2026): commissions per film and fixed fees, for every side that reads it. */
@Module({
  imports: [ProjectAccessModule],
  controllers: [CommissionController, ProjectFinanceController],
  providers: [CommissionSource, CommissionService, ContractFeeService, ProjectFinanceService, FilmFinanceService],
  exports: [CommissionService, FilmFinanceService],
})
export class CommissionModule {}
