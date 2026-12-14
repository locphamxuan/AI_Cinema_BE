import { StudioFinanceController } from './studio-finance.controller';

const USER = { id: 'u-studio', roles: ['STUDIO'] } as never;

describe('StudioFinanceController', () => {
  it('reads only the studio of the logged-in account', async () => {
    const commissions = { summary: jest.fn(), ledgers: jest.fn() };
    const contracts = { values: jest.fn() };
    const months = { of: jest.fn() };
    const accounts = { studioOf: jest.fn().mockResolvedValue('s1') };
    const controller = new StudioFinanceController(
      commissions as never,
      months as never,
      contracts as never,
      accounts as never,
    );

    await controller.summary(USER);
    await controller.commissionsOf(USER);
    await controller.contractValues(USER);
    await controller.monthsOf(USER);

    expect(accounts.studioOf).toHaveBeenCalledWith(USER);
    expect(commissions.summary).toHaveBeenCalledWith('s1');
    expect(commissions.ledgers).toHaveBeenCalledWith({ studioId: 's1' });
    expect(contracts.values).toHaveBeenCalledWith('s1');
    expect(months.of).toHaveBeenCalledWith('s1');
  });
});
