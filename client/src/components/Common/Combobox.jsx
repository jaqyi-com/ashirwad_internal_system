import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { ChevronsUpDown, Check, Search, X } from 'lucide-react';
import { usePopoverPosition, useDismiss } from './popover';

/**
 * Searchable select.
 * options: [{ value, label, sub?, meta?, keywords?, disabled? }]
 */
export default function Combobox({
  value, onChange, options, placeholder = 'Select…', searchPlaceholder = 'Search…',
  emptyText = 'No matches', clearable = false, invalid = false, autoOpen = false, id,
}) {
  const [open, setOpen] = useState(autoOpen);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const anchorRef = useRef(null);
  const popRef = useRef(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const close = useCallback(() => { setOpen(false); setQuery(''); }, []);
  const refs = useMemo(() => [anchorRef, popRef], []);
  useDismiss(open, close, refs);
  const pos = usePopoverPosition(anchorRef, open, { width: 'anchor', maxHeight: 340 });

  const selected = options.find((o) => o.value === value);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options.slice(0, 200);
    const terms = q.split(/\s+/);
    return options
      .filter((o) => {
        const hay = `${o.label} ${o.sub || ''} ${o.keywords || ''}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .slice(0, 200);
  }, [options, query]);

  useEffect(() => { setActive(0); }, [query, open]);
  useEffect(() => { if (open) setTimeout(() => inputRef.current?.focus(), 0); }, [open]);
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const choose = (o) => {
    if (!o || o.disabled) return;
    onChange(o.value);
    close();
    anchorRef.current?.focus();
  };

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, filtered.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(filtered[active]); }
    else if (e.key === 'Tab') close();
  };

  return (
    <>
      <button
        id={id}
        type="button"
        ref={anchorRef}
        className={`combo-trigger ${open ? 'open' : ''} ${invalid ? 'invalid' : ''}`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setOpen(true); } }}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className={`combo-value ${selected ? '' : 'placeholder'}`}>
          {selected ? (
            <>
              <span className="truncate">{selected.label}</span>
              {selected.sub && <span className="combo-value-sub truncate">{selected.sub}</span>}
            </>
          ) : placeholder}
        </span>
        {clearable && selected ? (
          <span
            role="button"
            tabIndex={-1}
            className="combo-clear"
            onClick={(e) => { e.stopPropagation(); onChange(''); }}
            aria-label="Clear"
          ><X size={14} /></span>
        ) : <ChevronsUpDown size={15} className="combo-chevron" />}
      </button>

      {open && pos && (
        <div ref={popRef} className="combo-pop" style={{ position: 'fixed', left: pos.left, width: Math.max(pos.width, 280), top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight }}>
          <div className="combo-search">
            <Search size={15} />
            <input ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKeyDown} placeholder={searchPlaceholder} />
          </div>
          <div className="combo-list" ref={listRef} role="listbox">
            {filtered.length === 0 ? (
              <div className="combo-empty">{emptyText}</div>
            ) : filtered.map((o, i) => (
              <div
                key={o.value || `__${i}`}
                role="option"
                aria-selected={o.value === value}
                data-active={i === active}
                className={`combo-option ${i === active ? 'active' : ''} ${o.disabled ? 'disabled' : ''}`}
                onMouseMove={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(o)}
              >
                <div className="combo-option-main">
                  <div className="truncate combo-option-label">{o.label}</div>
                  {o.sub && <div className="truncate combo-option-sub">{o.sub}</div>}
                </div>
                {o.meta && <div className="combo-option-meta">{o.meta}</div>}
                {o.value === value && <Check size={15} className="combo-check" />}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
