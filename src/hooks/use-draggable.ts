"use client";

import { useState, useCallback, useRef } from "react";

interface UseDraggableOptions {
  onDragStart?: () => void;
  onDragEnd?: () => void;
}

export function useDraggable(options: UseDraggableOptions = {}) {
  const [isDragging, setIsDragging] = useState(false);
  const dragStartPos = useRef<{ x: number; y: number } | null>(null);

  // Native HTML5 drag only. Touch handlers used to flag a drag on every tap (touchstart) and
  // never cleared it when the browser took the gesture over for scrolling (touchcancel, no
  // touchend), which left the calendar in a drag state. Where a touch browser supports native
  // drag (long press), the same dragstart/dragend events arrive here.
  const handleDragStart = useCallback(
    (e: React.DragEvent | React.MouseEvent) => {
      e.stopPropagation();
      setIsDragging(true);

      if ("dataTransfer" in e) {
        // Native drag event
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "");
      }

      dragStartPos.current = { x: e.clientX, y: e.clientY };

      options.onDragStart?.();
    },
    [options]
  );

  const handleDragEnd = useCallback(
    (e: React.DragEvent | React.MouseEvent) => {
      e.stopPropagation();
      setIsDragging(false);
      dragStartPos.current = null;
      options.onDragEnd?.();
    },
    [options]
  );

  const dragProps = {
    draggable: true,
    onDragStart: handleDragStart as (e: React.DragEvent) => void,
    onDragEnd: handleDragEnd as (e: React.DragEvent) => void,
  };

  return {
    isDragging,
    dragProps,
    // Ref zamiast snapshotu .current — odczyt refa w renderze łamie
    // react-hooks/refs, a snapshot i tak byłby nieaktualny między renderami.
    dragStartPosRef: dragStartPos,
  };
}
