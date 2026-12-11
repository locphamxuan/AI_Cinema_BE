import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { CommissionService } from './commission.service';
import { ContractFeeService } from './contract-fee.service';
import { CommissionPaymentRequestDto, StudioPaymentRequestDto } from './dto/payment.request.dto';

const ID = new ParseUUIDPipe({ version: '4' });

/** What the platform owes the studios, the Admin's side: commissions per film and fixed fees, and their payments. */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Controller('admin/finance')
@RequirePermission(PERMISSION.FINANCE_SETTLEMENT_MANAGE)
export class CommissionController {
  constructor(
    private readonly commissions: CommissionService,
    private readonly fees: ContractFeeService,
  ) {}

  @Get('commissions')
  @ApiOperation({ summary: 'Per film and studio: commission on episode unlocks earned, paid and still owed' })
  ledgers() {
    return this.commissions.ledgers();
  }

  @Post('commissions/:movieId/payments')
  @ApiOperation({ summary: "Record a transfer of a film's commission to its studio, made outside the system" })
  payCommission(
    @Param('movieId', ID) movieId: string,
    @Body() dto: CommissionPaymentRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.commissions.recordPayment(movieId, dto, user.id);
  }

  @Get('contract-fees')
  @ApiOperation({ summary: 'The fixed production fee of every signed contract: agreed, paid, outstanding' })
  contractFees() {
    return this.fees.fees();
  }

  @Post('contract-fees/:contractId/payments')
  @ApiOperation({ summary: 'Record a fixed-fee transfer made outside the system' })
  payFee(
    @Param('contractId', ID) contractId: string,
    @Body() dto: StudioPaymentRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.fees.recordPayment(contractId, dto, user.id);
  }
}
