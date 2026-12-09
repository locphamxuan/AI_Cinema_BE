import { ConflictException } from '@nestjs/common';
import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import type { AuditLogService } from 'src/modules/platform/audit-log/audit-log.service';
import { CONTENT_EVENT } from 'src/modules/platform/audit-log/content-events';
import { LABEL_FOR_RELEASE, labelProblem, labelSnapshot } from 'src/modules/production/content-review/ai-label-rules';

interface Release {
  publication: { id: string; mediaAssetId: string };
  episode: { id: string; movieId: string };
  actorId: string | null;
}

/**
 * The AI label goes out with the release (Điều 44 Luật 134/2025/QH15): checked once more at the moment the episode
 * becomes public, a scheduled release included, then written to the audit trail the regulatory report reads.
 */
export async function recordLabelPublished(tx: PrismaTx, auditLog: AuditLogService, release: Release): Promise<void> {
  const { publication, episode, actorId } = release;
  const label = await tx.aiContentLabel.findUnique({
    where: { mediaAssetId: publication.mediaAssetId },
    select: LABEL_FOR_RELEASE,
  });
  const problem = labelProblem(label);
  if (problem || !label) {
    throw new ConflictException({
      message: `The episode cannot become public without ${problem}`,
      details: { reason: 'AI_LABEL_INVALID' },
    });
  }
  await auditLog.record(
    {
      action: CONTENT_EVENT.AI_LABEL_PUBLISHED,
      entityType: 'AiContentLabel',
      entityId: label.id,
      projectId: episode.movieId,
      actorId,
      payload: {
        episodeId: episode.id,
        mediaAssetId: publication.mediaAssetId,
        publicationId: publication.id,
        ...labelSnapshot(label),
      },
    },
    tx,
  );
}

/** The label stops being shown with its episode: taken down for good or to be fixed. */
export async function recordLabelWithdrawn(
  tx: PrismaTx,
  auditLog: AuditLogService,
  release: Release & { mode: string | null },
): Promise<void> {
  const { publication, episode, actorId, mode } = release;
  const label = await tx.aiContentLabel.findUnique({
    where: { mediaAssetId: publication.mediaAssetId },
    select: LABEL_FOR_RELEASE,
  });
  if (!label) return;
  await auditLog.record(
    {
      action: CONTENT_EVENT.AI_LABEL_WITHDRAWN,
      entityType: 'AiContentLabel',
      entityId: label.id,
      projectId: episode.movieId,
      actorId,
      payload: {
        episodeId: episode.id,
        mediaAssetId: publication.mediaAssetId,
        publicationId: publication.id,
        mode,
        ...labelSnapshot(label),
      },
    },
    tx,
  );
}
