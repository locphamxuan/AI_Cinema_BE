/** The key a plan gets from its name: "Gói Tháng Đặc Biệt" → "goi_thang_dac_biet" (letters, digits and _ only). */
export function planCodeFrom(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
    .replace(/_+$/, '');
  return slug.length >= 2 ? slug : `goi_${slug || 'thang'}`;
}

/** The first of `base`, `base_2`, `base_3`… that no plan holds yet (codes are unique). */
export function firstFreeCode(base: string, taken: readonly string[]): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}_${n}`;
    if (!used.has(candidate)) return candidate;
  }
}
