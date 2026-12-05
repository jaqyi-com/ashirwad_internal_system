import { useMemo, useRef, useState, useCallback } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { usePopoverPosition, useDismiss } from './popover';

/** Kebab "more actions" menu. items: [{ label, icon, onClick, danger?, hidden?, divider? }] */
export default function ActionMenu({ items, label = 'More actions', size = 'sm' }) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef(null);
  const popRef = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  const refs = useMemo(() => [anchorRef, popRef], []);
  useDismiss(open, close, refs);
  const pos = usePopoverPosition(anchorRef, open, { width: 210, align: 'end', maxHeight: 360 });

  const visible = items.filter((i) => !i.hidden);

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={`btn btn-ghost btn-icon ${size === 'sm' ? 'btn-sm' : ''} ${open ? 'is-open' : ''}`}
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
        aria-label={label}
        title={label}
      >
        <MoreHorizontal size={16} />
      </button>
      {open && pos && (
        <div
          ref={popRef}
          className="dropdown-menu"
          style={{ position: 'fixed', left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, right: 'auto', zIndex: 700 }}
          onClick={(e) => e.stopPropagation()}
          role="menu"
        >
          {visible.map((item, idx) => item.divider ? (
            <div key={`d-${idx}`} className="dropdown-sep" />
          ) : (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className={`dropdown-item ${item.danger ? 'danger' : ''}`}
              onClick={() => { close(); item.onClick(); }}
            >
              {item.icon && <item.icon size={15} />} {item.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
