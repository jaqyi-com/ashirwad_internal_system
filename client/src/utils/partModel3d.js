// Builds a three.js model of a sheet-metal part from its description (see partSpec.js).
// Profile is drawn in the X–Y plane (side view); the sheet width runs along −Z.
import * as THREE from 'three';

const NUT_AF = { M3: 5.5, M4: 7, M5: 8, M6: 10, M8: 13, M10: 16, M12: 18, M14: 21, M16: 24, M20: 30 };
const EPS = 0.05;

export const PART_MATERIAL = () => new THREE.MeshStandardMaterial({ color: 0xc3c7cc, metalness: 0.45, roughness: 0.42, side: THREE.DoubleSide });
const NUT_MATERIAL = () => new THREE.MeshStandardMaterial({ color: 0x9a8f7a, metalness: 0.55, roughness: 0.35, side: THREE.DoubleSide });
const EDGE_MATERIAL = () => new THREE.LineBasicMaterial({ color: 0x2b2f33, transparent: true, opacity: 0.55 });

function circlePath(cx, cy, r) {
  const p = new THREE.Path();
  p.absarc(cx, cy, r, 0, Math.PI * 2, true);
  return p;
}

/** A slot: rounded rectangle centred on (cx, cy), `len` long along x, `w` wide. */
function slotPath(cx, cy, len, w) {
  const r = w / 2;
  const half = Math.max(0, len / 2 - r);
  const p = new THREE.Path();
  p.moveTo(cx - half, cy - r);
  p.lineTo(cx + half, cy - r);
  p.absarc(cx + half, cy, r, -Math.PI / 2, Math.PI / 2, false);
  p.lineTo(cx - half, cy + r);
  p.absarc(cx - half, cy, r, Math.PI / 2, (3 * Math.PI) / 2, false);
  return p;
}

/** Holes that fit inside an L×W face (clipped so a bad number can't break the mesh). */
function fittedHoles(holes, L, W) {
  const out = [];
  for (const h of holes || []) {
    const x = Number(h.x), y = Number(h.y), d = Number(h.d), slot = Number(h.slot) || 0;
    if (![x, y, d].every(Number.isFinite) || d <= 0) continue;
    const halfLen = Math.max(d, slot) / 2;
    const r = Math.min(d / 2, y - EPS * 4, W - y - EPS * 4);
    if (r < 0.2 || x - halfLen < EPS * 4 || x + halfLen > L - EPS * 4) continue;
    out.push({ x, y, d: r * 2, slot: slot > d ? slot : 0, nut: h.nut });
  }
  return out;
}

function faceGeometry(L, W, t, holes) {
  const s = new THREE.Shape();
  s.moveTo(0, 0); s.lineTo(L, 0); s.lineTo(L, W); s.lineTo(0, W); s.lineTo(0, 0);
  for (const h of holes) s.holes.push(h.slot ? slotPath(h.x, h.y, h.slot, h.d) : circlePath(h.x, h.y, h.d / 2));
  return new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: false, curveSegments: 24 });
}

function nutGeometry(size, holeD) {
  const m = Number(String(size).slice(1)) || holeD;
  const af = NUT_AF[size] || m * 1.6;
  const R = af / Math.sqrt(3);
  const s = new THREE.Shape();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i + Math.PI / 6;
    i ? s.lineTo(R * Math.cos(a), R * Math.sin(a)) : s.moveTo(R * Math.cos(a), R * Math.sin(a));
  }
  s.holes.push(circlePath(0, 0, Math.min(m * 0.42, R * 0.8)));
  return new THREE.ExtrudeGeometry(s, { depth: Math.max(1, m * 0.8), bevelEnabled: false, curveSegments: 20 });
}

/** Matrix taking local (u, v, w) to world: u along the section, v across the width (−Z), w = sheet normal. */
function basis(origin, dir, normal) {
  const across = new THREE.Vector3(0, 0, -1);
  return new THREE.Matrix4().makeBasis(dir, across, normal).setPosition(origin);
}

function addMesh(group, geometry, material, edges) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  if (edges) {
    const line = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), edges);
    line.matrixAutoUpdate = false;
    mesh.add(line);
  }
  return mesh;
}

