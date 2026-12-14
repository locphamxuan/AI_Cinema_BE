import { Module } from '@nestjs/common';
import { ProjectAccessModule } from 'src/modules/production/project-access/project-access.module';
import { FilmFinanceService } from '../film-finance.service';
import { CommissionMonths } from './commission-months';
import { CommissionSource } from './commission-source';
import { CommissionController } from './commission.controller';
import { CommissionService } from './commission.service';
import { ContractValueService } from './contract-value.service';
import { ProjectFinanceController } from './project-finance.controller';
import { ProjectFinanceService } from './project-finance.service';

/** What the studios earn (12/12/2026): commissions per film and contract values, for every side that reads it. */
@Module({
  imports: [ProjectAccessModule],
  controllers: [CommissionController, ProjectFinanceController],
  providers: [
    CommissionSource,
    CommissionMonths,
    CommissionService,
    ContractValueService,
    ProjectFinanceService,
    FilmFinanceService,
  ],
  exports: [CommissionMonths, CommissionService, ContractValueService, FilmFinanceService],
})
export class CommissionModule {}
