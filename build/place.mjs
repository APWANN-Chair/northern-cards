// The luncheon venue by name. The Square listings only give the street address, which people don't know by heart.
export const cleanText = (v, max = 300) => String(v == null ? '' : v).replace(/[\x00-\x1f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const LUNCH_VENUE = 'Atlantis Casino Resort Spa';
export function placeText(where) {
  const w = cleanText(where, 160);
  return /^3800 S(outh|\.)? Virginia/i.test(w) ? `${LUNCH_VENUE}, ${w}` : w;
}
