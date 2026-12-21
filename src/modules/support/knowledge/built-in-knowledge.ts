import type { RetrievedKnowledge } from '../shared/support-view';

interface BuiltInArticle {
  articleId: string;
  title: string;
  heading: string;
  content: string;
  /** Matched against the question without tone marks. */
  keywords: string[];
}

/**
 * Answers the assistant always has, whatever an Admin put in the Knowledge Base (21/12/2026): a member asking how to
 * reset a forgotten password was handed to Staff, because no article covered it and the scope gate needs one.
 * The steps follow the Mobile app and the auth module as they are coded.
 */
const BUILT_IN_ARTICLES: BuiltInArticle[] = [
  {
    articleId: 'builtin:password',
    title: 'Mật khẩu và đăng nhập',
    heading: 'Quên mật khẩu, đổi mật khẩu',
    keywords: ['mat khau', 'password', 'dang nhap khong duoc', 'khong dang nhap duoc', 'ma xac nhan'],
    content: [
      'Quên mật khẩu (chưa đăng nhập được): trên ứng dụng AI Cinema, mở màn Đăng nhập, bấm "Quên mật khẩu?", nhập email',
      'của tài khoản rồi bấm "Gửi mã". Mã xác nhận 6 số được gửi về email đó, dùng được trong 10 phút, nhập sai tối đa 5 lần,',
      'chỉ mã mới nhất còn hiệu lực và sau 60 giây mới gửi lại được. Nhập mã, mật khẩu mới, nhập lại mật khẩu mới rồi bấm',
      '"Đặt mật khẩu mới": bạn được đăng nhập luôn bằng mật khẩu mới và các thiết bị khác bị đăng xuất.',
      'Không thấy email: kiểm tra thư mục Spam/Quảng cáo và chắc chắn email nhập đúng email đã đăng ký.',
      'Đổi mật khẩu khi đang đăng nhập: vào tab Hồ sơ, bấm vào tên tài khoản (hoặc Cài đặt > Tài khoản), ở mục "Đổi mật khẩu"',
      'nhập mật khẩu hiện tại, mật khẩu mới, nhập lại mật khẩu mới rồi bấm "Đổi mật khẩu". Các thiết bị khác sẽ bị đăng xuất.',
      'Tài khoản tạo bằng Google không có mật khẩu: hãy đăng nhập bằng "Tiếp tục với Google".',
      'Không chia sẻ mật khẩu hay mã xác nhận với bất kỳ ai, kể cả Trợ lý AI và nhân viên hỗ trợ.',
    ].join('\n'),
  },
];

/** The built-in articles a question touches, shaped like retrieved chunks and ranked first. */
export function builtInKnowledge(query: string): RetrievedKnowledge[] {
  const text = normalize(query);
  return BUILT_IN_ARTICLES.filter((article) => article.keywords.some((keyword) => text.includes(keyword))).map(
    ({ articleId, title, heading, content }) => ({ articleId, title, heading, content, chunkIndex: 0, score: 1 }),
  );
}

/** The built-in articles first, then what the Knowledge Base found. */
export function withBuiltInKnowledge(query: string, retrieved: RetrievedKnowledge[]): RetrievedKnowledge[] {
  return [...builtInKnowledge(query), ...retrieved];
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}
