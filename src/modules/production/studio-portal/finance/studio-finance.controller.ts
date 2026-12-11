import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { DisputeRequestDto } from 'src/modules/platform/finance/settlement/dto/settlement.request.dto';
import { StatementStudioService } from 'src/modules/platform/finance/settlement/statement-studio.service';
import { StudioAccountService } from 'src/modules/production/studio/studio-account.service';

const ID = new ParseUUIDPipe({ version: '4' });

/**
 * Studio revenue sharing, the studio's side (RS-11, RS-13): its own finalized statements, fees and recorded payments,
 * read-only, and its answer to a statement. The studio always comes from the logged-in account, never the request.
 */
@ApiTags('studio-portal')
@ApiBearerAuth()
@Controller('studio-portal/finance')
@RequirePermission(PERMISSION.STUDIO_PORTAL)
export class StudioFinanceController {
  constructor(
    private readonly statements: StatementStudioService,
    private readonly accounts: StudioAccountService,
  ) {}

  @Get('summary')
  @ApiOperation({ summary: 'Revenue share accrued, paid and owed, fixed fees, statements waiting on the studio' })
  async summary(@CurrentUser() user: AuthenticatedUser) {
    return this.statements.summary(await this.accounts.studioOf(user));
  }

  @Get('statements')
  @ApiOperation({ summary: 'The finalized statements of this studio, newest first' })
  async list(@CurrentUser() user: AuthenticatedUser) {
    return this.statements.list(await this.accounts.studioOf(user));
  }

  @Get('statements/:statementId')
  @ApiOperation({ summary: 'A statement with the basis of every line, adjustments, payments and disputes' })
  async detail(@Param('statementId', ID) statementId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.statements.detail(await this.accounts.studioOf(user), statementId);
  }

  @Get('statements/:statementId/pdf')
  @ApiOperation({ summary: 'Download the statement as a PDF' })
  async pdf(@Param('statementId', ID) statementId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.statements.pdf(await this.accounts.studioOf(user), statementId);
  }

  @Post('statements/:statementId/acknowledge')
  @HttpCode(200)
  @ApiOperation({ summary: 'Acknowledge a statement within its 7 days' })
  async acknowledge(@Param('statementId', ID) statementId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.statements.acknowledge(await this.account(user), statementId);
  }

  @Post('statements/:statementId/disputes')
  @ApiOperation({
    summary: 'Dispute a statement within its 7 days, with a reason; payment is held until AI Cinema answers',
  })
  async dispute(
    @Param('statementId', ID) statementId: string,
    @Body() dto: DisputeRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.statements.dispute(await this.account(user), statementId, dto.reason);
  }

  @Get('payments')
  @ApiOperation({ summary: 'The fixed fees of its signed contracts and every payment recorded for this studio' })
  async payments(@CurrentUser() user: AuthenticatedUser) {
    return this.statements.payments(await this.accounts.studioOf(user));
  }

  private async account(user: AuthenticatedUser) {
    return { studioId: await this.accounts.studioOf(user), userId: user.id };
  }
}
