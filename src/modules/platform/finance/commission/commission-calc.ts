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
  episodeTitle: string;
  unlockCount: number;
  grossVnd: bigint;
  refundVnd: bigint;
}

export interface EpisodeCommission extends EpisodeSales {
  netVnd: bigint;
  commissionVnd: bigint;
}

/** A commission payment the Admin recorded, as the ledgers add them up. */
export interface CommissionPayment {
  id: string;
  movieId: string;
  studioId: string;
  amountVnd: bigint;
  paidOn: Date;
  reference: string;
  method: string;
  note: string | null;
  movie: { title: string };
  studio: { name: string };
}

/** What one studio earned on one film, what it was paid, and what is still owed. */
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
  paidVnd: bigint;
  /** Commission less payments; negative when refunds came after a payment, and the next commissions make up for it. */
  balanceVnd: bigint;
  outstandingVnd: bigint;
  episodes: EpisodeCommission[];
  payments: Omit<CommissionPayment, 'movie' | 'studio'>[];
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
 * One payable per film and studio, in the order of the episodes (film title, then studio): the commission of each
 * episode adds up, and the payments recorded for the film and studio are taken off. A payment without any unlock left
 * (every one refunded) still shows, with the balance it leaves.
 */
export function filmCommissions(sales: EpisodeSales[], payments: CommissionPayment[]): FilmCommission[] {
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
        paidVnd: 0n,
        balanceVnd: 0n,
        outstandingVnd: 0n,
        episodes: [],
        payments: [],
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
  for (const { movie, studio, ...payment } of payments) {
    const film = ledger(payment.movieId, movie.title, payment.studioId, studio.name);
    film.payments.push(payment);
    film.paidVnd += payment.amountVnd;
  }
  return [...ledgers.values()].map((film) => {
    const balanceVnd = film.commissionVnd - film.paidVnd;
    film.commissionPercents.sort((a, b) => a - b);
    return { ...film, balanceVnd, outstandingVnd: balanceVnd > 0n ? balanceVnd : 0n };
  });
}

/** The sums of several payables, for an overview. */
export function commissionTotals(films: FilmCommission[]) {
  const sum = (pick: (f: FilmCommission) => bigint) => films.reduce((total, f) => total + pick(f), 0n);
  return {
    netVnd: sum((f) => f.netVnd),
    commissionVnd: sum((f) => f.commissionVnd),
    paidVnd: sum((f) => f.paidVnd),
    outstandingVnd: sum((f) => f.outstandingVnd),
  };
}
