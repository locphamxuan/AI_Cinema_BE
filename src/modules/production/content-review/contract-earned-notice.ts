import { ContractStatus, type Episode, type Movie, type MovieProject } from '@prisma/client';
import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';

type ApprovedEpisode = Pick<Episode, 'movieId'> & {
  movie: Pick<Movie, 'title'>;
  project: Pick<MovieProject, 'studioId'>;
};

/** 120000000n → "120.000.000". */
const vnd = (value: bigint) => value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/**
 * 13/12/2026: the approval of a film's last episode makes its studio earn the signed contract value (contract article
 * 3.3, `ContractValueService`). The studio hears it on Studio Web and the Admins, who pay it outside the system, on the
 * finance screen; once per contract, even if an episode is approved again after changes.
 */
export async function tellContractEarned(
  tx: PrismaTx,
  notifications: NotificationService,
  episode: ApprovedEpisode,
): Promise<boolean> {
  const studioId = episode.project.studioId;
  if (!studioId) return false;
  const waiting = await tx.episode.count({ where: { movieId: episode.movieId, approvedMediaAssetId: null } });
  if (waiting) return false;
  const contract = await tx.contract.findFirst({
    where: { projectId: episode.movieId, studioId, status: ContractStatus.SIGNED },
    orderBy: { round: 'desc' },
    select: { id: true, costVnd: true },
  });
  if (!contract) return false;
  const told = await tx.notification.count({
    where: { type: NOTIFICATION_TYPE.CONTRACT_VALUE_EARNED, payload: { path: ['contractId'], equals: contract.id } },
  });
  if (told) return false;

  const value = vnd(contract.costVnd ?? 0n);
  const payload = { projectId: episode.movieId, contractId: contract.id };
  await notifications.notify(
    await notifications.studioAccountIds(studioId, tx),
    {
      type: NOTIFICATION_TYPE.CONTRACT_VALUE_EARNED,
      title: `Hợp đồng phim "${episode.movie.title}" đã đủ điều kiện được hưởng`,
      body: `AI Cinema đã duyệt tất cả các tập. Giá trị hợp đồng ${value} VND được hưởng theo điều 3.3 của hợp đồng.`,
      link: '/finance',
      payload,
    },
    tx,
  );
  await notifications.notify(
    await notifications.adminIds(tx),
    {
      type: NOTIFICATION_TYPE.CONTRACT_VALUE_EARNED,
      title: `Hợp đồng phim "${episode.movie.title}" đã đến hạn thanh toán cho Hãng phim`,
      body: `Tất cả các tập đã được duyệt. Giá trị hợp đồng cần thanh toán: ${value} VND.`,
      link: '/admin/finance?tab=commissions',
      payload,
    },
    tx,
  );
  return true;
}
