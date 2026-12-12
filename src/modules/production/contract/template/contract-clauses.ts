/**
 * Text of the MF-1 production contract. The same 15 articles make the unsigned contract the studio receives once
 * the Content Manager completes the episode scripts, priced at the budget ceiling, and every demo PDF built from it.
 */
export interface ContractParty {
  name: string;
  address: string;
  taxCode: string;
  phone: string;
  email: string;
  bankAccount: string;
  representative: string;
  title: string;
}

export interface ContractEpisode {
  /** Season of a multi-season film; null for a feature film or a series without seasons. */
  season: number | null;
  /** Number of the episode within its season. */
  number: number;
  title: string;
  minutes: number;
  /** dd/mm/yyyy, or '-' when the episode has no deadline yet. */
  dueDate: string;
}

export interface ContractDraft {
  contractNo: string;
  day: string;
  place: string;
  movieTitle: string;
  genre: string;
  ageRating: string;
  episodes: ContractEpisode[];
  /** Value of the contract: the budget ceiling until a side proposes another cost. */
  costVnd: number;
  costInWords?: string;
  /** Most the studio may ask for: the project's budget left for this contract (VND). */
  budgetVnd: number;
  /** Studio commission on episode unlocks (%), the default until a side proposed another (11/12/2026). */
  commissionPercent: number;
  partyA: ContractParty;
  partyB: ContractParty;
}

/** Printed where the platform holds no value yet, for the signer to fill in by hand. */
export const BLANK = '....................................';

/** "8 tập", or "3 mùa, 8 tập" for a multi-season film. */
export function episodeCount(episodes: ContractEpisode[]): string {
  const seasons = new Set(episodes.map((e) => e.season).filter((season) => season !== null)).size;
  return seasons ? `${seasons} mùa, ${episodes.length} tập` : `${episodes.length} tập`;
}

export const money = (amount: number) => `${new Intl.NumberFormat('vi-VN').format(amount)} đồng`;

export const LEGAL_BASES = [
  'Bộ luật Dân sự số 91/2015/QH13 ngày 24/11/2015;',
  'Luật Thương mại số 36/2005/QH11 ngày 14/6/2005;',
  'Luật Sở hữu trí tuệ số 50/2005/QH11, được sửa đổi, bổ sung bởi Luật số 07/2022/QH15;',
  'Luật Điện ảnh số 05/2022/QH15 ngày 15/6/2022;',
  'Luật số 134/2025/QH15 và Nghị định số 142/2026/NĐ-CP về gắn nhãn nội dung do trí tuệ nhân tạo tạo ra;',
  'Kịch bản Final đã được Bên A phê duyệt trên hệ thống AI Cinema và nhu cầu, khả năng của hai bên.',
];

function value(c: ContractDraft): string[] {
  const words = c.costInWords ? ` (Bằng chữ: ${c.costInWords})` : '';
  const atCeiling = c.costVnd === c.budgetVnd ? ', bằng giá trị Bên A đề nghị khi gửi Hợp đồng' : '';
  return [
    `3.1. Giá trị Hợp đồng là ${money(c.costVnd)}${words}${atCeiling}, là chi phí sản xuất trọn gói, đã bao gồm thuế giá trị ` +
      'gia tăng và mọi chi phí để Bên B hoàn thành công việc.',
    `3.2. Giá trị Bên A đề nghị khi gửi Hợp đồng là ${money(c.budgetVnd)}. Bên B được ký ở mức này hoặc đề xuất mức giá ` +
      'khác trên Hệ thống AI Cinema; giá trị Hợp đồng là mức giá cả hai bên cùng ký.',
    // Owner, 12/12/2026: one payment once the Content Manager accepted the whole film, no advance or instalments.
    `3.3. Bên A thanh toán một lần toàn bộ giá trị Hợp đồng (${money(c.costVnd)}) trong 15 ngày làm việc kể từ ngày Bên A ` +
      'nghiệm thu tập cuối cùng của Phim theo Điều 5. Bên A không tạm ứng và không thanh toán theo đợt.',
  ];
}

