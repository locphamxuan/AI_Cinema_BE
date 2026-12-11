import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { CommissionService } from 'src/modules/platform/finance/commission/commission.service';
import { StudioAccountService } from 'src/modules/production/studio/studio-account.service';

/**
 * What AI Cinema owes the studio, its own side (RS-13), read-only: the commission on the unlocks of the episodes it
 * delivered, film by film, the fixed fees of its contracts and every payment recorded. The studio always comes from
 * the logged-in account, never the request; no member data is ever shown.
 */
@ApiTags('studio-portal')
@ApiBearerAuth()
@Controller('studio-portal/finance')
@RequirePermission(PERMISSION.STUDIO_PORTAL)
export class StudioFinanceController {
  constructor(
    private readonly commissions: CommissionService,
    private readonly accounts: StudioAccountService,
  ) {}

  @Get('summary')
  @ApiOperation({ summary: 'Commission earned, paid and owed, and the fixed fees of its signed contracts' })
  async summary(@CurrentUser() user: AuthenticatedUser) {
    return this.commissions.summary(await this.accounts.studioOf(user));
  }

  @Get('commissions')
  @ApiOperation({ summary: 'Per film: the unlocks of its episodes, the commission, the payments and what is owed' })
  async commissionsOf(@CurrentUser() user: AuthenticatedUser) {
    return this.commissions.ledgers({ studioId: await this.accounts.studioOf(user) });
  }

  @Get('payments')
  @ApiOperation({ summary: 'The fixed fees of its signed contracts and every payment recorded for this studio' })
  async payments(@CurrentUser() user: AuthenticatedUser) {
    return this.commissions.payments(await this.accounts.studioOf(user));
  }
}
