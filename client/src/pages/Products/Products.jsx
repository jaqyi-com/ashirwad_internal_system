import { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react';
import api from '../../utils/api';
import { formatCurrency, formatNumber, getStockStatus, GST_SLABS, thumbUrl } from '../../utils/helpers';
import {
  Plus, Search, Edit2, Trash2, X, Package, Eye, ImagePlus, LayoutList, LayoutGrid,
  Download, MapPin, ChevronLeft, ChevronRight, Info, SearchX, Box,
} from 'lucide-react';
import toast from 'react-hot-toast';
import imageCompression from 'browser-image-compression';
import ProductDetailModal from './ProductDetailModal';
import Drawer from '../../components/Common/Drawer';
import Combobox from '../../components/Common/Combobox';
import ActionMenu from '../../components/Common/ActionMenu';
import { useDebounced } from '../../components/Common/popover';
import './Products.css';

// three.js is large: load the 3D screen only when it is opened.
const Product3DModal = lazy(() => import('./Product3DModal'));

const PAGE_SIZE = 24;
const UNITS = ['pcs', 'kg', 'g', 'litre', 'ml', 'meter', 'cm', 'box', 'set', 'pair', 'roll'];

const INITIAL_FORM = {
  name: '', partNumber: '', description: '', specifications: '',
  categoryId: '', company: '', supplierId: '', location: '',
  price: '', purchasePrice: '', gstPercent: '18',
  currentStock: '0', unit: 'pcs', coatingTypeId: '', barcode: '', hsnCode: '',
  customGst: '',
  showOnWebsite: false, publicName: '', publicDescription: '',
};

const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export default function Products() {
  const [products, setProducts]       = useState([]);
  const [total, setTotal]             = useState(0);
  const [loading, setLoading]         = useState(true);
  const [search, setSearch]           = useState(() => new URLSearchParams(window.location.search).get('search') || '');
  const debouncedSearch               = useDebounced(search, 280);
  const [filterCategory, setFilterCategory] = useState('');
  const [page, setPage]               = useState(1);
  const [view, setView]               = useState(() => localStorage.getItem('products-view') || 'table');

  const [categories, setCategories]   = useState([]);
  const [suppliers, setSuppliers]     = useState([]);
  const [coatings, setCoatings]       = useState([]);

  const [showForm, setShowForm]       = useState(false);
  const [editProduct, setEditProduct] = useState(null);
  const [detailProduct, setDetailProduct] = useState(null);
  const [form, setForm]               = useState(INITIAL_FORM);
  const [useCustomGst, setUseCustomGst] = useState(false);
  const [saving, setSaving]           = useState(false);
  const [exporting, setExporting]     = useState(false);

  // Image state — new files + indices of existing images to remove
  const [removedProductIdxs, setRemovedProductIdxs] = useState(new Set());
  const [removedDesignIdxs,  setRemovedDesignIdxs]  = useState(new Set());
  const [newProductFiles, setNewProductFiles] = useState([]);
  const [newDesignFiles,  setNewDesignFiles]  = useState([]);
  const productImgRef = useRef();
  const designImgRef  = useRef();

  const setField = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  // ─── Data ────────────────────────────────────
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = { search: debouncedSearch, page, limit: PAGE_SIZE };
      if (filterCategory) params.categoryId = filterCategory;
      const { data } = await api.get('/products', { params });
      setProducts(data.products);
      setTotal(data.total);
    } catch (e) { console.error(e); }
    finally { setLoading(false); }
  }, [debouncedSearch, page, filterCategory]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); }, [debouncedSearch, filterCategory]);
  useEffect(() => {
    Promise.all([api.get('/categories'), api.get('/suppliers'), api.get('/coatings')])
      .then(([c, s, co]) => { setCategories(c.data); setSuppliers(s.data); setCoatings(co.data); })
      .catch(() => {});
  }, []);

  const changeView = (v) => { setView(v); localStorage.setItem('products-view', v); };

  const categoryOptions = useMemo(() => categories.map((c) => ({ value: c.id, label: c.name })), [categories]);
  const supplierOptions = useMemo(() => suppliers.map((s) => ({ value: s.id, label: s.name, sub: s.phone || s.city || '' })), [suppliers]);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // ─── Form open/close ─────────────────────────
  const resetImageState = () => {
    setRemovedProductIdxs(new Set());
    setRemovedDesignIdxs(new Set());
    setNewProductFiles([]);
    setNewDesignFiles([]);
  };

  const openAdd = () => {
    setEditProduct(null);
    setForm(INITIAL_FORM);
    setUseCustomGst(false);
    resetImageState();
    setShowForm(true);
  };

  const openEdit = (p) => {
    setEditProduct(p);
    const isCustomGst = !GST_SLABS.find((s) => s.value === parseFloat(p.gstPercent));
    setUseCustomGst(isCustomGst);
    setForm({
      name: p.name || '', partNumber: p.partNumber || '', description: p.description || '',
      specifications: p.specifications || '', categoryId: p.categoryId || '', company: p.company || '',
      supplierId: p.supplierId || '', location: p.location || '',
      price: String(p.price ?? ''), purchasePrice: String(p.purchasePrice ?? ''),
      gstPercent: String(p.gstPercent ?? '18'), currentStock: String(p.currentStock ?? '0'),
      unit: p.unit || 'pcs', coatingTypeId: p.coatingTypeId || '', barcode: p.barcode || '',
      hsnCode: p.hsnCode || '', customGst: isCustomGst ? String(p.gstPercent) : '',
      showOnWebsite: !!p.showOnWebsite, publicName: p.publicName || '', publicDescription: p.publicDescription || '',
    });
    resetImageState();
    setShowForm(true);
  };

  // ─── Images ──────────────────────────────────
  const addFiles = async (e, type) => {
    const files = Array.from(e.target.files);
    e.target.value = '';
    if (!files.length) return;
    toast.loading('Optimizing images…', { id: 'compress' });
    let items;
    try {
      items = await Promise.all(files.map(async (f) => {
        const file = await imageCompression(f, { maxSizeMB: 0.2, maxWidthOrHeight: 800, useWebWorker: true });
        return { file, preview: URL.createObjectURL(file) };
      }));
      toast.success('Images ready', { id: 'compress' });
    } catch {
      items = files.map((f) => ({ file: f, preview: URL.createObjectURL(f) }));
      toast.error('Some images could not be compressed', { id: 'compress' });
    }
    if (type === 'product') setNewProductFiles((prev) => [...prev, ...items]);
    else setNewDesignFiles((prev) => [...prev, ...items]);
  };

  const removeExistingImg = (idx, type) => {
    if (type === 'product') setRemovedProductIdxs((prev) => new Set([...prev, idx]));
    else setRemovedDesignIdxs((prev) => new Set([...prev, idx]));
  };
  const removeNewImg = (idx, type) => {
    if (type === 'product') setNewProductFiles((prev) => prev.filter((_, i) => i !== idx));
    else setNewDesignFiles((prev) => prev.filter((_, i) => i !== idx));
  };
  const totalProductImgs = (editProduct?.productImages || []).filter((_, i) => !removedProductIdxs.has(i)).length + newProductFiles.length;
  const totalDesignImgs  = (editProduct?.designImages  || []).filter((_, i) => !removedDesignIdxs.has(i)).length + newDesignFiles.length;

  // ─── Save ────────────────────────────────────
  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) { toast.error('Product name is required'); return; }
    if (form.showOnWebsite && !form.publicName.trim()) { toast.error('Add a public name before showing this product on the website'); return; }
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        partNumber: form.partNumber || null,
        description: form.description || null,
        specifications: form.specifications || null,
        categoryId: form.categoryId || null,
        company: form.company || null,
        supplierId: form.supplierId || null,
        location: form.location || null,
        price: form.price || 0,
        purchasePrice: form.purchasePrice || 0,
        gstPercent: useCustomGst ? form.customGst : form.gstPercent,
        currentStock: form.currentStock,
        unit: form.unit,
        coatingTypeId: form.coatingTypeId || null,
        barcode: form.barcode || null,
        hsnCode: form.hsnCode || null,
        showOnWebsite: form.showOnWebsite,
        publicName: form.publicName.trim() || null,
        publicDescription: form.publicDescription.trim() || null,
      };
      const { data: saved } = editProduct
        ? await api.put(`/products/${editProduct.id}`, payload)
        : await api.post('/products', payload);

      if (removedProductIdxs.size || removedDesignIdxs.size || newProductFiles.length || newDesignFiles.length) {
        const fd = new FormData();
        fd.append('removeProductImageIndices', JSON.stringify([...removedProductIdxs]));
        fd.append('removeDesignImageIndices', JSON.stringify([...removedDesignIdxs]));
        newProductFiles.forEach(({ file }) => fd.append('productImages', file));
        newDesignFiles.forEach(({ file }) => fd.append('designImages', file));
        await api.post(`/products/${saved.id}/images`, fd);
      }

      toast.success(editProduct ? 'Product updated' : 'Product added');
      setShowForm(false);
      load();
    } catch (err) {
      toast.error(err.response?.data?.error || err.message || 'Could not save product');
    } finally { setSaving(false); }
  };

  const handleDelete = async (p) => {
    if (!confirm(`Delete “${p.name}”? It will be removed from the catalog.`)) return;
    try { await api.delete(`/products/${p.id}`); toast.success('Product deleted'); load(); }
    catch (err) { toast.error(err.response?.data?.error || 'Could not delete product'); }
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const params = { search: debouncedSearch, limit: 2000 };
      if (filterCategory) params.categoryId = filterCategory;
      const { data } = await api.get('/products', { params });
      const header = ['Name', 'Part No', 'Brand', 'Category', 'Supplier', 'Location', 'Unit', 'HSN', 'Selling Price', 'Purchase Price', 'GST %', 'Stock', 'Status'];
      const rows = data.products.map((p) => [
        p.name, p.partNumber, p.company, p.category?.name, p.supplier?.name, p.location, p.unit, p.hsnCode,
        p.price, p.purchasePrice, p.gstPercent, p.currentStock, getStockStatus(p.currentStock, p.minStock).label,
      ]);
      const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
      const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `products-${new Date().toISOString().slice(0, 10)}.csv` });
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${data.products.length} products`);
    } catch { toast.error('Export failed'); }
    finally { setExporting(false); }
  };

  const margin = (() => {
    const sp = parseFloat(form.price); const pp = parseFloat(form.purchasePrice);
    if (!(sp > 0) || !(pp > 0)) return null;
    return { amount: sp - pp, pct: ((sp - pp) / sp) * 100 };
  })();

  const [modelProduct, setModelProduct] = useState(null);
  const onModelSaved = (next) => setProducts((list) => list.map((x) => (x.id === next.id ? { ...x, ...next } : x)));

  const rowActions = (p) => [
    { label: 'View details', icon: Eye, onClick: () => setDetailProduct(p) },
    { label: 'Edit product', icon: Edit2, onClick: () => openEdit(p) },
    { label: p.model3d ? '3D model ✓' : '3D model', icon: Box, onClick: () => setModelProduct(p) },
    { divider: true },
    { label: 'Delete', icon: Trash2, danger: true, onClick: () => handleDelete(p) },
  ];

  const hasFilters = !!(debouncedSearch || filterCategory);

  // ─── Render ──────────────────────────────────
  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Products</h1>
          <p>{loading && !products.length ? 'Loading catalog…' : `${formatNumber(total)} ${hasFilters ? 'matching' : 'active'} product${total === 1 ? '' : 's'}`}</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-secondary" onClick={exportCsv} disabled={exporting || !total}>
            <Download size={15} /> <span className="hide-mobile">{exporting ? 'Exporting…' : 'Export'}</span>
          </button>
          <button className="btn btn-primary" onClick={openAdd}><Plus size={16} /> Add product</button>
        </div>
      </div>

      <div className="toolbar">
        <div className="search-bar" style={{ flex: 1, minWidth: 220 }}>
          <Search size={16} />
          <input placeholder="Search by name, part number or brand…" value={search} onChange={(e) => setSearch(e.target.value)} />
          {search && <button className="icon-btn" style={{ width: 24, height: 24 }} onClick={() => setSearch('')} aria-label="Clear search"><X size={14} /></button>}
        </div>
        <div className="products-filter">
          <Combobox value={filterCategory} onChange={setFilterCategory} options={categoryOptions}
            placeholder="All categories" searchPlaceholder="Find a category…" clearable />
        </div>
        <div className="segmented icon-only hide-mobile" role="group" aria-label="View">
          <button className={view === 'table' ? 'active' : ''} onClick={() => changeView('table')} title="List view" aria-label="List view"><LayoutList size={16} /></button>
          <button className={view === 'grid' ? 'active' : ''} onClick={() => changeView('grid')} title="Grid view" aria-label="Grid view"><LayoutGrid size={16} /></button>
        </div>
      </div>

      {loading && !products.length ? (
        <ProductsSkeleton view={view} />
      ) : products.length === 0 ? (
        <div className="card empty-state">
          {hasFilters ? <SearchX size={40} /> : <Package size={40} />}
          <h3>{hasFilters ? 'No products match your filters' : 'No products yet'}</h3>
          <p>{hasFilters ? 'Try a different search or clear the category filter.' : 'Add your first product to start tracking stock.'}</p>
          {hasFilters
            ? <button className="btn btn-secondary" onClick={() => { setSearch(''); setFilterCategory(''); }}>Clear filters</button>
            : <button className="btn btn-primary" onClick={openAdd}><Plus size={16} /> Add product</button>}
        </div>
      ) : view === 'grid' ? (
        <>
          <div className={`prod-grid ${loading ? 'is-loading' : ''}`}>
            {products.map((p) => <ProductCard key={p.id} p={p} onOpen={() => setDetailProduct(p)} actions={rowActions(p)} />)}
          </div>
          <Pager page={page} totalPages={totalPages} total={total} onPage={setPage} standalone />
        </>
      ) : (
        <div className={`table-wrapper ${loading ? 'is-loading' : ''}`}>
          <table className="prod-table">
            <thead>
              <tr>
                <th>Product</th>
                <th>Category</th>
                <th className="num">Stock</th>
                <th className="hide-mobile hide-tablet">Location</th>
                <th className="hide-mobile num">Price</th>
                <th className="hide-mobile">Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {products.map((p) => {
                const status = getStockStatus(p.currentStock, p.minStock);
                const thumb = p.productImages?.[0] || p.designImages?.[0];
                return (
                  <tr key={p.id} className="product-row" onClick={() => setDetailProduct(p)}>
                    <td>
                      <div className="prod-cell">
                        {thumb ? <img src={thumbUrl(thumb, 96)} alt="" className="product-thumb" loading="lazy" decoding="async" /> : <div className="product-thumb-placeholder"><Package size={16} /></div>}
                        <div style={{ minWidth: 0 }}>
                          <div className="prod-name truncate">{p.name}</div>
                          <div className="prod-meta">
                            {p.partNumber && <span className="mono">{p.partNumber}</span>}
                            {p.partNumber && p.company && <span className="dot-sep" />}
                            {p.company && <span>{p.company}</span>}
                            {p.coatingType && <span className="badge badge-gray" style={{ height: 18, fontSize: 10.5 }}>{p.coatingType.name}</span>}
                            {p.showOnWebsite && <span className="badge badge-green" style={{ height: 18, fontSize: 10.5 }} title={`On website as “${p.publicName}”`}>Website</span>}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="hide-desktop" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{formatCurrency(p.price)}</span>
                      <span className="hide-desktop prod-mobile-sep">·</span>
                      {p.category ? <span className="prod-cat">{p.category.name}</span> : <span className="text-muted">—</span>}
                    </td>
                    <td className="num">
                      <div className="stock-cell">
                        <span className={`stock-dot ${status.className}`} />
                        <span className="stock-qty">{formatNumber(p.currentStock)}</span>
                        <span className="stock-unit">{p.unit}</span>
                      </div>
                    </td>
                    <td className="hide-mobile hide-tablet">
                      {p.location ? <span className="prod-loc"><MapPin size={13} /> {p.location}</span> : <span className="text-muted">—</span>}
                    </td>
                    <td className="hide-mobile num">
                      <div style={{ fontWeight: 600 }}>{formatCurrency(p.price)}</div>
                      <div className="prod-gst">+{parseFloat(p.gstPercent)}% GST</div>
                    </td>
                    <td className="hide-mobile"><span className={`badge badge-dot ${status.className}`}>{status.label}</span></td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div className="row-actions">
                        <button className="btn btn-ghost btn-sm btn-icon hide-mobile" onClick={() => openEdit(p)} title="Edit"><Edit2 size={15} /></button>
                        <ActionMenu items={rowActions(p)} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <Pager page={page} totalPages={totalPages} total={total} onPage={setPage} />
        </div>
      )}

      {modelProduct && (
        <Suspense fallback={<div className="modal-overlay"><div className="spinner" /></div>}>
          <Product3DModal product={modelProduct} onClose={() => setModelProduct(null)} onSaved={onModelSaved} />
        </Suspense>
      )}

      {detailProduct && (
        <ProductDetailModal product={detailProduct} onClose={() => setDetailProduct(null)} onEdit={(p) => { setDetailProduct(null); openEdit(p); }} />
      )}

      {/* ─── Add / Edit drawer ─── */}
      <Drawer
        open={showForm}
        onClose={() => !saving && setShowForm(false)}
        title={editProduct ? 'Edit product' : 'Add product'}
        subtitle={editProduct ? editProduct.name : 'Add a new item to your catalog'}
        width={640}
        closeOnOverlay={false}
        footer={(
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setShowForm(false)} disabled={saving}>Cancel</button>
            <button type="submit" form="product-form" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : editProduct ? 'Save changes' : 'Add product'}
            </button>
          </>
        )}
      >
        <form id="product-form" onSubmit={handleSubmit}>
          <section className="form-section">
            <div className="form-section-head"><div className="form-section-title">Basics</div></div>
            <div className="form-grid">
              <div className="form-group span-2">
                <label className="form-label" htmlFor="p-name">Product name <span>*</span></label>
                <input id="p-name" className="form-input" value={form.name} onChange={(e) => setField('name', e.target.value)} placeholder="e.g. Hinge 4&quot; Stainless Steel" required autoFocus />
              </div>
              <div className="form-group">
                <label className="form-label">Category</label>
                <Combobox value={form.categoryId} onChange={(v) => setField('categoryId', v)} options={categoryOptions} placeholder="Select category" clearable />
              </div>
              <div className="form-group">
                <label className="form-label">Supplier</label>
                <Combobox value={form.supplierId} onChange={(v) => setField('supplierId', v)} options={supplierOptions} placeholder="Select supplier" clearable />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="p-brand">Brand / company</label>
                <input id="p-brand" className="form-input" value={form.company} onChange={(e) => setField('company', e.target.value)} placeholder="e.g. Godrej" />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="p-loc">Shelf location</label>
                <input id="p-loc" className="form-input" value={form.location} onChange={(e) => setField('location', e.target.value)} placeholder="e.g. Rack A-12" />
              </div>
            </div>
          </section>

          <section className="form-section">
            <div className="form-section-head">
              <div className="form-section-title">Pricing & stock</div>
              {margin && (
                <span className={`badge ${margin.amount >= 0 ? 'badge-green' : 'badge-red'}`}>
                  {margin.amount >= 0 ? 'Margin' : 'Loss'} {formatCurrency(Math.abs(margin.amount))} · {margin.pct.toFixed(1)}%
                </span>
              )}
            </div>
            <div className="form-grid">
              <div className="form-group">
                <label className="form-label" htmlFor="p-price">Selling price</label>
                <div className="input-affix"><span className="affix">₹</span>
                  <input id="p-price" type="number" min="0" step="0.01" inputMode="decimal" className="form-input" value={form.price} onChange={(e) => setField('price', e.target.value)} placeholder="0.00" />
                </div>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="p-cost">Purchase price</label>
                <div className="input-affix"><span className="affix">₹</span>
                  <input id="p-cost" type="number" min="0" step="0.01" inputMode="decimal" className="form-input" value={form.purchasePrice} onChange={(e) => setField('purchasePrice', e.target.value)} placeholder="0.00" />
                </div>
                <span className="form-hint">Used for inventory valuation</span>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="p-gst">GST</label>
                <select id="p-gst" className="form-select" value={useCustomGst ? 'custom' : form.gstPercent}
                  onChange={(e) => {
                    if (e.target.value === 'custom') setUseCustomGst(true);
                    else { setUseCustomGst(false); setField('gstPercent', e.target.value); }
                  }}>
                  {GST_SLABS.map((s) => <option key={s.value} value={String(s.value)}>{s.label}</option>)}
                  <option value="custom">Custom rate…</option>
                </select>
                {useCustomGst && (
                  <input type="number" min="0" max="100" step="0.1" className="form-input" style={{ marginTop: 6 }} placeholder="GST %" value={form.customGst} onChange={(e) => setField('customGst', e.target.value)} />
                )}
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="p-stock">{editProduct ? 'Current stock' : 'Opening stock'}</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input id="p-stock" type="number" min="0" inputMode="numeric" className="form-input" value={form.currentStock} onChange={(e) => setField('currentStock', e.target.value)} />
                  <select className="form-select" style={{ width: 110 }} value={form.unit} onChange={(e) => setField('unit', e.target.value)} aria-label="Unit">
                    {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
                {editProduct && (
                  <span className="form-hint" style={{ display: 'flex', gap: 5, alignItems: 'flex-start' }}>
                    <Info size={13} style={{ flexShrink: 0, marginTop: 2 }} /> For corrections with a reason, use Stock Adjustments.
                  </span>
                )}
              </div>
            </div>
          </section>

          <section className="form-section">
            <div className="form-section-head"><div className="form-section-title">Identification</div></div>
            <div className="form-grid-3">
              <div className="form-group">
                <label className="form-label" htmlFor="p-pn">Part number</label>
                <input id="p-pn" className="form-input mono" value={form.partNumber} onChange={(e) => setField('partNumber', e.target.value)} placeholder="HG-SS-4" />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="p-hsn">HSN code</label>
                <input id="p-hsn" className="form-input mono" value={form.hsnCode} onChange={(e) => setField('hsnCode', e.target.value)} placeholder="8302" />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="p-bc">Barcode</label>
                <input id="p-bc" className="form-input mono" value={form.barcode} onChange={(e) => setField('barcode', e.target.value)} placeholder="Scan or type" />
              </div>
            </div>
            {coatings.length > 0 && (
              <div className="form-group" style={{ marginTop: 14 }}>
                <label className="form-label">Coating</label>
                <div className="chip-row">
                  <button type="button" className={`chip ${!form.coatingTypeId ? 'active' : ''}`} onClick={() => setField('coatingTypeId', '')}>None</button>
                  {coatings.map((c) => (
                    <button key={c.id} type="button" className={`chip ${form.coatingTypeId === c.id ? 'active' : ''}`} onClick={() => setField('coatingTypeId', c.id)}>{c.name}</button>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="form-section">
            <div className="form-section-head">
              <div className="form-section-title">Photos</div>
              <div className="form-section-desc">Up to 10 each · auto-compressed</div>
            </div>
            <ImageUploadGrid label="Product photos" existingImgs={editProduct?.productImages || []} removedIdxs={removedProductIdxs}
              newFiles={newProductFiles} onRemoveExisting={(i) => removeExistingImg(i, 'product')} onRemoveNew={(i) => removeNewImg(i, 'product')}
              onAdd={() => productImgRef.current.click()} total={totalProductImgs} />
            <input ref={productImgRef} type="file" accept="image/*" multiple hidden onChange={(e) => addFiles(e, 'product')} />
            <div style={{ marginTop: 16 }}>
              <ImageUploadGrid label="Design drawings" existingImgs={editProduct?.designImages || []} removedIdxs={removedDesignIdxs}
                newFiles={newDesignFiles} onRemoveExisting={(i) => removeExistingImg(i, 'design')} onRemoveNew={(i) => removeNewImg(i, 'design')}
                onAdd={() => designImgRef.current.click()} total={totalDesignImgs} />
              <input ref={designImgRef} type="file" accept="image/*" multiple hidden onChange={(e) => addFiles(e, 'design')} />
            </div>
          </section>

          <section className="form-section">
            <div className="form-section-head"><div className="form-section-title">Details</div></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="form-group">
                <label className="form-label" htmlFor="p-spec">Specifications</label>
                <textarea id="p-spec" className="form-textarea" rows={3} value={form.specifications} onChange={(e) => setField('specifications', e.target.value)} placeholder="Dimensions, material, finish…" />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="p-desc">Description</label>
                <textarea id="p-desc" className="form-textarea" rows={3} value={form.description} onChange={(e) => setField('description', e.target.value)} placeholder="Short description for staff and customers" />
              </div>
            </div>
          </section>

          <section className="form-section">
            <div className="form-section-head"><div className="form-section-title">Public website</div></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <label className="inv-check" style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 500 }}>
                <input type="checkbox" checked={form.showOnWebsite} onChange={(e) => setField('showOnWebsite', e.target.checked)} />
                Show this product on ashirwadenterprises.site
              </label>
              <span className="form-hint">
                Visitors see only the public name, public description, category, coating and product photos. Never the internal name, part number, drawings, price, stock or supplier. Don’t put customer names or customer part numbers in the public name.
              </span>
              <div className="form-group">
                <label className="form-label" htmlFor="p-pubname">Public name {form.showOnWebsite && <span>*</span>}</label>
                <input id="p-pubname" className="form-input" value={form.publicName} onChange={(e) => setField('publicName', e.target.value)} placeholder="e.g. U-Bracket 56×43×0.8 mm" required={form.showOnWebsite} maxLength={200} />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="p-pubdesc">Public description</label>
                <textarea id="p-pubdesc" className="form-textarea" rows={3} value={form.publicDescription} onChange={(e) => setField('publicDescription', e.target.value)} placeholder="Material, thickness, finish, typical use — what a buyer needs to know" maxLength={4000} />
              </div>
            </div>
          </section>
        </form>
      </Drawer>
    </div>
  );
}

// ─── Pieces ───────────────────────────────────────────────

function ProductCard({ p, onOpen, actions }) {
  const status = getStockStatus(p.currentStock, p.minStock);
  const thumb = p.productImages?.[0] || p.designImages?.[0];
  return (
    <div className="prod-card" onClick={onOpen} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpen()}>
      <div className="prod-card-media">
        {thumb ? <img src={thumbUrl(thumb, 480)} alt="" loading="lazy" decoding="async" /> : <Package size={30} />}
        <span className={`badge badge-dot ${status.className} prod-card-status`}>{status.label}</span>
      </div>
      <div className="prod-card-body">
        <div className="prod-card-top">
          <div style={{ minWidth: 0 }}>
            <div className="prod-name truncate">{p.name}</div>
            <div className="prod-meta truncate">{[p.partNumber, p.company].filter(Boolean).join(' · ') || p.category?.name || '—'}</div>
          </div>
          <div onClick={(e) => e.stopPropagation()}><ActionMenu items={actions} /></div>
        </div>
        <div className="prod-card-foot">
          <div>
            <div className="prod-card-price">{formatCurrency(p.price)}</div>
            <div className="prod-gst">+{parseFloat(p.gstPercent)}% GST</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="prod-card-stock">{formatNumber(p.currentStock)} <span>{p.unit}</span></div>
            {p.location && <div className="prod-gst">{p.location}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

function Pager({ page, totalPages, total, onPage, standalone }) {
  if (total <= PAGE_SIZE) return null;
  const from = (page - 1) * PAGE_SIZE + 1;
  const to = Math.min(page * PAGE_SIZE, total);
  return (
    <div className="pager" style={standalone ? { borderTop: 'none', padding: '16px 0 0' } : undefined}>
      <span>Showing <strong style={{ color: 'var(--text-primary)' }}>{from}–{to}</strong> of {formatNumber(total)}</span>
      <div className="pager-buttons">
        <button className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={15} /> Prev</button>
        <button className="btn btn-secondary btn-sm" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>Next <ChevronRight size={15} /></button>
      </div>
    </div>
  );
}

function ProductsSkeleton({ view }) {
  if (view === 'grid') {
    return (
      <div className="prod-grid">
        {[...Array(8)].map((_, i) => (
          <div key={i} className="prod-card"><div className="skeleton" style={{ aspectRatio: '4/3', borderRadius: 0 }} />
            <div style={{ padding: 14 }}><div className="skeleton" style={{ height: 14, width: '70%', marginBottom: 8 }} /><div className="skeleton" style={{ height: 12, width: '40%' }} /></div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="table-wrapper">
      {[...Array(8)].map((_, i) => (
        <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '14px 16px', borderTop: i ? '1px solid var(--border)' : 'none' }}>
          <div className="skeleton" style={{ width: 40, height: 40, borderRadius: 9 }} />
          <div style={{ flex: 1 }}><div className="skeleton" style={{ height: 13, width: '35%', marginBottom: 7 }} /><div className="skeleton" style={{ height: 11, width: '20%' }} /></div>
          <div className="skeleton hide-mobile" style={{ height: 13, width: 80 }} />
          <div className="skeleton" style={{ height: 13, width: 50 }} />
        </div>
      ))}
    </div>
  );
}

function ImageUploadGrid({ label, existingImgs, removedIdxs, newFiles, onRemoveExisting, onRemoveNew, onAdd, total }) {
  return (
    <div className="form-group">
      <label className="form-label">{label} <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>· {total}/10</span></label>
      <div className="multi-image-grid">
        {existingImgs.map((src, i) => !removedIdxs.has(i) && (
          <div key={`e-${i}`} className="multi-image-item">
            <img src={thumbUrl(src, 160)} alt="" loading="lazy" />
            <button type="button" className="multi-image-remove" onClick={() => onRemoveExisting(i)} aria-label="Remove image"><X size={11} /></button>
          </div>
        ))}
        {newFiles.map(({ preview }, i) => (
          <div key={`n-${i}`} className="multi-image-item new">
            <img src={preview} alt="" />
            <button type="button" className="multi-image-remove" onClick={() => onRemoveNew(i)} aria-label="Remove image"><X size={11} /></button>
            <div className="multi-image-new-badge">NEW</div>
          </div>
        ))}
        {total < 10 && (
          <button type="button" className="multi-image-add" onClick={onAdd}>
            <ImagePlus size={20} /><span>Add</span>
          </button>
        )}
      </div>
    </div>
  );
}
