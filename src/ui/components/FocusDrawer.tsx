import { X } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';

export interface FocusDrawerProps {
  open: boolean;
  title: string;
  subtitle?: string;
  headerBadge?: ComponentChildren;
  width?: 'sm' | 'md' | 'lg';
  footer?: ComponentChildren;
  onClose: () => void;
  children: ComponentChildren;
}

let nextDrawerId = 1;
const openDrawerStack: number[] = [];

export function hasOpenFocusDrawer(): boolean {
  return openDrawerStack.length > 0;
}

export function FocusDrawer({
  open,
  title,
  subtitle,
  headerBadge,
  width = 'md',
  footer,
  onClose,
  children,
}: FocusDrawerProps) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const id = nextDrawerId++;
    openDrawerStack.push(id);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      // Let GraphSearchModal close first if it is mounted above the drawer
      if (document.querySelector('#memograph-root .mg-search-modal-backdrop')) return;
      // Only the topmost open drawer handles Escape
      if (openDrawerStack[openDrawerStack.length - 1] !== id) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      onCloseRef.current();
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      const idx = openDrawerStack.lastIndexOf(id);
      if (idx !== -1) openDrawerStack.splice(idx, 1);
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      class="mg-drawer-backdrop"
      data-mg-focus-drawer="true"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <aside class={`mg-drawer-panel mg-drawer-panel--${width}`}>
        <div class="mg-drawer-sheet-handle" aria-hidden="true" />

        <header class="mg-drawer-header">
          <div class="mg-drawer-title-group">
            <div class="mg-drawer-title-row">
              <h3 class="mg-drawer-title">{title}</h3>
              {headerBadge && <span class="mg-drawer-badge">{headerBadge}</span>}
            </div>
            {subtitle && <p class="mg-drawer-subtitle">{subtitle}</p>}
          </div>

          <button
            type="button"
            class="mg-icon-btn mg-drawer-close"
            title="关闭抽屉 (ESC)"
            aria-label={`关闭${title}`}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </header>

        <div class="mg-drawer-body">{children}</div>

        {footer && <footer class="mg-drawer-footer">{footer}</footer>}
      </aside>
    </div>
  );
}
