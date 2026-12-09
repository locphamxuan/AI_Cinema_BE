import { Module } from '@nestjs/common';
import { AiLabelReportController } from './ai-label-report.controller';
import { AiLabelReportService } from './ai-label-report.service';

/** Regulatory reporting of the AI label (Điều 44 Luật 134/2025/QH15, Điều 18 NĐ 142/2026/NĐ-CP), Admin only. */
@Module({
  controllers: [AiLabelReportController],
  providers: [AiLabelReportService],
})
export class ComplianceReportModule {}
