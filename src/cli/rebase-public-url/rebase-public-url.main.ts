import { Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppConfigModule } from 'src/config/config.module';
import { PrismaModule } from 'src/infrastructure/prisma/prisma.module';
import { RebasePublicUrlService } from './rebase-public-url.service';

@Module({
  imports: [AppConfigModule, PrismaModule],
  providers: [RebasePublicUrlService],
})
class RebasePublicUrlModule {}

const argOf = (args: string[], name: string) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

/**
 * `npm run media:rebase-public-url -- --from=https://pub-xxxx.r2.dev --to=https://<worker>.workers.dev` counts the
 * stored URLs to move; add `--apply` to rewrite them. Back the database up first.
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const app = await NestFactory.createApplicationContext(RebasePublicUrlModule, { logger: ['log', 'error', 'warn'] });
  try {
    const report = await app.get(RebasePublicUrlService).run({
      from: argOf(args, 'from'),
      to: argOf(args, 'to'),
      apply: args.includes('--apply'),
    });
    for (const column of report.columns) {
      Logger.log(`${column.column}: ${column.rows} URL(s)`, 'rebase-public-url');
      for (const key of column.unserved) Logger.warn(`  not served by the Worker: ${key}`, 'rebase-public-url');
    }
    Logger.log(
      report.applied ? `Moved to ${report.to}` : `Dry run from ${report.from}; add --apply to rewrite`,
      'rebase-public-url',
    );
  } catch (error) {
    Logger.error(error instanceof Error ? error.message : String(error), 'rebase-public-url');
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}

void main();
