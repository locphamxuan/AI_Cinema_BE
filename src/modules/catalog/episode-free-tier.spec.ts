import { freeTierOf } from './episode-free-tier';

describe('freeTierOf', () => {
  const ep = (isFreeForMember: boolean, coinPrice: number | null = 10) => ({
    isFreeForMember,
    coinPrice,
  });

  it('grants the explicit free flag to a signed-in Member', () => {
    expect(freeTierOf(ep(true))).toEqual({ forMember: true });
  });

  it('treats a zero-priced episode as free for a Member, but keeps priced episodes locked', () => {
    expect(freeTierOf(ep(false, 0))).toEqual({ forMember: true });
    expect(freeTierOf(ep(false))).toEqual({ forMember: false });
    expect(freeTierOf(ep(false, null))).toEqual({ forMember: false });
  });
});
