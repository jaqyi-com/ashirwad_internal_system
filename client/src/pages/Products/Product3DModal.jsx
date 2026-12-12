import { useEffect, useMemo, useRef, useState } from 'react';
import { X, Sparkles, Download, Trash2, Plus, Upload, Ruler, Wand2, Box } from 'lucide-react';
import toast from 'react-hot-toast';
import imageCompression from 'browser-image-compression';
import api from '../../utils/api';
import { thumbUrl } from '../../utils/helpers';
import PartViewer from '../../components/Part3D/PartViewer';
import { PART_TYPES, templateFor, typeOf, guessFromName } from '../../utils/partSpec';
import { toSTL } from '../../utils/partModel3d';

const SOURCE_LABEL = { drawing: 'sizes read from the design drawing', name: 'sizes taken from the product name', 'photo-estimate': 'sizes estimated from photos — check them', manual: 'entered by hand' };
const CONF_BADGE = { high: 'badge-green', medium: 'badge-blue', low: 'badge-red' };

const n = (v) => (v === '' || v === null || v === undefined ? '' : v);
const toNum = (v) => (v === '' ? '' : Number(v));

/** Number field that lets you type freely ("1.", "") and stores numbers. */
function Num({ label, value, onChange, step = 0.5, min = 0, suffix = 'mm', title }) {
  return (
    <label className="p3d-num" title={title}>
      <span>{label}</span>
      <div className="input-affix">
        <input className="form-input" type="number" inputMode="decimal" step={step} min={min} value={n(value)} onChange={(e) => onChange(toNum(e.target.value))} />
        {suffix && <em>{suffix}</em>}
      </div>
    </label>
  );
}

