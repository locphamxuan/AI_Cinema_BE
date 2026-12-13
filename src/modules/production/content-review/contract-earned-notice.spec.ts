import { tellContractEarned } from './contract-earned-notice';

const EPISODE = { movieId: 'p1', movie: { title: 'Phim A' }, project: { studioId: 's1' } };

interface Case {
  waiting?: number;
  contract?: { id: string; costVnd: bigint } | null;
  told?: number;
}

function setup({ waiting = 0, contract = { id: 'c1', costVnd: 120_000_000n }, told = 0 }: Case = {}) {
  const tx = {
    episode: { count: jest.fn().mockResolvedValue(waiting) },
    contract: { findFirst: jest.fn().mockResolvedValue(contract) },
    notification: { count: jest.fn().mockResolvedValue(told) },
  };
  const notifications = {
    notify: jest.fn(),
    studioAccountIds: jest.fn().mockResolvedValue(['st1']),
    adminIds: jest.fn().mockResolvedValue(['admin']),
  };
  return { tx, notifications, run: () => tellContractEarned(tx as never, notifications as never, EPISODE) };
}

describe('tellContractEarned (13/12/2026, contract article 3.3)', () => {
  it('tells the studio and the Admins once the last episode is approved', async () => {
    const { tx, notifications, run } = setup();
    await expect(run()).resolves.toBe(true);
    expect(tx.contract.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { projectId: 'p1', studioId: 's1', status: 'SIGNED' } }),
    );
    expect(notifications.notify).toHaveBeenCalledWith(
      ['st1'],
      {
        type: 'CONTRACT_VALUE_EARNED',
        title: 'Hợp đồng phim "Phim A" đã đủ điều kiện được hưởng',
        body: 'AI Cinema đã duyệt tất cả các tập. Giá trị hợp đồng 120.000.000 VND được hưởng theo điều 3.3 của hợp đồng.',
        link: '/finance',
        payload: { projectId: 'p1', contractId: 'c1' },
      },
      tx,
    );
    expect(notifications.notify).toHaveBeenCalledWith(
      ['admin'],
      expect.objectContaining({
        type: 'CONTRACT_VALUE_EARNED',
        body: 'Tất cả các tập đã được duyệt. Giá trị hợp đồng cần thanh toán: 120.000.000 VND.',
        link: '/admin/finance?tab=commissions',
      }),
      tx,
    );
  });

  it('waits while an episode is not approved yet', async () => {
    const { tx, notifications, run } = setup({ waiting: 2 });
    await expect(run()).resolves.toBe(false);
    expect(tx.contract.findFirst).not.toHaveBeenCalled();
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('says nothing without a signed contract with the studio', async () => {
    const { notifications, run } = setup({ contract: null });
    await expect(run()).resolves.toBe(false);
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('tells a contract only once, even when an episode is approved again after changes', async () => {
    const { notifications, run } = setup({ told: 1 });
    await expect(run()).resolves.toBe(false);
    expect(notifications.notify).not.toHaveBeenCalled();
  });
});
