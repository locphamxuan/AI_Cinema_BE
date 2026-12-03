import type { PrismaTx } from 'src/infrastructure/prisma/prisma.service';
import { NOTIFICATION_TYPE } from 'src/modules/platform/notification/notification-types';
import type { NotificationService } from 'src/modules/platform/notification/notification.service';
import type { Detailed } from './contract-rounds';
import { tellContractUpdate } from './contract-notice';

describe('tellContractUpdate', () => {
  const tx = {} as PrismaTx;
  const notifications = { notify: jest.fn(), studioAccountIds: jest.fn().mockResolvedValue(['st1']) };
  const contract = {
    id: 'c1',
    studioId: 's1',
    project: { id: 'p1', managerId: 'cm1', movie: { title: 'Phim' } },
  } as unknown as Detailed;

  beforeEach(() => notifications.notify.mockClear());

  it('tells the studio in its own words, never naming a staff role', async () => {
    await tellContractUpdate(
      notifications as unknown as NotificationService,
      tx,
      contract,
      'Hãng phim báo giá, chờ bạn ký.',
      'Bạn đã báo giá, chờ AI Cinema ký xác nhận.',
    );
    expect(notifications.notify).toHaveBeenCalledWith(
      ['cm1'],
      expect.objectContaining({ type: NOTIFICATION_TYPE.CONTRACT_UPDATED, body: 'Hãng phim báo giá, chờ bạn ký.' }),
      tx,
    );
    expect(notifications.notify).toHaveBeenCalledWith(
      ['st1'],
      expect.objectContaining({ body: 'Bạn đã báo giá, chờ AI Cinema ký xác nhận.', link: '/contracts' }),
      tx,
    );
  });

  it('sends the same wording to both sides when no studio wording is given', async () => {
    await tellContractUpdate(notifications as unknown as NotificationService, tx, contract, 'Hợp đồng có cập nhật.');
    const bodies = notifications.notify.mock.calls.map(([, content]) => (content as { body: string }).body);
    expect(bodies).toEqual(['Hợp đồng có cập nhật.', 'Hợp đồng có cập nhật.']);
  });
});