export default function Product3DModal({ product: initial, onClose, onSaved }) {
  const [product, setProduct] = useState(initial);
  const [spec, setSpec] = useState(() => initial.model3d || guessFromName(initial.publicName || initial.name).spec);
  const [size, setSize] = useState(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [aiInfo, setAiInfo] = useState(null);
  const photoInput = useRef(null);
  const drawingInput = useRef(null);
  const dirty = useRef(false);

  const photos = product.productImages || [];
  const drawings = product.designImages || [];
  const type = typeOf(spec);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // A debounced copy keeps typing smooth: the 3D view rebuilds after a short pause.
  const [viewSpec, setViewSpec] = useState(spec);
  useEffect(() => { const t = setTimeout(() => setViewSpec(spec), 180); return () => clearTimeout(t); }, [spec]);

  const update = (patch) => { dirty.current = true; setSpec((s) => ({ ...s, ...patch, source: patch.source || (s.source === 'manual' ? 'manual' : s.source) })); };
  const setSeg = (i, patch) => update({ segments: spec.segments.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const setHole = (i, k, patch) => setSeg(i, { holes: spec.segments[i].holes.map((h, j) => (j === k ? { ...h, ...patch } : h)) });

  const changeType = (t) => {
    const keep = { t: spec.thickness || 2 };
    if (spec.kind === 'sheet') {
      const L = spec.segments.map((s) => s.length);
      Object.assign(keep, { a: Math.max(...L), b: Math.min(...L) === Math.max(...L) ? spec.width : Math.min(...L), c: spec.width });
    } else Object.assign(keep, { a: spec.od, b: spec.id });
    const next = t === 'custom' ? { ...templateFor('l', keep), segments: [...templateFor('u', keep).segments, { length: keep.b, holes: [] }], bends: [90, 90, -90] } : templateFor(t, keep);
    dirty.current = true;
    setSpec({ ...next, showOnWebsite: spec.showOnWebsite, notes: '', source: 'manual' });
    setAiInfo(null);
  };

  const close = () => {
    if (dirty.current && !window.confirm('Close without saving the 3D model?')) return;
    onClose();
  };

  async function readWithAI() {
    setAiBusy(true);
    setAiInfo(null);
    try {
      const { data } = await api.post(`/products/${product.id}/model3d/suggest`, null, { timeout: 70000 });
      dirty.current = true;
      setSpec({ ...data.model, showOnWebsite: spec.showOnWebsite });
      setAiInfo(data);
      toast.success('Read the part — check the sizes below');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not read the photos', { duration: 6000 });
    } finally {
      setAiBusy(false);
    }
  }

  async function upload(kind, files) {
    files = [...(files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    setUploading(true);
    try {
      // Drawings keep more resolution so the AI can read the dimension text.
      const opts = kind === 'design' ? { maxSizeMB: 1.2, maxWidthOrHeight: 2400, useWebWorker: true } : { maxSizeMB: 0.6, maxWidthOrHeight: 1600, useWebWorker: true };
      const ready = await Promise.all(files.map((f) => imageCompression(f, opts).catch(() => f)));
      const fd = new FormData();
      ready.forEach((f, i) => fd.append(kind === 'design' ? 'designImages' : 'productImages', f, files[i].name));
      const { data } = await api.post(`/products/${product.id}/images`, fd);
      setProduct(data);
      onSaved?.(data);
      toast.success(`${files.length} ${kind === 'design' ? 'drawing' : 'photo'}${files.length > 1 ? 's' : ''} added`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  async function save(remove = false) {
    if (remove && !window.confirm('Remove the saved 3D model of this product?')) return;
    setSaving(true);
    try {
      const { data } = await api.put(`/products/${product.id}/model3d`, { model3d: remove ? null : spec });
      dirty.current = false;
      const next = { ...product, model3d: data.model3d };
      setProduct(next);
      onSaved?.(next);
      toast.success(remove ? '3D model removed' : '3D model saved');
      if (remove) onClose();
      else setSpec(data.model3d);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not save');
    } finally {
      setSaving(false);
    }
  }

  async function downloadSTL() {
    const blob = await toSTL(spec);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(product.publicName || product.name).replace(/[^\w.-]+/g, '_').slice(0, 60)}.stl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  const sizeText = useMemo(() => (size ? `${size.x} × ${size.z} × ${size.y} mm` : '—'), [size]);

  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal p3d-modal" role="dialog" aria-modal="true" aria-label="3D model">
        <div className="modal-header">
          <div style={{ minWidth: 0 }}>
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Box size={18} /> 3D model</h2>
            <div className="p3d-sub" title={product.name}>{product.name}</div>
          </div>
          <button className="btn btn-secondary btn-icon" onClick={close} aria-label="Close"><X size={16} /></button>
        </div>

        <div className="p3d-body">
          {/* Left: viewer + photos */}
          <div className="p3d-left">
            <div className="p3d-view">
              <PartViewer spec={viewSpec} height={400} onSize={setSize} />
              <div className="p3d-size"><Ruler size={13} /> Overall {sizeText}</div>
              <div className="p3d-hint">Drag to rotate · scroll to zoom</div>
            </div>

            <div className="p3d-media">
              <div className="p3d-media-head">
                <strong>Photos ({photos.length})</strong>
                <button className="btn btn-ghost btn-sm" disabled={uploading} onClick={() => photoInput.current?.click()}><Upload size={14} /> Add photos</button>
              </div>
              <div className="p3d-thumbs">
                {photos.length ? photos.map((u) => <img key={u} src={thumbUrl(u, 160)} alt="" />) : <span className="text-muted">4–6 photos from different sides work best.</span>}
              </div>
              <div className="p3d-media-head">
                <strong>Design drawings ({drawings.length})</strong>
                <button className="btn btn-ghost btn-sm" disabled={uploading} onClick={() => drawingInput.current?.click()}><Upload size={14} /> Add drawing</button>
              </div>
              <div className="p3d-thumbs">
                {drawings.length ? drawings.map((u) => <img key={u} src={thumbUrl(u, 160)} alt="" />) : <span className="text-muted">A drawing with dimensions gives exact sizes.</span>}
              </div>
              <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={(e) => { upload('product', e.target.files); e.target.value = ''; }} />
              <input ref={drawingInput} type="file" accept="image/*" multiple hidden onChange={(e) => { upload('design', e.target.files); e.target.value = ''; }} />
            </div>
          </div>

          {/* Right: sizes */}
          <div className="p3d-right">
            <div className="p3d-ai">
              <button className="btn btn-primary" onClick={readWithAI} disabled={aiBusy || uploading}>
                <Sparkles size={15} /> {aiBusy ? 'Reading photos & drawings…' : 'Build from photos & drawings'}
              </button>
              <button className="btn btn-secondary" onClick={() => { dirty.current = true; setSpec({ ...guessFromName(product.publicName || product.name).spec, showOnWebsite: spec.showOnWebsite }); setAiInfo(null); }} title="Start again from the sizes in the product name">
                <Wand2 size={15} /> From name
              </button>
            </div>
            {(aiInfo || spec.notes || spec.source !== 'manual') && (
              <div className="p3d-note">
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className={`badge ${CONF_BADGE[spec.confidence] || 'badge-gray'}`}>{spec.confidence} confidence</span>
                  <span className="text-muted">{SOURCE_LABEL[spec.source] || ''}</span>
                </div>
                {spec.notes && <p>{spec.notes}</p>}
                {aiInfo && <p className="text-muted">Read {aiInfo.used.photos} photo{aiInfo.used.photos === 1 ? '' : 's'} and {aiInfo.used.drawings} drawing{aiInfo.used.drawings === 1 ? '' : 's'}.</p>}
              </div>
            )}

            <div className="form-group">
              <label className="form-label">Part type</label>
              <select className="form-select" value={type} onChange={(e) => changeType(e.target.value)}>
                {PART_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </div>

            {spec.kind === 'washer' ? (
              <div className="p3d-row">
                <Num label="Outer Ø" value={spec.od} onChange={(v) => update({ od: v })} />
                <Num label="Hole Ø" value={spec.id} onChange={(v) => update({ id: v })} />
                <Num label="Thickness" value={spec.thickness} step={0.1} onChange={(v) => update({ thickness: v })} />
              </div>
            ) : (
              <>
                <div className="p3d-row">
                  <Num label="Thickness" value={spec.thickness} step={0.1} onChange={(v) => update({ thickness: v })} />
                  <Num label="Width" title="Sheet width, along the bend lines" value={spec.width} onChange={(v) => update({ width: v })} />
                </div>

                <div className="p3d-sections">
                  {spec.segments.map((seg, i) => (
                    <div key={i} className="p3d-section">
                      <div className="p3d-section-head">
                        <strong>{spec.segments.length === 1 ? 'Plate' : `Section ${i + 1}`}</strong>
                        {type === 'custom' && spec.segments.length > 1 && (
                          <button className="btn btn-ghost btn-sm btn-icon" title="Remove section" onClick={() => update({ segments: spec.segments.filter((_, j) => j !== i), bends: spec.bends.filter((_, j) => j !== Math.max(0, i - 1)) })}><Trash2 size={14} /></button>
                        )}
                      </div>
                      <div className="p3d-row">
                        <Num label="Length" value={seg.length} onChange={(v) => setSeg(i, { length: v })} />
                        {i < spec.segments.length - 1 && (
                          <Num label={`Bend ${i + 1}`} suffix="°" step={5} min={-179} title="How far the sheet turns; negative turns the other way" value={spec.bends[i]} onChange={(v) => update({ bends: spec.bends.map((b, j) => (j === i ? v : b)) })} />
                        )}
                      </div>
                      {seg.holes.map((h, k) => (
                        <div key={k} className="p3d-hole">
                          <Num label="Along" value={h.x} onChange={(v) => setHole(i, k, { x: v })} title="Centre, from the start of this section" />
                          <Num label="Across" value={h.y} onChange={(v) => setHole(i, k, { y: v })} title="Centre, from the sheet edge" />
                          <Num label="Ø" value={h.d} onChange={(v) => setHole(i, k, { d: v })} />
                          <Num label="Slot" value={h.slot || 0} onChange={(v) => setHole(i, k, { slot: v })} title="Slot length (0 = round hole)" />
                          <label className="p3d-num"><span>Nut</span>
                            <select className="form-select" value={h.nut || ''} onChange={(e) => setHole(i, k, { nut: e.target.value || null })}>
                              <option value="">—</option>
                              {['M4', 'M5', 'M6', 'M8', 'M10', 'M12'].map((m) => <option key={m}>{m}</option>)}
                            </select>
                          </label>
                          <button className="btn btn-ghost btn-sm btn-icon" title="Remove hole" onClick={() => setSeg(i, { holes: seg.holes.filter((_, j) => j !== k) })}><Trash2 size={14} /></button>
                        </div>
                      ))}
                      <button className="btn btn-ghost btn-sm" onClick={() => setSeg(i, { holes: [...seg.holes, { x: Math.round((Number(seg.length) || 20) / 2), y: Math.round((Number(spec.width) || 20) / 2), d: 8, slot: 0, nut: null }] })}>
                        <Plus size={14} /> Hole
                      </button>
                    </div>
                  ))}
                  {type === 'custom' && spec.segments.length < 8 && (
                    <button className="btn btn-secondary btn-sm" onClick={() => update({ segments: [...spec.segments, { length: 20, holes: [] }], bends: [...spec.bends, 90] })}><Plus size={14} /> Section</button>
                  )}
                </div>
              </>
            )}

            <label className="p3d-check">
              <input type="checkbox" checked={!!spec.showOnWebsite} onChange={(e) => update({ showOnWebsite: e.target.checked })} />
              <span>
                Show this 3D model on the website
                <small>Only if the product is shown on the website, and the part isn't a customer's confidential design.</small>
              </span>
            </label>
          </div>
        </div>

        <div className="modal-footer p3d-foot">
          {product.model3d && <button className="btn btn-ghost" style={{ marginRight: 'auto', color: 'var(--red-light, #dc2626)' }} disabled={saving} onClick={() => save(true)}><Trash2 size={15} /> Remove</button>}
          <button className="btn btn-secondary" onClick={downloadSTL}><Download size={15} /> STL file</button>
          <button className="btn btn-secondary" onClick={close}>Cancel</button>
          <button className="btn btn-primary" disabled={saving} onClick={() => save(false)}>{saving ? 'Saving…' : 'Save 3D model'}</button>
        </div>
      </div>
    </div>
  );
}
