import type { Anchor } from 'frex-shared';
import { anchorHint } from 'frex-shared';

type Props = {
  rect: DOMRect | null;
  anchor: Anchor | null;
  level: number;
};

const Z = 2147483646; // one below max, so a debug layer can still sit above

/**
 * The hover affordance: a dim layer, a bounding box, and a tag label.
 *
 * Everything here is pointer-events:none. If any of it were hit-testable,
 * document.elementFromPoint would return our overlay instead of the page
 * element underneath and the picker would only ever select itself.
 */
export function Overlay({ rect, anchor, level }: Props) {
  if (!rect || !anchor) {
    return <div style={dimStyle} aria-hidden />;
  }

  // Flip the label below the box when there is no room above it.
  const labelAbove = rect.top > 24;

  return (
    <>
      <div style={dimStyle} aria-hidden />
      <div
        style={{
          position: 'fixed',
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          border: '1px solid #3b82f6',
          background: 'rgba(59,130,246,0.14)',
          borderRadius: 2,
          pointerEvents: 'none',
          zIndex: Z,
          boxSizing: 'border-box',
          transition: 'left 60ms, top 60ms, width 60ms, height 60ms',
        }}
      >
        <span
          style={{
            position: 'absolute',
            left: 0,
            [labelAbove ? 'bottom' : 'top']: '100%',
            marginBottom: labelAbove ? 3 : 0,
            marginTop: labelAbove ? 0 : 3,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '2px 6px',
            borderRadius: 3,
            background: '#3b82f6',
            color: '#fff',
            font: '600 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace',
            whiteSpace: 'nowrap',
          }}
        >
          {anchor.tag}
          <span style={{ opacity: 0.75, fontWeight: 400 }}>{anchorHint(anchor)}</span>
          {level > 0 && (
            <span style={{ opacity: 0.75, fontWeight: 400 }}>↑{level}</span>
          )}
        </span>
      </div>
    </>
  );
}

const dimStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(15,23,42,0.18)',
  pointerEvents: 'none',
  zIndex: Z - 1,
};
