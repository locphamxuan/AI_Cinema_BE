import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';

/**
 * Deletes a movie and everything that belongs to it from the database (owner, 12/12/2026). The tables whose foreign key
 * restricts the delete go first, children before parents; the rest (seasons, episodes, accesses, watch progress,
 * comments, rooms, idea files, genres...) goes with the movie by cascade. The Coin ledger and the audit trail hold no
 * foreign key to it, so they stay.
 */
export async function purgeMovie(tx: PrismaTx, movieId: string): Promise<void> {
  const ofMovie = { episode: { movieId } };
  const ofItsMedia = { mediaAsset: ofMovie };
  await tx.streamingSession.deleteMany({ where: ofMovie });
  await tx.publication.deleteMany({ where: ofMovie });
  await tx.contentReview.deleteMany({ where: ofItsMedia });
  await tx.aiContentLabel.deleteMany({ where: ofItsMedia });
  await tx.complianceCheck.deleteMany({ where: ofItsMedia });
  await tx.contract.deleteMany({ where: { projectId: movieId } });
  // Takes its materials and milestone events along; those events point at the media deleted next.
  await tx.studioHandoff.deleteMany({ where: { projectId: movieId } });
  await tx.mediaAsset.deleteMany({ where: ofMovie });
  await tx.productionCostEntry.deleteMany({ where: { projectId: movieId } });
  await tx.movie.delete({ where: { id: movieId } });
}
