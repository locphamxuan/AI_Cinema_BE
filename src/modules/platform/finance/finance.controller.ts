import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PERMISSION } from 'src/common/auth/permissions';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { FilmFinanceService } from './film-finance.service';

/** MF-5 Financial Dashboard and Analytics — every route is the Admin's only. */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Controller('admin/finance')
export class FinanceController {
  constructor(private readonly films: FilmFinanceService) {}

  @Get('films')
  @RequirePermission(PERMISSION.FINANCE_REPORT_READ)
  @ApiOperation({
    summary: 'Per movie: cost, episode unlocks less refunds, studio commission, profit; Monthly-plan revenue per month',
  })
  filmFinance() {
    return this.films.films();
  }
}