/**
 * Build the part. Returns a THREE.Group centred on the origin and resting on y = 0,
 * plus its overall size in mm. Throws nothing: impossible values are skipped.
 */
export function buildPart(spec, { edges = true } = {}) {
  const group = new THREE.Group();
  const mat = PART_MATERIAL();
  const edgeMat = edges ? EDGE_MATERIAL() : null;
  const t = Math.max(0.2, Number(spec?.thickness) || 1);

  if (spec?.kind === 'washer') {
    const od = Math.max(1, Number(spec.od) || 20);
    const id = Math.min(Math.max(0.2, Number(spec.id) || od / 2), od - 0.4);
    const s = new THREE.Shape();
    s.absarc(0, 0, od / 2, 0, Math.PI * 2, false);
    s.holes.push(circlePath(0, 0, id / 2));
    const geo = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: false, curveSegments: 64 });
    geo.rotateX(-Math.PI / 2);
    addMesh(group, geo, mat, edgeMat);
  } else {
    const W = Math.max(1, Number(spec?.width) || 20);
    const segs = (spec?.segments || []).filter((s) => Number(s?.length) > 0);
    const bends = spec?.bends || [];
    // Turn the part so its longest section lies flat, like a U-bracket standing on its base.
    const longest = segs.reduce((best, sg, i) => (Number(sg.length) > Number(segs[best].length) ? i : best), 0);
    let angle = -bends.slice(0, longest).reduce((sum, b) => sum + THREE.MathUtils.degToRad(Number(b) || 0), 0);
    const p = new THREE.Vector3(0, 0, 0);
    let prevNormal = null;
    segs.forEach((seg, i) => {
      if (i > 0) angle += THREE.MathUtils.degToRad(Number(bends[i - 1]) || 0);
      const dir = new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
      const normal = new THREE.Vector3(-Math.sin(angle), Math.cos(angle), 0);
      const L = Number(seg.length);

      // Fill the outside of a bend so the corner has no gap.
      if (prevNormal) {
        const dot = prevNormal.dot(normal);
        if (dot > -0.95) {
          const m = prevNormal.clone().add(normal).multiplyScalar(t / (1 + dot));
          const pts = [new THREE.Vector2(0, 0), new THREE.Vector2(prevNormal.x * t, prevNormal.y * t), new THREE.Vector2(m.x, m.y), new THREE.Vector2(normal.x * t, normal.y * t)];
          const wedge = new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: W, bevelEnabled: false });
          wedge.translate(p.x, p.y, -W);
          addMesh(group, wedge, mat, null);
        }
      }

      const holes = fittedHoles(seg.holes, L, W);
      const geo = faceGeometry(L, W, t, holes);
      const M = basis(p.clone(), dir, normal);
      geo.applyMatrix4(M);
      addMesh(group, geo, mat, edgeMat);

      for (const h of holes) {
        if (!h.nut) continue;
        const nut = nutGeometry(h.nut, h.d);
        // Weld nuts sit on the underside / outside of the bend.
        const centre = new THREE.Vector3(h.x, h.y, 0).applyMatrix4(M);
        nut.applyMatrix4(basis(centre, dir.clone().negate(), normal.clone().negate()));
        addMesh(group, nut, NUT_MATERIAL(), edgeMat);
      }

      p.addScaledVector(dir, L);
      prevNormal = normal;
    });
  }

  const box = new THREE.Box3().setFromObject(group);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  group.position.set(-centre.x, -box.min.y, -centre.z);
  return { group, size: { x: round(size.x), y: round(size.y), z: round(size.z) } };
}

const round = (n) => Math.round(n * 10) / 10;

/** Free GPU memory held by a built part. */
export function disposePart(group) {
  group?.traverse((o) => {
    o.geometry?.dispose();
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
  });
}

/** Binary STL of the part (millimetres), for CAD, 3D printing or sending to a customer. */
export async function toSTL(spec) {
  const { STLExporter } = await import('three/addons/exporters/STLExporter.js');
  const { group } = buildPart(spec, { edges: false });
  group.updateMatrixWorld(true);
  const data = new STLExporter().parse(group, { binary: true });
  disposePart(group);
  return new Blob([data], { type: 'model/stl' });
}
