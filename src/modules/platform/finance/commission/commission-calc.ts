/** One episode's unlocks since it was published, under the signed contract that delivered it. */
export interface EpisodeSales {
  studioId: string;
  studioName: string;
  contractId: string;
  commissionPercent: number;
  movieId: string;
  movieTitle: string;
  episodeId: string;
  episodeNumber: number;
  /** Its season, and its place in that season (13/12/2026). */
  seasonNumber: number;
  seasonEpisodeNumber: number;
  /** A multi-season film: its episodes read "Mùa S · Tập N". */
  multiSeason: boolean;
  episodeTitle: string;
  unlockCount: number;
  grossVnd: bigint;
  refundVnd: bigint;
}

export interface EpisodeCommission extends EpisodeSales {
  netVnd: bigint;
  commissionVnd: bigint;
}

/** What one studio earned on one film; whether it was paid is tracked outside the system (owner, 12/12/2026). */
export interface FilmCommission {
  movieId: string;
  movieTitle: string;
  studioId: string;
  studioName: string;
  /** The commissions of the contracts that delivered its episodes, usually one. */
  commissionPercents: number[];
  unlockCount: number;
  grossVnd: bigint;
  refundVnd: bigint;
  netVnd: bigint;
  commissionVnd: bigint;
  episodes: EpisodeCommission[];
}

/**
 * The studio's part of a net amount, rounded toward zero so the platform keeps the rounding remainder: studio part and
 * platform part always add up to the net.
 */
export function commissionOf(netVnd: bigint, percent: number): bigint {
  return (netVnd * BigInt(percent)) / 100n;
}

export function episodeCommission(sales: EpisodeSales): EpisodeCommission {
  const netVnd = sales.grossVnd - sales.refundVnd;
  return { ...sales, netVnd, commissionVnd: commissionOf(netVnd, sales.commissionPercent) };
}

const keyOf = (movieId: string, studioId: string) => `${movieId}:${studioId}`;

/**
 * One commission per film and studio, in the order of the episodes (film title, then studio): the commission of each
 * episode adds up; refunds take it back.
 */
export function filmCommissions(sales: EpisodeSales[]): FilmCommission[] {
  const ledgers = new Map<string, FilmCommission>();
  const ledger = (movieId: string, movieTitle: string, studioId: string, studioName: string) => {
    const key = keyOf(movieId, studioId);
    let found = ledgers.get(key);
    if (!found) {
      found = {
        movieId,
        movieTitle,
        studioId,
        studioName,
        commissionPercents: [],
        unlockCount: 0,
        grossVnd: 0n,
        refundVnd: 0n,
        netVnd: 0n,
        commissionVnd: 0n,
        episodes: [],
      };
      ledgers.set(key, found);
    }
    return found;
  };
  for (const row of sales) {
    const film = ledger(row.movieId, row.movieTitle, row.studioId, row.studioName);
    const episode = episodeCommission(row);
    film.episodes.push(episode);
    if (!film.commissionPercents.includes(row.commissionPercent)) film.commissionPercents.push(row.commissionPercent);
    film.unlockCount += row.unlockCount;
    film.grossVnd += row.grossVnd;
    film.refundVnd += row.refundVnd;
    film.netVnd += episode.netVnd;
    film.commissionVnd += episode.commissionVnd;
  }
  return [...ledgers.values()].map((film) => {
    film.commissionPercents.sort((a, b) => a - b);
    return film;
  });
}

/** The sums of several films' commissions, for an overview. */
export function commissionTotals(films: FilmCommission[]) {
  const sum = (pick: (f: FilmCommission) => bigint) => films.reduce((total, f) => total + pick(f), 0n);
  return {
    netVnd: sum((f) => f.netVnd),
    commissionVnd: sum((f) => f.commissionVnd),
  };
}
