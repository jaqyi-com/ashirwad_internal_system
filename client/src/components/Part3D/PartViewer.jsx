import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildPart, disposePart } from '../../utils/partModel3d';

/**
 * Interactive 3D view of a part description: drag to rotate, scroll/pinch to zoom.
 * Re-fits the camera when the part changes, keeping the angle the user chose.
 */
export default function PartViewer({ spec, height = 420, onSize, background = 0xf3f4f6 }) {
  const host = useRef(null);
  const ctx = useRef(null);
  const onSizeRef = useRef(onSize);
  onSizeRef.current = onSize;
  const [noGL, setNoGL] = useState(false);

  useEffect(() => {
    const el = host.current;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    } catch {
      setNoGL(true); // old phone, or 3D graphics switched off: the size form still works
      return undefined;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(background);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f96, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.7);
    scene.add(fill);

    const floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.16 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    const grid = new THREE.GridHelper(1, 10, 0xc9cdd2, 0xe1e4e8);
    scene.add(grid);

    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100000);
    camera.position.set(1, 0.8, 1.2);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.12;

    let frame = 0;
    let running = false;
    const render = () => {
      running = controls.update();
      renderer.render(scene, camera);
      frame = running ? requestAnimationFrame(render) : 0;
    };
    const kick = () => { if (!frame) frame = requestAnimationFrame(render); };
    controls.addEventListener('change', kick);

    const resize = () => {
      const w = el.clientWidth || 300;
      const h = el.clientHeight || height;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      kick();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    ctx.current = { scene, camera, controls, key, fill, floor, grid, kick, part: null };
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      controls.dispose();
      disposePart(ctx.current?.part);
      floor.geometry.dispose(); floor.material.dispose(); grid.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      ctx.current = null;
    };
  }, [height, background]);

  useEffect(() => {
    const c = ctx.current;
    if (!c || !spec) return;
    const { group, size } = buildPart(spec);
    if (c.part) { c.scene.remove(c.part); disposePart(c.part); }
    c.scene.add(group);
    c.part = group;

    // Fit: keep the current viewing direction, change only the distance.
    const radius = Math.max(size.x, size.y, size.z, 1) * 0.75;
    const target = new THREE.Vector3(0, size.y / 2, 0);
    const dir = c.camera.position.clone().sub(c.controls.target).normalize();
    if (!Number.isFinite(dir.x) || dir.lengthSq() < 0.5) dir.set(1, 0.8, 1.2).normalize();
    const dist = radius / Math.sin(THREE.MathUtils.degToRad(c.camera.fov / 2)) * 1.15;
    c.controls.target.copy(target);
    c.camera.position.copy(target).addScaledVector(dir, dist);
    c.camera.near = dist / 100;
    c.camera.far = dist * 20;
    c.camera.updateProjectionMatrix();

    const span = Math.max(size.x, size.z, 10) * 3;
    c.floor.scale.set(span, span, 1);
    c.grid.scale.set(span, 1, span);
    c.key.position.set(radius * 2, radius * 4, radius * 3);
    c.key.shadow.camera.left = c.key.shadow.camera.bottom = -radius * 2;
    c.key.shadow.camera.right = c.key.shadow.camera.top = radius * 2;
    c.key.shadow.camera.far = radius * 12;
    c.key.shadow.bias = -0.0004;
    c.key.shadow.normalBias = radius * 0.004;
    c.key.shadow.camera.updateProjectionMatrix();
    c.fill.position.set(-radius * 3, radius, -radius * 2);
    c.controls.update();
    c.kick();
    onSizeRef.current?.(size);
  }, [spec]);

  if (noGL) {
    return (
      <div className="part-viewer part-viewer-off" style={{ height }}>
        3D view isn't available on this device or browser. The sizes can still be edited and saved.
      </div>
    );
  }
  return <div ref={host} className="part-viewer" style={{ height }} aria-label="3D model — drag to rotate, scroll to zoom" role="img" />;
}
