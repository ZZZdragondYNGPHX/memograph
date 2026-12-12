import { ArrowLeft } from 'lucide-preact';
import type { ComponentChildren } from 'preact';

export interface SubViewFrameProps {
  parentLabel: string;
  title: string;
  subtitle?: string;
  badge?: ComponentChildren;
  actions?: ComponentChildren;
  onBack: () => void;
  children: ComponentChildren;
}

export function SubViewFrame({
  parentLabel,
  title,
  subtitle,
  badge,
  actions,
  onBack,
  children,
}: SubViewFrameProps) {
  return (
    <div class="mg-subview-frame">
      <header class="mg-subview-header">
        <div class="mg-subview-header-inner">
          <div class="mg-subview-nav-row">
            <button
              type="button"
              class="mg-subview-back"
              aria-label={`返回${parentLabel}`}
              onClick={onBack}
            >
              <ArrowLeft size={14} />
              <span>{parentLabel}</span>
            </button>
            <span class="mg-subview-sep" aria-hidden="true">
              /
            </span>
            <div class="mg-subview-title-group">
              <div class="mg-subview-title-row">
                <h2 class="mg-subview-title">{title}</h2>
                {badge && <span class="mg-subview-badge">{badge}</span>}
              </div>
              {subtitle && <p class="mg-subview-subtitle">{subtitle}</p>}
            </div>
          </div>

          {actions && <div class="mg-subview-actions">{actions}</div>}
        </div>
      </header>

      <div class="mg-subview-body">
        <div class="mg-subview-content">{children}</div>
      </div>
    </div>
  );
}
