import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Paginate, type PaginateQuery } from '@nestarc/pagination';
import { PERMISSION } from 'src/common/auth/permissions';
import { CurrentUser } from 'src/common/decorators/current-user.decorator';
import { RequirePermission } from 'src/common/decorators/require-permission.decorator';
import { AiAnswerLogService } from './ai-answer-log.service';
import { AiPlaygroundService } from './ai-playground.service';
import { PreviewChatRequestDto } from './dto/ai-console.request.dto';

/** Admin AI console (2026-11-14): try the chatbot before members do, and review the answers it gave. */
@ApiTags('support-knowledge')
@ApiBearerAuth()
@RequirePermission(PERMISSION.SUPPORT_KNOWLEDGE_MANAGE)
@Controller('admin/support/ai')
export class AiConsoleController {
  constructor(
    private readonly playground: AiPlaygroundService,
    private readonly answers: AiAnswerLogService,
  ) {}

  @Post('preview-chat')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ask the AI a test question; returns its answer and the articles it used. Nothing is saved',
  })
  previewChat(@CurrentUser('id') adminId: string, @Body() dto: PreviewChatRequestDto) {
    return this.playground.previewChat(adminId, dto);
  }

  @Get('answers')
  @ApiOperation({ summary: 'Chat history: answers the AI gave members, with the question and sources' })
  list(@Paginate() query: PaginateQuery) {
    return this.answers.list(query);
  }

  @Get('answers/summary')
  @ApiOperation({ summary: 'Counts of AI answers and handed-off ones, and the average member rating' })
  summary() {
    return this.answers.summary();
  }
}
