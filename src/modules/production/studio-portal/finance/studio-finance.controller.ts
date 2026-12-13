import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { CommissionMonths } from 'src/modules/platform/finance/commission/commission-months';
import { CommissionService } from 'src/modules/platform/finance/commission/commission.service';
import { ContractValueService } from 'src/modules/platform/finance/commission/contract-value.service';
import { StudioAccountService } from 'src/modules/production/studio/studio-account.service';

/**
 * What the studio earns, its own side (RS-13), read-only: the commission on the unlocks of the episodes it delivered,
 * film by film, and the value of each signed contract, earned once the Content Manager approved the film. Payments are
 * reconciled outside the system. The studio always comes from the logged-in account; no member data is ever shown.
 */
@ApiTags('studio-portal')
@ApiBearerAuth()
@Controller('studio-portal/finance')
@RequirePermission(PERMISSION.STUDIO_PORTAL)
export class StudioFinanceController {
  constructor(
    private readonly commissions: CommissionService,
    private readonly months: CommissionMonths,
    private readonly contracts: ContractValueService,
    private readonly accounts: StudioAccountService,
  ) {}

  @Get('summary')
  @ApiOperation({ summary: 'Commission earned, and contract values earned or awaiting approval' })
  async summary(@CurrentUser() user: AuthenticatedUser) {
    return this.commissions.summary(await this.accounts.studioOf(user));
  }

  @Get('months')
  @ApiOperation({ summary: 'The last 12 months: unlocks, revenue and commission of each, the current month last' })
  async monthsOf(@CurrentUser() user: AuthenticatedUser) {
    return this.months.of(await this.accounts.studioOf(user));
  }

  @Get('commissions')
  @ApiOperation({ summary: 'Per film: the unlocks of its episodes and the commission' })
  async commissionsOf(@CurrentUser() user: AuthenticatedUser) {
    return this.commissions.ledgers({ studioId: await this.accounts.studioOf(user) });
  }

  @Get('contracts')
  @ApiOperation({ summary: 'The value of each signed contract and whether the film was approved' })
  async contractValues(@CurrentUser() user: AuthenticatedUser) {
    return this.contracts.values(await this.accounts.studioOf(user));
  }
}