/** Article 3 since 11/12/2026: the studio's commission on episode unlocks, on top of the contract value. */
function commission(c: ContractDraft): string[] {
  return [
    `3.6. Ngoài giá trị Hợp đồng, Bên B được hưởng hoa hồng ${c.commissionPercent}% doanh thu mở khóa từng tập phim do Bên B giao, ` +
      'kể từ ngày tập phim được phát hành trên Hệ thống AI Cinema cho đến khi tập phim bị gỡ hẳn. Doanh thu gói Tháng ' +
      'thuộc về Bên A, không tính hoa hồng.',
    '     Doanh thu mở khóa là giá trị Xu chính thành viên đã chi để mở khóa tập, theo tỷ giá tại thời điểm chi, trừ phần đã ' +
      'hoàn trả; không trừ phí cổng thanh toán hay chi phí nào khác. Xu thưởng không phải là doanh thu.',
    '3.7. Hoa hồng được tính liên tục theo từng lượt mở khóa và hoàn trả, hiển thị theo từng phim và từng tập trên Cổng hãng ' +
      'phim. Trước ngày 10 hằng tháng, hai bên đối soát hoa hồng của tháng trước dựa trên số liệu này; Bên A chuyển khoản số ' +
      'đã đối soát trong 10 ngày làm việc kể từ ngày đối soát. Khoản hoàn trả phát sinh sau kỳ đã đối soát được trừ vào hoa ' +
      'hồng của kỳ tiếp theo.',
  ];
}

