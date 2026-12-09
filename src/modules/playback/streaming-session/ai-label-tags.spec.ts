import { aiLabelSessionData } from './ai-label-tags';

describe('aiLabelSessionData', () => {
  const label = { labelType: 'AI_EDITED', labelText: 'Phim có chỉnh sửa bằng AI', policy: { version: '2.1' } };

  it('writes no tag before the version is labelled', () => {
    expect(aiLabelSessionData(null)).toEqual([]);
  });

  it('writes the type, text, legal basis and policy version as session data', () => {
    expect(aiLabelSessionData(label)).toEqual([
      '#EXT-X-SESSION-DATA:DATA-ID="vn.aicinema.ai-label.type",VALUE="AI_EDITED"',
      '#EXT-X-SESSION-DATA:DATA-ID="vn.aicinema.ai-label.text",VALUE="Phim có chỉnh sửa bằng AI",LANGUAGE="vi"',
      '#EXT-X-SESSION-DATA:DATA-ID="vn.aicinema.ai-label.basis",VALUE="Điều 44 Luật số 134/2025/QH15; Điều 18 Nghị định số 142/2026/NĐ-CP",LANGUAGE="vi"',
      '#EXT-X-SESSION-DATA:DATA-ID="vn.aicinema.ai-label.policy-version",VALUE="2.1"',
    ]);
  });

  it('keeps the playlist valid whatever the label text holds', () => {
    const [, text] = aiLabelSessionData({ ...label, labelText: 'Phim "AI"\nphần 2' });
    expect(text).toBe(
      '#EXT-X-SESSION-DATA:DATA-ID="vn.aicinema.ai-label.text",VALUE="Phim \'AI\' phần 2",LANGUAGE="vi"',
    );
  });
});
