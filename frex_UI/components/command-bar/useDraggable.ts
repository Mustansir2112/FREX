/**
 * Hook providing pointer-drag capability with viewport clamping and sessionStorage persistence.
 */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type MouseEvent } from 'react';
import { S } from './styles.js';

type Position = { x: number; y: number } | null;

export function useDraggable() {
  const panelRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{ startX: number; startY: number; initX: number; initY: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [position, setPosition] = useState<Position>(() => {
    try {
      const saved = sessionStorage.getItem('frex_cmd_pos');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') {
          return parsed;
        }
      }
    } catch {}
    return null;
  });

  const updatePosition = (pos: Position) => {
    setPosition(pos);
    try {
      if (pos) {
        sessionStorage.setItem('frex_cmd_pos', JSON.stringify(pos));
      } else {
        sessionStorage.removeItem('frex_cmd_pos');
      }
    } catch {}
  };

  useEffect(() => {
    if (!position || !panelRef.current) return;
    const onResize = () => {
      if (!panelRef.current) return;
      const rect = panelRef.current.getBoundingClientRect();
      const margin = 10;
      const maxX = Math.max(margin, window.innerWidth - rect.width - margin);
      const maxY = Math.max(margin, window.innerHeight - rect.height - margin);
      setPosition((prev) => {
        if (!prev) return null;
        const clampedX = Math.min(Math.max(margin, prev.x), maxX);
        const clampedY = Math.min(Math.max(margin, prev.y), maxY);
        if (clampedX === prev.x && clampedY === prev.y) return prev;
        return { x: clampedX, y: clampedY };
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [position]);

  const onHeaderPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, textarea, a')) return;

    if (!panelRef.current) return;
    const rect = panelRef.current.getBoundingClientRect();
    dragStartRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      initX: rect.left,
      initY: rect.top,
    };
    setIsDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onHeaderPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || !panelRef.current) return;
    const dx = e.clientX - dragStartRef.current.startX;
    const dy = e.clientY - dragStartRef.current.startY;
    const newX = dragStartRef.current.initX + dx;
    const newY = dragStartRef.current.initY + dy;

    const rect = panelRef.current.getBoundingClientRect();
    const margin = 10;
    const maxX = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxY = Math.max(margin, window.innerHeight - rect.height - margin);

    const clampedX = Math.min(Math.max(margin, newX), maxX);
    const clampedY = Math.min(Math.max(margin, newY), maxY);

    updatePosition({ x: clampedX, y: clampedY });
  };

  const onHeaderPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (dragStartRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      dragStartRef.current = null;
      setIsDragging(false);
    }
  };

  const onHeaderDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, input, textarea, a')) return;
    updatePosition(null);
  };

  const panelStyle: CSSProperties = {
    ...S.panel,
    ...(position
      ? {
          left: `${position.x}px`,
          top: `${position.y}px`,
          bottom: 'auto',
          transform: 'none',
        }
      : {}),
    userSelect: isDragging ? 'none' : undefined,
  };

  const headerStyle: CSSProperties = {
    ...S.header,
    cursor: isDragging ? 'grabbing' : 'grab',
    userSelect: 'none',
    touchAction: 'none',
  };

  return {
    panelRef,
    isDragging,
    panelStyle,
    headerStyle,
    onHeaderPointerDown,
    onHeaderPointerMove,
    onHeaderPointerUp,
    onHeaderDoubleClick,
  };
}
