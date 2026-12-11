import { Module } from '@nestjs/common';
import { ProjectAccessModule } from 'src/modules/production/project-access/project-access.module';
import { FilmFinanceService } from '../film-finance.service';
import { ContractFeeService } from './contract-fee.service';
import { ProjectFinanceController } from './project-finance.controller';
import { ProjectFinanceService } from './project-finance.service';
import { SettlementSource } from './settlement-source';
import { SettlementController } from './settlement.controller';
import { SettlementService } from './settlement.service';
import { StatementAdminService } from './statement-admin.service';
import { StatementStudioService } from './statement-studio.service';

/** Studio revenue sharing (11/12/2026): monthly statements for the Admin, the studio and the Content Manager. */
@Module({
  imports: [ProjectAccessModule],
  controllers: [SettlementController, ProjectFinanceController],
  providers: [
    SettlementSource,
    SettlementService,
    StatementAdminService,
    StatementStudioService,
    ContractFeeService,
    ProjectFinanceService,
    FilmFinanceService,
  ],
  exports: [SettlementService, StatementStudioService, FilmFinanceService],
})
export class SettlementModule {}
