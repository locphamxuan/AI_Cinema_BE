import { IntentRouterService } from './intent-router';

describe('IntentRouterService', () => {
  const router = new IntentRouterService();

  it.each(['Số dư Xu của tôi còn bao nhiêu?', 'vi xu bi tru sai', 'Xu thưởng của mình đâu rồi', 'Coin của tôi đâu'])(
    'reads the account for a wallet question: %s',
    (question) => expect(router.route(question)).toBe('tool'),
  );

  it('does not read "xuất" as a wallet question', () => {
    expect(router.route('Phim này xuất bản năm nào?')).toBe('answer');
  });
});
