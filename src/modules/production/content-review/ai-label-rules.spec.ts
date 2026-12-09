import { labelProblem, labelSnapshot, saysAiMade, type LabelForRelease } from './ai-label-rules';

const NOW = new Date('2026-12-09T03:00:00Z');
const label = (overrides: Partial<LabelForRelease> = {}, policy: Partial<LabelForRelease['policy']> = {}) => ({
  id: 'label-1',
  labelType: 'AI_GENERATED',
  labelText: 'Phim được tạo bằng trí tuệ nhân tạo',
  displayLocation: 'TOP_RIGHT',
  ...overrides,
  policy: {
    id: 'p-1',
    name: 'Nhãn AI',
    version: '1.0',
    isActive: true,
    effectiveFrom: null,
    effectiveTo: null,
    ...policy,
  },
});

describe('saysAiMade', () => {
  it.each([
    ['Phim do AI tạo', true],
    ['Nội dung (AI)', true],
    ['TRÍ TUỆ NHÂN TẠO tạo ra phim này', true],
    ['ai-generated', true],
    ['Phim hoạt hình', false],
    ['Hãng phim RAIN', false],
    ['Bản quyền thuộc AIC', false],
  ])('%s → %s', (text, expected) => {
    expect(saysAiMade(text)).toBe(expected);
  });
});

describe('labelProblem', () => {
  it('passes a label that says AI under a policy in force', () => {
    expect(labelProblem(label(), NOW)).toBeNull();
  });

  it('asks for a label when there is none', () => {
    expect(labelProblem(null, NOW)).toBe('an AI label (BR-40)');
  });

  it('refuses a label whose text does not say the content is AI-made', () => {
    expect(labelProblem(label({ labelText: 'Phim hoạt hình' }), NOW)).toContain('says the content is AI-made');
  });

  it('refuses a label whose policy was switched off or ran out', () => {
    expect(labelProblem(label({}, { isActive: false }), NOW)).toContain('"Nhãn AI" no longer is');
    expect(labelProblem(label({}, { effectiveTo: new Date('2026-12-01T00:00:00Z') }), NOW)).toContain('no longer is');
    expect(labelProblem(label({}, { effectiveFrom: new Date('2027-01-01T00:00:00Z') }), NOW)).toContain('no longer is');
  });
});

describe('labelSnapshot', () => {
  it('keeps the label, its policy and the legal basis for the audit trail', () => {
    expect(labelSnapshot(label())).toEqual({
      labelId: 'label-1',
      labelType: 'AI_GENERATED',
      labelText: 'Phim được tạo bằng trí tuệ nhân tạo',
      displayLocation: 'TOP_RIGHT',
      policyId: 'p-1',
      policyName: 'Nhãn AI',
      policyVersion: '1.0',
      legalBasis: 'Điều 44 Luật số 134/2025/QH15; Điều 18 Nghị định số 142/2026/NĐ-CP',
    });
  });
});
