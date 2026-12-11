import { StudioFinanceController } from './studio-finance.controller';

const USER = { id: 'u-studio', roles: ['STUDIO'] } as never;
const ID = 'st1';

function setup() {
  const statements = {
    summary: jest.fn(),
    list: jest.fn(),
    detail: jest.fn(),
    pdf: jest.fn(),
    acknowledge: jest.fn(),
    dispute: jest.fn(),
    payments: jest.fn(),
  };
  const accounts = { studioOf: jest.fn().mockResolvedValue('s1') };
  const controller = new StudioFinanceController(statements as never, accounts as never);
  return { statements, accounts, controller };
}

describe('StudioFinanceController', () => {
  it('reads only the studio of the logged-in account', async () => {
    const { controller, statements, accounts } = setup();
    await controller.summary(USER);
    await controller.list(USER);
    await controller.detail(ID, USER);
    await controller.pdf(ID, USER);
    await controller.payments(USER);
    expect(accounts.studioOf).toHaveBeenCalledWith(USER);
    expect(statements.summary).toHaveBeenCalledWith('s1');
    expect(statements.list).toHaveBeenCalledWith('s1');
    expect(statements.detail).toHaveBeenCalledWith('s1', ID);
    expect(statements.pdf).toHaveBeenCalledWith('s1', ID);
    expect(statements.payments).toHaveBeenCalledWith('s1');
  });

  it('answers a statement as the account of that studio', async () => {
    const { controller, statements } = setup();
    await controller.acknowledge(ID, USER);
    await controller.dispute(ID, { reason: 'Số lượt mở khóa tập 3 thấp hơn' }, USER);
    const account = { studioId: 's1', userId: 'u-studio' };
    expect(statements.acknowledge).toHaveBeenCalledWith(account, ID);
    expect(statements.dispute).toHaveBeenCalledWith(account, ID, 'Số lượt mở khóa tập 3 thấp hơn');
  });
});
