/**
 * 3D model of a sheet-metal part, stored on Product.model3d as a small JSON description
 * (not a mesh). Clients build the 3D shape from it, so the sizes stay exact and editable.
 *
 * Shape: a sheet of `thickness` and `width`, made of flat `segments` joined by `bends`.
 *   plate / strip   → 1 segment
 *   L-bracket       → 2 segments, 1 bend (90)
 *   U-bracket       → 3 segments, bends 90, 90
 *   Z-bracket       → 3 segments, bends 90, -90
 * Lengths are outside dimensions in mm. A bend angle is how far the sheet turns
 * (+ = up/left, − = down/right). Holes sit on a segment: x = centre distance from the
 * segment's start along its length, y = centre distance from the sheet's edge across
 * the width; `slot` > 0 makes it a slot that long (along x); `nut` = welded nut size.
 * Washers use { kind: 'washer', od, id, thickness }.
 */

const LIMITS = { mm: 5000, segments: 8, holes: 60, notes: 600 };
const CONFIDENCE = ['high', 'medium', 'low'];
const SOURCES = ['drawing', 'name', 'photo-estimate', 'manual'];

const bad = (msg) => Object.assign(new Error(msg), { statusCode: 400 });
const num = (v, label, { min = 0.1, max = LIMITS.mm, required = true } = {}) => {
  if (v === null || v === undefined || v === '') {
    if (required) throw bad(`${label} is required.`);
    return null;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) throw bad(`${label} must be a number.`);
  if (n < min || n > max) throw bad(`${label} must be between ${min} and ${max} mm.`);
  return Math.round(n * 100) / 100;
};
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Validate and tidy a model description. Throws a 400 error with a readable message. */
function normalizeModel(input) {
  if (!input || typeof input !== 'object') throw bad('3D model data is missing.');
  const out = {
    v: 1,
    kind: input.kind === 'washer' ? 'washer' : 'sheet',
    thickness: num(input.thickness, 'Thickness', { min: 0.2, max: 50 }),
    confidence: CONFIDENCE.includes(input.confidence) ? input.confidence : 'medium',
    source: SOURCES.includes(input.source) ? input.source : 'manual',
    notes: text(input.notes, LIMITS.notes),
    showOnWebsite: input.showOnWebsite === true,
  };

  if (out.kind === 'washer') {
    out.od = num(input.od, 'Outer diameter', { min: 1 });
    out.id = num(input.id, 'Hole diameter', { min: 0.5 });
    if (out.id >= out.od) throw bad('The hole must be smaller than the outer diameter.');
    return out;
  }

  out.width = num(input.width, 'Width', { min: 1 });
  const segs = Array.isArray(input.segments) ? input.segments : [];
  if (!segs.length) throw bad('Add at least one flat section.');
  if (segs.length > LIMITS.segments) throw bad(`At most ${LIMITS.segments} sections.`);

  out.segments = segs.map((s, i) => {
    const length = num(s?.length, `Section ${i + 1} length`, { min: 0.5 });
    const holes = Array.isArray(s?.holes) ? s.holes : [];
    if (holes.length > LIMITS.holes) throw bad(`Section ${i + 1}: at most ${LIMITS.holes} holes.`);
    return {
      length,
      holes: holes.map((h, j) => {
        const label = `Section ${i + 1}, hole ${j + 1}`;
        const hole = {
          x: num(h?.x, `${label} position along`, { min: 0, max: length }),
          y: num(h?.y, `${label} position across`, { min: 0, max: out.width }),
          d: num(h?.d, `${label} diameter`, { min: 0.5, max: Math.max(0.5, Math.min(length, out.width)) }),
          slot: num(h?.slot, `${label} slot length`, { min: 0, max: length, required: false }) || 0,
        };
        const nut = typeof h?.nut === 'string' ? h.nut.trim().toUpperCase() : '';
        if (nut) {
          if (!/^M\d{1,2}$/.test(nut)) throw bad(`${label}: nut size must look like M6.`);
          hole.nut = nut;
        }
        return hole;
      }),
    };
  });

  const bends = Array.isArray(input.bends) ? input.bends : [];
  out.bends = out.segments.slice(1).map((_, i) => {
    const a = Number(bends[i] ?? 90);
    if (!Number.isFinite(a) || Math.abs(a) < 1 || Math.abs(a) > 179) throw bad(`Bend ${i + 1} must be between 1° and 179° (use − for the other direction).`);
    return Math.round(a * 10) / 10;
  });
  return out;
}

module.exports = { normalizeModel, LIMITS };
