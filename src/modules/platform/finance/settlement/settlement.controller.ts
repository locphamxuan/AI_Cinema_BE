import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { ContractFeeService } from './contract-fee.service';
import { AdjustmentRequestDto, ResolveDisputeRequestDto, StudioPaymentRequestDto } from './dto/settlement.request.dto';
import { SettlementService } from './settlement.service';
import { StatementAdminService } from './statement-admin.service';

const ID = new ParseUUIDPipe({ version: '4' });

/** Studio revenue sharing, the Admin's side: monthly statements, adjustments, disputes and recorded payments. */
@ApiTags('admin-finance')
@ApiBearerAuth()
@Controller('admin/finance')
@RequirePermission(PERMISSION.FINANCE_SETTLEMENT_MANAGE)
export class SettlementController {
  constructor(
    private readonly settlements: SettlementService,
    private readonly statements: StatementAdminService,
    private readonly fees: ContractFeeService,
  ) {}

  @Get('settlements')
  @ApiOperation({ summary: 'Every month worked out so far, newest first, with its totals' })
  periods() {
    return this.settlements.periods();
  }

  @Post('settlements/:period/recalculate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Work out the draft statements of a month that is over and not finalized' })
  recalculate(@Param('period') period: string, @CurrentUser() user: AuthenticatedUser) {
    return this.settlements.recalculate(period, user.id);
  }

  @Post('settlements/:period/finalize')
  @HttpCode(200)
  @ApiOperation({ summary: 'Finalize a month: its statements go to the studios, which have 7 days to answer' })
  finalize(@Param('period') period: string, @CurrentUser() user: AuthenticatedUser) {
    return this.settlements.finalize(period, user.id);
  }

  @Get('settlements/:period/statements')
  @ApiOperation({ summary: 'The statements of a month with their payment status' })
  statementsOf(@Param('period') period: string) {
    return this.statements.ofPeriod(period);
  }

  @Post('settlements/:period/adjustments')
  @ApiOperation({ summary: "Add a manual adjustment, with its reason, to a studio's draft statement" })
  adjust(@Param('period') period: string, @Body() dto: AdjustmentRequestDto, @CurrentUser() user: AuthenticatedUser) {
    return this.statements.addAdjustment(period, dto, user.id);
  }

  @Delete('adjustments/:adjustmentId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Take back a manual adjustment while its statement is a draft' })
  async removeAdjustment(@Param('adjustmentId', ID) adjustmentId: string, @CurrentUser() user: AuthenticatedUser) {
    await this.statements.removeAdjustment(adjustmentId, user.id);
  }

  @Get('statements/:statementId')
  @ApiOperation({ summary: 'A statement with its lines, adjustments, payments and disputes' })
  statement(@Param('statementId', ID) statementId: string) {
    return this.statements.detail(statementId);
  }

  @Post('statements/:statementId/payments')
  @ApiOperation({ summary: 'Record a revenue-share transfer made outside the system' })
  payStatement(
    @Param('statementId', ID) statementId: string,
    @Body() dto: StudioPaymentRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.statements.recordStatementPayment(statementId, dto, user.id);
  }

  @Post('disputes/:disputeId/resolve')
  @HttpCode(200)
  @ApiOperation({ summary: "Answer a studio's dispute; the statement is the studio's to acknowledge again" })
  resolve(
    @Param('disputeId', ID) disputeId: string,
    @Body() dto: ResolveDisputeRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.statements.resolveDispute(disputeId, dto.response, user.id);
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
