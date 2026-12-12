// Sheet-metal part descriptions (same shape as server/src/utils/partModel.js).
// Templates give staff a starting point; sizes are outside dimensions in mm.

export const PART_TYPES = [
  { key: 'plate', label: 'Flat plate / strip' },
  { key: 'l', label: 'L-bracket' },
  { key: 'u', label: 'U-bracket / channel' },
  { key: 'z', label: 'Z-bracket' },
  { key: 'washer', label: 'Washer' },
  { key: 'custom', label: 'Other bent shape' },
];

/** A new description of the given type. a, b, c = main sizes, t = thickness. */
export function templateFor(type, { a = 100, b = 40, c = 40, t = 2 } = {}) {
  const sheet = (lengths, bends, width) => ({
    v: 1, kind: 'sheet', thickness: t, width,
    segments: lengths.map((length) => ({ length, holes: [] })), bends,
    source: 'manual', confidence: 'medium', notes: '', showOnWebsite: false,
  });
  switch (type) {
    case 'l': return sheet([a, b], [90], c);
    case 'u': return sheet([b, a, b], [90, 90], c);
    case 'z': return sheet([b, a, b], [90, -90], c);
    case 'washer': return { v: 1, kind: 'washer', od: a, id: b < a ? b : a / 2, thickness: t, source: 'manual', confidence: 'medium', notes: '', showOnWebsite: false };
    default: return sheet([a], [], b);
  }
}

/** Which template a description matches, for the type picker. */
export function typeOf(spec) {
  if (!spec) return 'plate';
  if (spec.kind === 'washer') return 'washer';
  const b = spec.bends || [];
  if (b.length === 0) return 'plate';
  if (b.length === 1 && Math.abs(b[0]) === 90) return 'l';
  if (b.length === 2 && Math.abs(b[0]) === 90 && Math.abs(b[1]) === 90) return Math.sign(b[0]) === Math.sign(b[1]) ? 'u' : 'z';
  return 'custom';
}

/** Rough first guess from a product name like "L - Bkt. 150*40*2mm" (no AI). */
export function guessFromName(name = '') {
  const m = String(name).match(/(\d+(?:\.\d+)?)\s*(?:mm|m)?\s*[x×*]\s*(\d+(?:\.\d+)?)(?:\s*(?:mm|m)?\s*[x×*]\s*(\d+(?:\.\d+)?))?(?:\s*(?:mm|m)?\s*[x×*]\s*(\d+(?:\.\d+)?))?/i);
  const n = m ? m.slice(1).filter(Boolean).map(Number) : [];
  const low = String(name).toLowerCase();
  const type = /washer/.test(low) ? 'washer'
    : /\bz[\s.-]*(bkt|bracket)/.test(low) ? 'z'
    : /\bu[\s.-]*(bkt|bracket)|channel/.test(low) ? 'u'
    : /\bl[\s.-]*(bkt|bracket)|angle/.test(low) ? 'l'
    : 'plate';
  const thin = n.length >= 3 && n[n.length - 1] <= 12 ? n[n.length - 1] : 2;
  const [a = 100, b = 40, c] = n.length >= 3 ? n.slice(0, -1) : n;
  if (type === 'washer') return { type, spec: templateFor('washer', { a: Math.max(a, b), b: Math.min(a, b), t: n[2] || 2 }) };
  if (type === 'plate') return { type, spec: templateFor('plate', { a, b, t: thin }) };
  return { type, spec: templateFor(type, { a, b, c: c || b, t: thin }) };
}