/** Articles of the contract: heading and its numbered paragraphs. */
export function articles(c: ContractDraft): [string, string[]][] {
  return [
    [
      'Điều 1. Định nghĩa',
      [
        `1.1. "Phim" là bộ phim "${c.movieTitle}" thể loại ${c.genre}, phân loại ${c.ageRating}, gồm ${episodeCount(c.episodes)} do Bên B ` +
          'sản xuất theo Hợp đồng này.',
        '1.2. "Kịch bản Final" là phiên bản kịch bản cuối cùng đã được Bên A phê duyệt trên hệ thống AI Cinema trước ngày ký Hợp đồng.',
        '1.3. "Hệ thống AI Cinema" là nền tảng của Bên A, gồm trang quản trị và trang Cổng hãng phim mà Bên B dùng để nhận tài liệu, ' +
          'thương lượng, ký hợp đồng và nộp phim.',
        '1.4. "Nghiệm thu" là việc Bên A duyệt nội dung, gắn nhãn AI, kiểm tra tuân thủ và xác nhận Phim Final của từng tập trên Hệ thống AI Cinema.',
      ],
    ],
    [
      'Điều 2. Phạm vi công việc',
      [
        '2.1. Bên B nhận sản xuất toàn bộ Phim đúng Kịch bản Final, đúng thời lượng và hạn giao từng tập nêu tại Phụ lục 01.',
        '2.2. Bên B tự chịu trách nhiệm về nhân lực, thiết bị, phần mềm và công cụ trí tuệ nhân tạo dùng để sản xuất Phim.',
        '2.3. Mỗi tập giao cho Bên A phải đạt tối thiểu độ phân giải 1080p, âm thanh rõ ràng, có phụ đề tiếng Việt và không chứa logo, ' +
          'quảng cáo hoặc nội dung của bên thứ ba.',
        '2.4. Mọi thay đổi về nội dung, số tập hoặc tiến độ chỉ được thực hiện khi có văn bản đồng ý của Bên A.',
      ],
    ],
    [
      'Điều 3. Giá trị Hợp đồng và phương thức thanh toán',
      [
        ...value(c),
        '3.4. Thanh toán bằng chuyển khoản vào tài khoản của Bên B nêu tại phần thông tin các bên. Bên B xuất hóa đơn giá trị gia tăng hợp lệ ' +
          'trước mỗi lần thanh toán.',
        '3.5. Giá trị Hợp đồng không thay đổi trong suốt thời gian thực hiện, trừ khi hai bên ký phụ lục điều chỉnh.',
        ...commission(c),
      ],
    ],
    [
      'Điều 4. Tiến độ và giao nhận',
      [
        '4.1. Bên B nộp từng tập trên Cổng hãng phim (tải tệp hoặc đường dẫn lưu trữ) trước hạn giao tại Phụ lục 01.',
        '4.2. Tập nộp sau hạn giao được Hệ thống AI Cinema ghi nhận là trễ hạn và thông báo cho Bên A.',
        '4.3. Bên B được gia hạn khi Bên A chậm cung cấp tài liệu hoặc khi có sự kiện bất khả kháng theo Điều 11.',
      ],
    ],
    [
      'Điều 5. Nghiệm thu',
      [
        '5.1. Trong 05 ngày làm việc kể từ khi nhận tập phim, Bên A duyệt nội dung và thông báo kết quả trên Hệ thống AI Cinema.',
        '5.2. Nếu tập phim chưa đạt yêu cầu, Bên A gửi yêu cầu chỉnh sửa nêu rõ nội dung cần sửa; Bên B sửa và nộp lại trong 05 ngày làm việc. ' +
          'Việc chỉnh sửa theo yêu cầu không làm phát sinh chi phí.',
        '5.3. Tập phim được coi là nghiệm thu khi Bên A xác nhận Phim Final của tập đó trên Hệ thống AI Cinema.',
      ],
    ],
    [
      'Điều 6. Khai báo trí tuệ nhân tạo và tuân thủ pháp luật',
      [
        '6.1. Mỗi tập phim phải kèm bản khai báo AI: công cụ sử dụng, phần hình ảnh, âm thanh, lời thoại do AI tạo ra.',
        '6.2. Bên B cam kết không dùng AI để mô phỏng giọng nói, hình ảnh của người thật khi chưa có sự đồng ý của người đó; không sử dụng ' +
          'tác phẩm có bản quyền của bên thứ ba khi chưa được phép.',
        '6.3. Bên A gắn nhãn nội dung do AI tạo ra trên mọi màn hình phát theo quy định pháp luật; Bên B không được che hoặc xóa nhãn này.',
      ],
    ],
    [
      'Điều 7. Quyền sở hữu trí tuệ',
      [
        '7.1. Kể từ khi tập phim được nghiệm thu, toàn bộ quyền tài sản đối với tập phim thuộc về Bên A, ' +
          'gồm quyền phát sóng, trình chiếu, phân phối trên mọi nền tảng, trong mọi lãnh thổ, không giới hạn thời gian.',
        '7.2. Bên B giữ quyền nhân thân theo quy định của Luật Sở hữu trí tuệ và được ghi tên là đơn vị sản xuất.',
        '7.3. Bên B bảo đảm Phim không xâm phạm quyền của bên thứ ba và chịu trách nhiệm đối với mọi khiếu nại phát sinh từ phần việc của mình.',
        '7.4. Kịch bản Final, ý tưởng và tài liệu dự án do Bên A cung cấp thuộc quyền sở hữu của Bên A. Hình ảnh quảng bá (áp phích, ' +
          'ảnh bìa, đoạn giới thiệu) và mọi tài sản tạo ra để sản xuất Phim, kể cả bằng công cụ trí tuệ nhân tạo (hình ảnh, nhân vật, ' +
          'giọng nói, âm nhạc, câu lệnh, tệp dự án), thuộc về Bên A cùng thời điểm với tập phim tương ứng. Bên B không dùng lại các ' +
          'tài sản này cho dự án khác khi chưa có văn bản đồng ý của Bên A.',
        '7.5. Bên B bảo đảm đã tuân thủ điều khoản sử dụng của các công cụ trí tuệ nhân tạo đã dùng, để Bên A được khai thác thương ' +
          'mại Phim và các tài sản nêu tại Điều 7.4.',
      ],
    ],
    [
      'Điều 8. Bảo mật',
      [
        '8.1. Bên B không tiết lộ Kịch bản Final, Phim, tài liệu dự án và thông tin của Hợp đồng cho bất kỳ bên thứ ba nào.',
        '8.2. Nghĩa vụ bảo mật có hiệu lực trong thời gian thực hiện Hợp đồng và 03 năm sau khi Hợp đồng chấm dứt.',
      ],
    ],
    [
      'Điều 9. Quyền và nghĩa vụ của Bên A',
      [
        '9.1. Cung cấp Kịch bản Final, danh sách tập, hạn giao và tài khoản Cổng hãng phim cho Bên B.',
        '9.2. Nghiệm thu đúng thời hạn tại Điều 5 và thanh toán đúng hạn tại Điều 3.',
        '9.3. Được yêu cầu chỉnh sửa, từ chối nghiệm thu tập phim chưa đạt yêu cầu và được đổi đơn vị sản xuất khi Bên B vi phạm nghiêm trọng.',
      ],
    ],
    [
      'Điều 10. Quyền và nghĩa vụ của Bên B',
      [
        '10.1. Sản xuất và giao Phim đúng chất lượng, tiến độ đã cam kết.',
        '10.2. Được thanh toán đầy đủ, đúng hạn theo Điều 3; được đề nghị gia hạn khi có căn cứ tại Điều 4.3.',
        '10.3. Phối hợp chỉnh sửa theo yêu cầu nghiệm thu và cung cấp khai báo AI trung thực.',
      ],
    ],
    [
      'Điều 11. Bất khả kháng',
      [
        '11.1. Sự kiện bất khả kháng là sự kiện xảy ra khách quan, không thể lường trước và không thể khắc phục dù đã áp dụng mọi biện pháp ' +
          'cần thiết, theo Điều 156 Bộ luật Dân sự.',
        '11.2. Bên gặp sự kiện bất khả kháng phải thông báo cho bên kia trong 03 ngày làm việc; thời hạn thực hiện được kéo dài tương ứng.',
      ],
    ],
    [
      'Điều 12. Thời hạn Hợp đồng',
      [
        '12.1. Thời hạn sản xuất tính từ ngày Hợp đồng có hiệu lực theo Điều 15.1 đến ngày Bên A nghiệm thu tập cuối cùng của Phim.',
        '12.2. Thời hạn khai thác: Bên A được phân phối, khai thác Phim theo Điều 7.1, không giới hạn thời gian. Nghĩa vụ trả hoa hồng ' +
          'theo Điều 3.6 kéo dài đến khi tập phim bị gỡ hẳn khỏi Hệ thống AI Cinema.',
        '12.3. Hợp đồng hết hiệu lực khi mọi tập phim đã bị gỡ hẳn và hai bên đã đối soát, thanh toán kỳ hoa hồng cuối cùng. Nghĩa vụ ' +
          'bảo mật tại Điều 8 và các quyền tại Điều 7 vẫn tiếp tục sau đó.',
      ],
    ],
    [
      'Điều 13. Vi phạm Hợp đồng và chấm dứt',
      [
        '13.1. Bên B giao tập trễ hạn quá 07 ngày mà không có lý do chính đáng thì chịu phạt 0,5% giá trị Hợp đồng cho mỗi ngày trễ, ' +
          'tổng mức phạt không quá 8% giá trị phần nghĩa vụ bị vi phạm theo Điều 301 Luật Thương mại.',
        '13.2. Bên A chậm thanh toán thì trả lãi chậm trả theo lãi suất nợ quá hạn trung bình trên thị trường tại thời điểm thanh toán.',
        '13.3. Mỗi bên được đơn phương chấm dứt Hợp đồng khi bên kia vi phạm nghiêm trọng và không khắc phục trong 15 ngày kể từ ngày nhận ' +
          'thông báo. Bên A thanh toán cho phần việc đã được nghiệm thu; phí Hãng phim đã cam kết cho các tập chưa nghiệm thu được giải quyết theo thỏa thuận.',
        '13.4. Khi Bên A dừng dự án phim, Hợp đồng chấm dứt; Bên A thanh toán phần giá trị Hợp đồng tương ứng với các tập đã nghiệm thu.',
        '13.5. Khi Hợp đồng chấm dứt trước hạn: các tập đã nghiệm thu thuộc quyền của Bên A theo Điều 7, Bên A được tiếp tục phát ' +
          'hành và Bên B tiếp tục được hưởng hoa hồng của các tập đó theo Điều 3.6; Bên B bàn giao bản dựng và tài liệu của các tập ' +
          'chưa nghiệm thu cho Bên A trong 07 ngày làm việc khi Bên A yêu cầu, sau đó xóa Kịch bản Final và tài liệu dự án Bên A đã ' +
          'cung cấp; Bên A được giao các tập còn lại cho đơn vị sản xuất khác.',
      ],
    ],
    [
      'Điều 14. Giải quyết tranh chấp',
      [
        '14.1. Tranh chấp phát sinh được giải quyết trước hết bằng thương lượng, hòa giải.',
        `14.2. Nếu không thương lượng được trong 30 ngày, một bên có quyền đưa tranh chấp ra Tòa án nhân dân có thẩm quyền tại ${c.place}.`,
      ],
    ],
    [
      'Điều 15. Điều khoản chung',
      [
        '15.1. Hợp đồng có hiệu lực khi có đủ chữ ký của đại diện hai bên. Mỗi bên ký bản Hợp đồng và tải bản PDF đã ký lên Hệ thống AI Cinema; ' +
          'văn bản ghép hai bản có đủ chữ ký do hệ thống tạo có giá trị như bản gốc.',
        '15.2. Phụ lục 01 là bộ phận không tách rời của Hợp đồng. Mọi sửa đổi, bổ sung phải lập thành phụ lục có chữ ký của hai bên.',
        '15.3. Hợp đồng gồm 15 điều và 01 phụ lục, được lập thành 02 bản có giá trị pháp lý như nhau, mỗi bên giữ 01 bản.',
      ],
    ],
  ];
}
