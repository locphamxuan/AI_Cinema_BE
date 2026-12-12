import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PERMISSION } from 'src/common/auth/permissions';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { CommissionService } from './commission.service';

/** What the studios earn, the Admin's side: the commission per film and studio. Payments are tracked outside. */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Controller('admin/finance')
@RequirePermission(PERMISSION.FINANCE_SETTLEMENT_MANAGE)
export class CommissionController {
  constructor(private readonly commissions: CommissionService) {}

  @Get('commissions')
  @ApiOperation({ summary: 'Per film and studio: the commission earned on episode unlocks' })
  ledgers() {
    return this.commissions.ledgers();
  }
}
