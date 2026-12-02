/** The columns the free rule reads; every flow that grants or sells an episode selects these. */
export interface FreeTierEpisode {
  isFreeForMember: boolean;
  coinPrice: number | null;
}

export interface FreeTier {
  /** A signed-in member may watch it without a plan and without Coins. */
  forMember: boolean;
}

/** Zero price and the explicit Member flag are the only episode-free rules. */
export function freeTierOf(episode: FreeTierEpisode): FreeTier {
  return { forMember: episode.coinPrice === 0 || episode.isFreeForMember };
}
