/**
 * Self-contained accessible UI primitives for `dsh-sidebar-enhance`.
 * Uses DSH `--dsw-alias-*` theme tokens and avoids runtime imports from
 * `@deepseek-ai/dsh-client-ui-primitives` per DSH plugin stability guidelines.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { createPortal } from "react-dom";

export function ShortcutKeys({ keys }: { readonly keys: readonly string[] }) {
  if (keys.length === 0) return null;
  return (
    <span className="dse-shortcuts" aria-hidden="true">
      {keys.map((key, index) => (
        <kbd key={`${key}-${index}`} className="dse-kbd">
          {key}
        </kbd>
      ))}
    </span>
  );
}

interface TooltipProps {
  readonly label: string;
  readonly shortcutKeys?: readonly string[] | undefined;
  readonly side?: "right" | "bottom" | undefined;
  readonly delayMs?: number | undefined;
  readonly disabled?: boolean | undefined;
  readonly children: ReactNode;
}

export function Tooltip({
  label,
  shortcutKeys,
  side = "right",
  delayMs = 400,
  disabled = false,
  children,
}: TooltipProps) {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hide = useCallback(() => {
    clearTimer();
    setCoords(null);
  }, [clearTimer]);

  const show = useCallback(() => {
    if (disabled || !label) return;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      const el = triggerRef.current;
      if (el === null) return;
      const rect = el.getBoundingClientRect();
      if (side === "bottom") {
        setCoords({
          top: Math.round(rect.bottom + 8),
          left: Math.round(rect.left + rect.width / 2),
        });
      } else {
        setCoords({
          top: Math.round(rect.top + rect.height / 2),
          left: Math.round(rect.right + 10),
        });
      }
    }, delayMs);
  }, [clearTimer, delayMs, disabled, label, side]);

  useEffect(
    () => () => {
      clearTimer();
    },
    [clearTimer],
  );
  useEffect(() => {
    if (disabled) hide();
  }, [disabled, hide]);

  const portalTarget = typeof document !== "undefined" ? document.body : null;

  return (
    <span
      ref={triggerRef}
      className="dse-tooltip-wrap"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onPointerDown={hide}
    >
      {children}
      {coords !== null &&
        portalTarget !== null &&
        createPortal(
          <span
            role="tooltip"
            className={`dse-tooltip dse-tooltip-${side}`}
            style={{ top: coords.top, left: coords.left }}
          >
            <span className="dse-tooltip-text">{label}</span>
            {shortcutKeys !== undefined && shortcutKeys.length > 0 && (
              <ShortcutKeys keys={shortcutKeys} />
            )}
          </span>,
          portalTarget,
        )}
    </span>
  );
}

interface PopoverMenuProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly anchor: ReactNode;
  readonly children: ReactNode;
}

export function PopoverMenu({ open, onClose, anchor, children }: PopoverMenuProps) {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [style, setStyle] = useState<CSSProperties | null>(null);

  useLayoutEffect(() => {
    if (!open || anchorRef.current === null) {
      setStyle(null);
      return;
    }
    const rect = anchorRef.current.getBoundingClientRect();
    const viewportHeight = window.innerHeight || 800;
    const maxTop = Math.max(12, viewportHeight - 260);
    setStyle({
      position: "fixed",
      left: Math.round(rect.right + 8),
      top: Math.round(Math.min(rect.top, maxTop)),
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target === null) return;
      if (anchorRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose]);

  const portalTarget = typeof document !== "undefined" ? document.body : null;

  return (
    <div ref={anchorRef} className="dse-popover-anchor">
      {anchor}
      {open &&
        style !== null &&
        portalTarget !== null &&
        createPortal(
          <div ref={menuRef} role="menu" className="dse-popover-menu" style={style}>
            {children}
          </div>,
          portalTarget,
        )}
    </div>
  );
}

export function ToastBanner({
  text,
  onDone,
}: {
  readonly text: string;
  readonly onDone: () => void;
}) {
  useEffect(() => {
    const timer = window.setTimeout(onDone, 2000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [onDone]);

  const portalTarget = typeof document !== "undefined" ? document.body : null;
  if (portalTarget === null) return null;
  return createPortal(
    <div role="status" aria-live="polite" className="dse-toast">
      {text}
    </div>,
    portalTarget,
  );
}

/** Escape-to-dismiss & autofocus support for narrow drawer modal mode. */
export function useDrawerModal(
  containerRef: { current: HTMLElement | null },
  active: boolean,
  onDismiss: () => void,
): void {
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const autoTarget = containerRef.current?.querySelector<HTMLElement>("[data-modal-autofocus]");
    autoTarget?.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onDismiss();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      const prev = previousFocusRef.current;
      if (prev !== null && prev.isConnected) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [active, containerRef, onDismiss]);
}
