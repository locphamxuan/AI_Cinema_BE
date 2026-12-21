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

  it.each([
    'Tôi muốn gặp nhân viên hỗ trợ',
    'cho toi gap nguoi that',
    'Chuyển cho nhân viên giúp mình',
    'Mình cần nhân viên hỗ trợ',
    'Tôi muốn khiếu nại',
  ])('hands a request for a person to Staff: %s', (message) => expect(router.route(message)).toBe('escalate'));

  it.each([
    'Trợ lý AI có phải nhân viên không?',
    'Không cần nhân viên đâu, mình chỉ hỏi cách đổi mật khẩu',
    'Tài khoản nhân viên đăng nhập ở đâu?',
  ])('lets the AI answer a message that only names Staff: %s (21/12/2026)', (message) =>
    expect(router.route(message)).not.toBe('escalate'),
  );
});
