import { Body, Controller, Get, HttpCode, Param, ParseEnumPipe, ParseUUIDPipe, Post } from '@nestjs/common';
import { ContractDocumentSide } from '@prisma/client';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedUser } from 'src/common/auth/authenticated-user';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { ContractDocumentService } from './contract-document.service';
import { ContractService } from './contract.service';
import { ContractOfferRequestDto, CreateContractRequestDto } from './dto/contract.request.dto';
import { ContractTemplateService } from './template/contract-template.service';

const ID = new ParseUUIDPipe({ version: '4' });
const SIDE = new ParseEnumPipe(ContractDocumentSide);

/** MF-1 contract negotiation between the project's Content Manager and its studio (AI Cinema side; the studio uses /studio-portal). */
@ApiTags('contracts')
@ApiBearerAuth()
@Controller()
export class ContractController {
  constructor(
    private readonly contracts: ContractService,
    private readonly documents: ContractDocumentService,
    private readonly templates: ContractTemplateService,
  ) {}

  @Post('projects/:projectId/contracts')
  @RequirePermission(PERMISSION.CONTRACT_MANAGE)
  @ApiOperation({
    summary:
      "Content Manager: send the project's studio its template contract again (normally sent when the scripts are completed)",
  })
  create(
    @Param('projectId', ID) projectId: string,
    @Body() dto: CreateContractRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.contracts.resend(projectId, dto.terms, user);
  }

  @Get('contracts/share-limits')
  @RequirePermission(PERMISSION.CONTRACT_MANAGE)
  @ApiOperation({ summary: 'The revenue shares a new contract prints and the most either side may propose (%)' })
  shareLimits() {
    return this.contracts.shareLimits();
  }

  @Get('projects/:projectId/contracts')
  @ApiOperation({ summary: 'Every negotiation round of the project with its studio' })
  list(@Param('projectId', ID) projectId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.contracts.list(projectId, user);
  }

  @Post('contracts/:contractId/sign')
  @HttpCode(200)
  @RequirePermission(PERMISSION.CONTRACT_MANAGE)
  @ApiOperation({
    summary:
      "Content Manager: agree with the studio's cost; AI Cinema's signature image from the platform settings is drawn in, both signatures complete the contract and the FINAL copy is rendered",
  })
  sign(@Param('contractId', ID) contractId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.contracts.sign(contractId, user);
  }

  @Post('contracts/:contractId/counter')
  @HttpCode(200)
  @RequirePermission(PERMISSION.CONTRACT_MANAGE)
  @ApiOperation({
    summary:
      "Content Manager: answer the studio's own offer with a new cost and revenue shares, signed with AI Cinema's signature image from the platform settings; the studio then signs it",
  })
  counter(
    @Param('contractId', ID) contractId: string,
    @Body() dto: ContractOfferRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.contracts.counter(contractId, dto, user);
  }

  @Get('contracts/:contractId/documents')
  @RequirePermission(PERMISSION.CONTRACT_DOCUMENT_READ)
  @ApiOperation({
    summary: 'The signed copies of a round: with the AI Cinema signature, the studio one, and FINAL with both',
  })
  documentsOf(@Param('contractId', ID) contractId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.documents.list(contractId, user);
  }

  @Get('contracts/:contractId/template')
  @RequirePermission(PERMISSION.CONTRACT_DOCUMENT_READ)
  @ApiOperation({
    summary: 'Download the unsigned template of a round, filled with the project and its budget ceiling',
  })
  template(@Param('contractId', ID) contractId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.forStaff(contractId, user);
  }

  @Get('contracts/:contractId/documents/:side/content')
  @RequirePermission(PERMISSION.CONTRACT_DOCUMENT_READ)
  @ApiOperation({
    summary: 'Download the ADMIN (AI Cinema), STUDIO or FINAL signed copy — the FINAL one carries both signatures',
  })
  download(
    @Param('contractId', ID) contractId: string,
    @Param('side', SIDE) side: ContractDocumentSide,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documents.download(contractId, side, user);
  }
}
