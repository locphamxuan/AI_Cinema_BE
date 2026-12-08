import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';

/** Every column that stores an absolute URL of a public object; identifiers come only from this list. */
export const PUBLIC_URL_COLUMNS = [
  { table: 'media_assets', column: 'stream_url' },
  { table: 'media_subtitles', column: 'file_url' },
  { table: 'movies', column: 'poster_url' },
  { table: 'episodes', column: 'thumbnail_url' },
] as const;

/** What the playback Worker serves (workers/playback-cdn PUBLIC_PREFIXES); a moved URL elsewhere would answer 404. */
export const WORKER_SERVED_PREFIXES = ['public/', 'ai-film/posters/'];

export interface ColumnReport {
  column: string;
  rows: number;
  /** Paths the Worker will not serve after the move, a few of them. */
  unserved: string[];
}

export interface RebaseReport {
  from: string;
  to: string;
  applied: boolean;
  columns: ColumnReport[];
}

/** `https://host[/path]` without a trailing slash; anything else is refused before the database is touched. */
export function baseOf(value: string | undefined, name: string): string {
  let url: URL;
  try {
    url = new URL(value ?? '');
  } catch {
    throw new Error(`${name} must be an absolute https URL (got "${value ?? ''}")`);
  }
  if (url.protocol !== 'https:' || url.search || url.hash) {
    throw new Error(`${name} must be an https URL without query or hash (got "${value}")`);
  }
  return url.toString().replace(/\/+$/, '');
}

/** `LIKE` pattern matching every URL under `base/`, with the base's own `%`, `_` and `\` taken literally. */
export function likeUnder(base: string): string {
  return `${base.replace(/[\\%_]/g, (char) => `\\${char}`)}/%`;
}

/**
 * Moves the stored URLs of public objects from one host to another, e.g. from the bucket's r2.dev address to the
 * playback Worker before r2.dev is switched off. Without `apply` it only counts; with it every column changes in one
 * transaction. The object keys stay the same, so only the part before the key is rewritten.
 */
@Injectable()
export class RebasePublicUrlService {
  constructor(private readonly prisma: PrismaService) {}

  async run(options: { from: string | undefined; to: string | undefined; apply: boolean }): Promise<RebaseReport> {
    const from = baseOf(options.from, '--from');
    const to = baseOf(options.to, '--to');
    if (from === to) throw new Error('--from and --to are the same URL');
    const pattern = likeUnder(from);

    const columns: ColumnReport[] = [];
    for (const { table, column } of PUBLIC_URL_COLUMNS) {
      const rows = await this.prisma.$queryRawUnsafe<{ url: string }[]>(
        `SELECT ${column} AS url FROM ${table} WHERE ${column} LIKE $1`,
        pattern,
      );
      const unserved = rows
        .map((row) => row.url.slice(from.length + 1))
        .filter((key) => !WORKER_SERVED_PREFIXES.some((prefix) => key.startsWith(prefix)))
        .slice(0, 5);
      columns.push({ column: `${table}.${column}`, rows: rows.length, unserved });
    }

    if (options.apply) {
      await this.prisma.$transaction(async (tx) => {
        for (const { table, column } of PUBLIC_URL_COLUMNS) {
          await tx.$executeRawUnsafe(
            `UPDATE ${table} SET ${column} = $1 || substr(${column}, $2) WHERE ${column} LIKE $3`,
            to,
            from.length + 1,
            pattern,
          );
        }
      });
    }
    return { from, to, applied: options.apply, columns };
  }
}
