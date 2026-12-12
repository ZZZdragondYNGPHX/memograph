import { ChevronDown, ChevronRight, SlidersHorizontal } from 'lucide-preact';
import { useState } from 'preact/hooks';
import type { MemoGraphController, MemoGraphSettings, TriggerMode } from '../../../types';

interface ExtractionTriggerSectionProps {
  settings: MemoGraphSettings;
  controller: MemoGraphController;
}

const TRIGGER_MODE_CARDS: ReadonlyArray<{
  mode: TriggerMode;
  title: string;
  tag: string;
  desc: string;
}> = [
  {
    mode: 'manual_qr',
    title: '手动抽取',
    tag: '默认零干扰',
    desc: '仅在点击快捷按钮或楼层页手动操作时抽取，不打扰对话。',
  },
  {
    mode: 'auto_async',
    title: '自动抽取本楼层',
    tag: '实时同步',
    desc: '新楼层生成后立即后台抽取；适合很少重 roll 的流畅对话。',
  },
  {
    mode: 'auto_previous',
    title: '自动抽取上楼层',
    tag: '省额防重抽',
    desc: '留出当前楼层自由重 roll 与编辑，发送下一条消息推进剧情时自动抽取已定稿的上一楼。',
  },
];

export function ExtractionTriggerSection({
  settings,
  controller,
}: ExtractionTriggerSectionProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);

  return (
    <div class="mg-col" style={{ gap: '16px' }}>
      {/* Mode Cards */}
      <div class="mg-card mg-section-card">
        <div style={{ marginBottom: '12px' }}>
          <h3 class="mg-section-heading" style={{ marginBottom: '2px' }}>
            触发方式
          </h3>
          <p class="mg-hint" style={{ margin: 0 }}>
            选择后台记忆抽取的时机，随时切换且不影响已入图的历史记忆。
          </p>
        </div>

        <div class="mg-mode-cards mg-mode-cards--3col" role="group" aria-label="记忆抽取触发方式">
          {TRIGGER_MODE_CARDS.map((item) => {
            const isSelected = settings.trigger.mode === item.mode;
            return (
              <button
                key={item.mode}
                type="button"
                aria-pressed={isSelected}
                class={`mg-mode-card ${isSelected ? 'mg-mode-card--active' : ''}`}
                onClick={() =>
                  void controller.updateSettings((prev) => ({
                    ...prev,
                    trigger: {
                      ...prev.trigger,
                      mode: item.mode,
                    },
                  }))
                }
              >
                <div class="mg-mode-card-head">
                  <span class="mg-mode-card-title">{item.title}</span>
                  <span
                    class={`mg-badge ${isSelected ? 'mg-badge--success' : 'mg-mode-card-tag'}`}
                  >
                    {item.tag}
                  </span>
                </div>
                <div class="mg-mode-card-desc">{item.desc}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Floor Scope & MVU Coordination */}
      <div class="mg-card mg-section-card">
        <div class="mg-col" style={{ gap: '14px' }}>
          <div class="mg-row-between" style={{ gap: '12px' }}>
            <div style={{ minWidth: 0 }}>
              <div class="mg-label">单独抽取用户消息楼层</div>
              <div class="mg-hint">
                默认关闭（用户发言会随下一楼 AI 回复一并抽取，更省次数）。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="单独抽取用户消息楼层"
              aria-checked={settings.trigger.extractUserFloors}
              class={`mg-switch ${settings.trigger.extractUserFloors ? 'mg-switch--on' : ''}`}
              onClick={() =>
                void controller.updateSettings((prev) => ({
                  ...prev,
                  trigger: {
                    ...prev.trigger,
                    extractUserFloors: !prev.trigger.extractUserFloors,
                  },
                }))
              }
            >
              <span class="mg-switch-thumb" />
            </button>
          </div>

          <hr class="mg-divider" />

          <div class="mg-row-between" style={{ gap: '12px' }}>
            <div style={{ minWidth: 0 }}>
              <div class="mg-label">自动等待 MVU 写入完成</div>
              <div class="mg-hint">
                仅在「自动抽取本楼层」时等待新楼 MVU 完成；「自动抽取上楼层」会直接读取已定稿楼层的 MVU 快照，不额外等待。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="自动等待 MVU 写入完成"
              aria-checked={settings.trigger.autoWaitMvu}
              class={`mg-switch ${settings.trigger.autoWaitMvu ? 'mg-switch--on' : ''}`}
              onClick={() =>
                void controller.updateSettings((prev) => ({
                  ...prev,
                  trigger: {
                    ...prev.trigger,
                    autoWaitMvu: !prev.trigger.autoWaitMvu,
                  },
                }))
              }
            >
              <span class="mg-switch-thumb" />
            </button>
          </div>

          {/* Collapsible Advanced MVU Timeout & Change Handling */}
          <div class="mg-guard-collapse">
            <button
              type="button"
              class="mg-guard-collapse-head"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((v) => !v)}
            >
              <div class="mg-row" style={{ gap: '8px' }}>
                {advancedOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <SlidersHorizontal size={14} style={{ color: 'var(--mg-event)' }} />
                <span class="mg-guard-collapse-title">进阶超时与 MVU 变更参数</span>
              </div>
              <span class="mg-badge mg-mono">
                {settings.trigger.mvuWaitTimeoutMs}ms ·{' '}
                {settings.trigger.mvuChangeAction === 'debounce_auto'
                  ? `防抖 ${settings.trigger.mvuDebounceSec}s`
                  : '仅标记'}
              </span>
            </button>

            {advancedOpen && (
              <div class="mg-guard-collapse-body">
                <div class="mg-form-grid">
                  <div class="mg-field">
                    <label class="mg-label">MVU 等待上限（ms）</label>
                    <input
                      type="number"
                      min={1000}
                      max={30000}
                      step={500}
                      class="mg-input mg-mono"
                      value={settings.trigger.mvuWaitTimeoutMs}
                      onInput={(e) =>
                        void controller.updateSettings((prev) => ({
                          ...prev,
                          trigger: {
                            ...prev.trigger,
                            mvuWaitTimeoutMs: Math.min(
                              30000,
                              Math.max(1000, Number((e.target as HTMLInputElement).value) || 8000),
                            ),
                          },
                        }))
                      }
                    />
                  </div>

                  <div class="mg-field">
                    <label class="mg-label">MVU 后续变更处理</label>
                    <select
                      class="mg-select"
                      value={settings.trigger.mvuChangeAction}
                      onChange={(e) =>
                        void controller.updateSettings((prev) => ({
                          ...prev,
                          trigger: {
                            ...prev.trigger,
                            mvuChangeAction: (e.target as HTMLSelectElement)
                              .value as MemoGraphSettings['trigger']['mvuChangeAction'],
                          },
                        }))
                      }
                    >
                      <option value="mark_stale">仅标记，不自动重抽</option>
                      <option value="debounce_auto">防抖后自动同步重抽</option>
                    </select>
                  </div>

                  {settings.trigger.mvuChangeAction === 'debounce_auto' && (
                    <div class="mg-field">
                      <label class="mg-label">重抽防抖间隔（秒）</label>
                      <input
                        type="number"
                        min={2}
                        max={60}
                        class="mg-input mg-mono"
                        value={settings.trigger.mvuDebounceSec}
                        onInput={(e) =>
                          void controller.updateSettings((prev) => ({
                            ...prev,
                            trigger: {
                              ...prev.trigger,
                              mvuDebounceSec: Math.min(
                                60,
                                Math.max(2, Number((e.target as HTMLInputElement).value) || 8),
                              ),
                            },
                          }))
                        }
                      />
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
