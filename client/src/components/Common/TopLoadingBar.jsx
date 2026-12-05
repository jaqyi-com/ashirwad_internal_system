import { useLoadingStore } from '../../store/loadingStore';

export default function TopLoadingBar() {
  const { progress, visible } = useLoadingStore();

  if (!visible && progress === 0) return null;

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        height: '2px',
        zIndex: 999999,
        pointerEvents: 'none',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          height: '100%',
          width: `${progress}%`,
          background: 'var(--accent)',
          boxShadow: '0 0 8px var(--accent-ring)',
          borderRadius: '0 2px 2px 0',
          transition: progress === 100 ? 'width 150ms ease-out, opacity 250ms ease-in' : 'width 200ms cubic-bezier(0.1, 0.5, 0.1, 1)',
          opacity: visible ? 1 : 0,
          position: 'relative',
        }}
      >
      </div>
    </div>
  );
}
