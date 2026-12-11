import 'dotenv/config';
import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { AppConfigModule } from 'src/config/config.module';
import { AiModule } from 'src/infrastructure/ai/ai.module';
import { CHAT_CLIENT } from 'src/infrastructure/ai/llm-client';
import { PrismaModule } from 'src/infrastructure/prisma/prisma.module';
import { AiRerankerService } from 'src/modules/recommendation/ai/ai-reranker.service';
import { RecommendationAiLogService } from 'src/modules/recommendation/ai/recommendation-ai.log.service';
import { EvaluationService, type EvaluationMode, type EvaluationReport } from './evaluation.service';

@Module({
  imports: [AppConfigModule, PrismaModule, AiModule],
  providers: [EvaluationService, AiRerankerService, RecommendationAiLogService],
})
class EvaluateRecommendationsModule {}

const argOf = (args: string[], name: string) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

const intArg = (args: string[], name: string, fallback: number): number => {
  const parsed = Number.parseInt(argOf(args, name) ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const MODES: EvaluationMode[] = ['classic', 'embeddings', 'full'];

function parseModes(raw: string | undefined): EvaluationMode[] {
  const wanted = (raw ?? 'classic,embeddings').split(',').map((m) => m.trim());
  const modes = MODES.filter((mode) => wanted.includes(mode));
  return modes.length ? modes : ['classic', 'embeddings'];
}

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
const num = (value: number) => value.toFixed(4);

/** Markdown report (plan §11.1): aggregate metrics only, never user-level rows. */
export function formatEvaluationReport(report: EvaluationReport): string {
  const lines = [
    '# AI Recommendation — Offline Evaluation',
    '',
    `- Generated: ${report.generatedAt}`,
    `- Eligible members (>= signals): ${report.eligibleUsers}`,
    `- Members evaluated: ${report.usersEvaluated}`,
    `- Candidate movies (LISTED): ${report.candidates}`,
    '',
    '| Mode | Users | HitRate@10 | Recall@20 | NDCG@10 | MRR | Coverage | Genre diversity | Fallback | Avg latency | p95 latency |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const mode of MODES) {
    const metrics = report.modes[mode];
    if (!metrics) continue;
    lines.push(
      `| ${mode} | ${metrics.users} | ${num(metrics.hitRateAt10)} | ${num(metrics.recallAt20)} | ${num(metrics.ndcgAt10)} | ${num(metrics.mrr)} | ${pct(metrics.coverage)} | ${metrics.genreDiversity.toFixed(3)} | ${pct(metrics.fallbackRate)} | ${metrics.avgLatencyMs.toFixed(1)}ms | ${metrics.p95LatencyMs == null ? 'n/a' : `${metrics.p95LatencyMs.toFixed(1)}ms`} |`,
    );
  }
  lines.push('', '## Notes', '');
  for (const note of report.notes) lines.push(`- ${note}`);

  const { classic, embeddings } = report.modes;
  if (report.usersEvaluated === 0 || report.candidates === 0) {
    lines.push('', '## Rollout gate (plan §11.1)', '');
    lines.push(
      '- CHƯA ĐỦ DỮ LIỆU: không có candidate/member đủ điều kiện để kết luận; giữ `RECOMMENDATION_AI_MODE=off`.',
    );
  } else if (classic && embeddings) {
    const failures: string[] = [];
    if (embeddings.ndcgAt10 < classic.ndcgAt10)
      failures.push(`NDCG@10 ${num(embeddings.ndcgAt10)} < baseline ${num(classic.ndcgAt10)}`);
    if (embeddings.coverage < classic.coverage * 0.95)
      failures.push(`Coverage ${pct(embeddings.coverage)} vs baseline ${pct(classic.coverage)} (drop > 5%)`);
    if (embeddings.fallbackRate >= 0.02) failures.push(`Fallback rate ${pct(embeddings.fallbackRate)} >= 2%`);
    lines.push('', '## Rollout gate (plan §11.1)', '');
    lines.push(
      failures.length
        ? `- CHƯA ĐẠT điều kiện bật mặc định cho embeddings: ${failures.join('; ')}.`
        : '- ĐẠT điều kiện bật mặc định cho embeddings (NDCG@10 >= baseline, Coverage giảm <= 5%, Fallback < 2%).',
    );
  }
  return lines.join('\n');
}

/**
 * `npm run eval:recommendations -- --mode=classic,embeddings --limit=500` runs the offline
 * temporal-holdout comparison and writes `docs/evaluation/recommendation-ai-<date>.md`.
 * Add `full` to the mode list (sampled by --full-limit) to include the live LLM re-ranker.
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const app = await NestFactory.createApplicationContext(EvaluateRecommendationsModule, {
    logger: ['log', 'error', 'warn'],
  });
  try {
    let modes = parseModes(argOf(args, 'mode'));
    const skippedFull = modes.includes('full') && app.get(CHAT_CLIENT, { strict: false }) == null;
    if (skippedFull) {
      Logger.warn('CHAT_CLIENT is not configured; skipping full mode', 'evaluate-recommendations');
      modes = modes.filter((mode) => mode !== 'full');
    }

    const report = await app.get(EvaluationService).evaluate({
      modes,
      limit: intArg(args, 'limit', 500),
      minSignals: intArg(args, 'min-signals', 5),
      fullLimit: intArg(args, 'full-limit', 50),
    });
    if (skippedFull) report.notes.push('Full mode skipped: CHAT_CLIENT is not configured in this environment.');

    const out = argOf(args, 'out') ?? `docs/evaluation/recommendation-ai-${report.generatedAt.slice(0, 10)}.md`;
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, `${formatEvaluationReport(report)}\n`, 'utf8');
    for (const mode of modes) {
      const metrics = report.modes[mode]!;
      Logger.log(
        `${mode}: NDCG@10=${num(metrics.ndcgAt10)} HitRate@10=${num(metrics.hitRateAt10)} Coverage=${pct(metrics.coverage)} Fallback=${pct(metrics.fallbackRate)}`,
        'evaluate-recommendations',
      );
    }
    Logger.log(`Report written to ${out}`, 'evaluate-recommendations');
  } catch (error) {
    Logger.error(error instanceof Error ? (error.stack ?? error.message) : String(error), 'evaluate-recommendations');
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}

void main();
