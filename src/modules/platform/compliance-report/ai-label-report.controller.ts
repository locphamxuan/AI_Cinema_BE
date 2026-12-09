import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { PERMISSION } from 'src/common/auth/permissions';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { reportRangeOf } from 'src/modules/episode-access/billing-reports/report-range';
import { aiLabelReportCsv } from './ai-label-report.csv';
import { AiLabelReportService } from './ai-label-report.service';
import { AiLabelReportQueryDto } from './dto/ai-label-report.query.dto';

/** The regulatory AI label report (Điều 44 Luật 134/2025/QH15) — the Admin's only (owner, 09/12/2026). */
@ApiTags('admin-compliance')
@ApiBearerAuth()
@Controller('admin/compliance')
export class AiLabelReportController {
  constructor(private readonly reports: AiLabelReportService) {}

  @Get('ai-labels')
  @RequirePermission(PERMISSION.COMPLIANCE_REPORT_READ)
  @ApiOperation({ summary: 'AI label audit trail of a period, with the live check of every published episode' })
  report(@Query() query: AiLabelReportQueryDto) {
    return this.reports.report(reportRangeOf(query.from, query.to), query.movieId);
  }

  @Get('ai-labels.csv')
  @RequirePermission(PERMISSION.COMPLIANCE_REPORT_READ)
  @ApiOperation({ summary: 'The same audit trail as CSV, to hand to the regulator' })
  @ApiProduces('text/csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="bao-cao-nhan-ai.csv"')
  @Header('Cache-Control', 'no-store')
  async csv(@Query() query: AiLabelReportQueryDto): Promise<string> {
    return aiLabelReportCsv(await this.reports.events(reportRangeOf(query.from, query.to), query.movieId));
  }
}
