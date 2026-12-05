import { useEffect, useLayoutEffect, useState } from 'react';

/**
 * Position a fixed popover next to an anchor element, flipping above it when
 * there isn't room below. Fixed positioning means scroll containers (drawers,
 * tables) never clip the popover.
 */
export function usePopoverPosition(anchorRef, open, { width, align = 'start', maxHeight = 320, gap = 6 } = {}) {
  const [pos, setPos] = useState(null);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return undefined;
    const update = () => {
      const r = anchorRef.current?.getBoundingClientRect();
      if (!r) return;
      const w = width === 'anchor' ? r.width : (width || r.width);
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const spaceBelow = vh - r.bottom - gap - 8;
      const spaceAbove = r.top - gap - 8;
      const placeAbove = spaceBelow < Math.min(maxHeight, 220) && spaceAbove > spaceBelow;
      let left = align === 'end' ? r.right - w : r.left;
      left = Math.max(8, Math.min(left, vw - w - 8));
      setPos({
        left,
        width: w,
        maxHeight: Math.max(160, Math.min(maxHeight, placeAbove ? spaceAbove : spaceBelow)),
        ...(placeAbove ? { bottom: vh - r.top + gap } : { top: r.bottom + gap }),
      });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, anchorRef, width, align, maxHeight, gap]);

  return pos;
}

/** Close on outside click / Escape. */
export function useDismiss(open, onClose, refs) {
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (refs.some((r) => r.current && r.current.contains(e.target))) return;
      onClose();
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, onClose, refs]);
}

export function useDebounced(value, delay = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return v;
}
