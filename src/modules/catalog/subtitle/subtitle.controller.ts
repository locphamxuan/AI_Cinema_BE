import { Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { ObjectStorage } from 'src/infrastructure/storage/object-storage';
import { VISIBLE_EPISODE } from '../episode-visibility';

/** WebVTT of a released episode, read from storage by the API so any player can load it. */
@ApiTags('catalog')
@ApiBearerAuth()
@Controller('subtitles')
export class SubtitleController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
  ) {}

  @Get(':subtitleId')
  @Header('Content-Type', 'text/vtt; charset=utf-8')
  @Header('Cache-Control', 'private, max-age=3600')
  @ApiOperation({ summary: 'A subtitle track (WebVTT) of a released episode' })
  async vtt(@Param('subtitleId', new ParseUUIDPipe({ version: '4' })) subtitleId: string): Promise<string> {
    const subtitle = await this.prisma.mediaSubtitle.findFirst({
      where: { id: subtitleId, mediaAsset: { approvedInEpisode: { ...VISIBLE_EPISODE, revisionStartedAt: null } } },
      select: { fileUrl: true },
    });
    if (!subtitle) throw new NotFoundException('Subtitle not found');
    return readSubtitleFile(subtitle.fileUrl, fetch, this.storage);
  }
}

/** How long the storage may take to hand over a WebVTT file before the player is told it is unavailable. */
const SUBTITLE_FETCH_TIMEOUT_MS = 10_000;

/**
 * The bucket key of one of our own public files, whatever host its stored URL names (r2.dev, the playback
 * Worker, the API's /media mount): the part after `/public/`. Null for a file hosted elsewhere.
 */
export function publicKeyOf(fileUrl: string): string | null {
  let pathname: string;
  try {
    pathname = new URL(fileUrl).pathname;
  } catch {
    return null;
  }
  const at = pathname.indexOf('/public/');
  if (at < 0) return null;
  const key = decodeURIComponent(pathname.slice(at + '/public/'.length));
  return key && !key.split('/').some((part) => part === '..' || part === '') ? key : null;
}

/**
 * Reads the stored WebVTT. Our own files come straight from the bucket, since the Worker in front of it asks a token
 * for anything in an episode's folder; a studio's external file is fetched. A storage that is down, slow or missing
 * the file answers 404, never a 500 or a hang.
 */
export async function readSubtitleFile(
  fileUrl: string,
  fetcher: typeof fetch = fetch,
  storage?: Pick<ObjectStorage, 'read'>,
): Promise<string> {
  const unavailable = () =>
    new NotFoundException({
      message: 'Subtitle file is not available',
      details: { reason: 'SUBTITLE_FILE_UNAVAILABLE' },
    });
  try {
    const key = storage ? publicKeyOf(fileUrl) : null;
    if (key && storage) return (await storage.read(key, 'public')).toString('utf8');
    const response = await fetcher(fileUrl, { signal: AbortSignal.timeout(SUBTITLE_FETCH_TIMEOUT_MS) });
    if (!response.ok) throw unavailable();
    return await response.text();
  } catch (error) {
    if (error instanceof NotFoundException) throw error;
    throw unavailable();
  }
}
