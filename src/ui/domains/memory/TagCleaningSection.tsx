import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  Download,
  FlaskConical,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import {
  BUILTIN_TAG_CLEAN_PRESETS,
  type FloorChronicleItem,
  type MemoGraphController,
  type MemoGraphSettings,
  type TagAction,
  type TagCleanPreset,
  type TagCleanRule,
} from '../../../types';
import { FocusDrawer } from '../../components/FocusDrawer';
import { TAG_ACTION_LABELS } from '../../components/labels';

const DEFAULT_SANDBOX_RAW = `<think>\n主角此刻心里暗自盘算着隐瞒怀表的事情。\n</think>\n<content>\n沈辞轻轻合上怀表盖，不动声色地放回大衣内袋：“昨晚我一直在书房整理旧信，没见过那把钥匙。”\n</content>\n<UpdateVariable>\n{"沈辞.信任度": 42, "怀表.位置": "大衣内袋"}\n</UpdateVariable>\n<ooc>（这里安排一个伏笔）</ooc>`;

interface TagCleaningSectionProps {
  chatId: string | null;
  settings: MemoGraphSettings;
  characterKey: string | null;
  characterName: string;
  chronicle: FloorChronicleItem[];
  controller: MemoGraphController;
}

type TagDrawerMode = 'rule' | 'sandbox' | 'sync' | null;

function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function TagCleaningSection({
  chatId,
  settings,
  characterKey,
  characterName,
  chronicle,
  controller,
}: TagCleaningSectionProps) {
  const [ruleScope, setRuleScope] = useState<'global' | 'character'>('global');
  const [drawerMode, setDrawerMode] = useState<TagDrawerMode>(null);

  // Create / Edit rule form state
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleFormTab, setRuleFormTab] = useState<'tag_name' | 'custom_regex'>('tag_name');
  const [ruleName, setRuleName] = useState('');
  const [tagName, setTagName] = useState('');
  const [ruleAction, setRuleAction] = useState<TagAction>('drop_block');
  const [channelName, setChannelName] = useState('');
  const [regexPattern, setRegexPattern] = useState('');
  const [regexFlags, setRegexFlags] = useState('gis');
  const [regexReplace, setRegexReplace] = useState('');
  const [ruleFormError, setRuleFormError] = useState<string | null>(null);

  // Sandbox state
  const [sandboxRaw, setSandboxRaw] = useState(DEFAULT_SANDBOX_RAW);
  const [selectedSandboxFloor, setSelectedSandboxFloor] = useState('');
  const [sandboxTab, setSandboxTab] = useState<'prose' | 'removed'>('prose');

  // Inkframe sync state
  const [syncStatus, setSyncStatus] = useState<{
    available: boolean;
    mode: 'bridge' | 'settings' | 'none';
  }>(() => controller.getInkframeTagCleanSyncStatus());
  const [syncBusy, setSyncBusy] = useState<'pull' | 'push' | null>(null);
  const [syncFeedback, setSyncFeedback] = useState<{
    level: 'success' | 'danger';
    message: string;
  } | null>(null);

  // Preset state
  const [presetBusyId, setPresetBusyId] = useState<string | null>(null);
  const [newPresetName, setNewPresetName] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetError, setPresetError] = useState<string | null>(null);

  useEffect(() => {
    setSyncStatus(controller.getInkframeTagCleanSyncStatus());
  }, [controller]);

  useEffect(() => {
    setSandboxRaw(DEFAULT_SANDBOX_RAW);
    setSelectedSandboxFloor('');
  }, [chatId]);

  useEffect(() => {
    setRuleScope('global');
    setDrawerMode(null);
    setEditingRuleId(null);
    setRuleFormError(null);
    setSyncFeedback(null);
    setPresetError(null);
  }, [characterKey]);

  const hasCharOverride = Boolean(
    characterKey && settings.characterRuleOverrides[characterKey],
  );
  const scopedRules: TagCleanRule[] = useMemo(() => {
    const list =
      ruleScope === 'character' && characterKey && settings.characterRuleOverrides[characterKey]
        ? settings.characterRuleOverrides[characterKey]
        : settings.tagRules;
    return [...list].sort((a, b) => a.order - b.order);
  }, [ruleScope, characterKey, settings.tagRules, settings.characterRuleOverrides]);

  const sandboxResult = useMemo(
    () => controller.previewTagCleaning(sandboxRaw, scopedRules),
    [controller, sandboxRaw, scopedRules],
  );

  const updateScopedRules = async (nextRules: TagCleanRule[]) => {
    const normalized = nextRules.map((r, idx) => ({ ...r, order: (idx + 1) * 10 }));
    await controller.updateSettings((prev) => {
      if (ruleScope === 'character' && characterKey) {
        return {
          ...prev,
          characterRuleOverrides: {
            ...prev.characterRuleOverrides,
            [characterKey]: normalized,
          },
        };
      }
      return { ...prev, tagRules: normalized };
    });
  };

  const openCreateRuleDrawer = () => {
    setEditingRuleId(null);
    setRuleFormTab('tag_name');
    setRuleName('');
    setTagName('');
    setRuleAction('drop_block');
    setChannelName('');
    setRegexPattern('');
    setRegexFlags('gis');
    setRegexReplace('');
    setRuleFormError(null);
    setDrawerMode('rule');
  };

  const openEditRuleDrawer = (rule: TagCleanRule) => {
    setEditingRuleId(rule.id);
    setRuleFormTab(rule.mode);
    setRuleName(rule.name);
    setTagName(rule.tagName ?? '');
    setRuleAction(rule.action);
    setChannelName(rule.channelName ?? '');
    setRegexPattern(rule.pattern ?? '');
    setRegexFlags(rule.flags ?? 'gis');
    setRegexReplace(rule.replaceWith ?? '');
    setRuleFormError(null);
    setDrawerMode('rule');
  };

  const handleSaveRuleForm = async () => {
    setRuleFormError(null);
    const existing = editingRuleId
      ? scopedRules.find((r) => r.id === editingRuleId) ?? null
      : null;

    if (ruleFormTab === 'tag_name') {
      const cleanTag = tagName.trim().replace(/^<|>$/g, '').replace(/^\//, '').trim();
      if (!cleanTag || !/^[^\s<>/"'=]+$/.test(cleanTag)) {
        setRuleFormError('请输入有效的标签名（不含空格或尖括号）');
        return;
      }
      const nextRule: TagCleanRule = {
        id: existing ? existing.id : createId('rule'),
        name: ruleName.trim() || `${TAG_ACTION_LABELS[ruleAction]} <${cleanTag}>`,
        enabled: existing ? existing.enabled : true,
        builtIn: existing ? existing.builtIn : false,
        mode: 'tag_name',
        tagName: cleanTag,
        action: ruleAction,
        channelName:
          ruleAction === 'extract_channel'
            ? channelName.trim() || cleanTag.toLowerCase()
            : undefined,
        order: existing ? existing.order : (scopedRules.length + 1) * 10,
      };
      if (existing) {
        await updateScopedRules(scopedRules.map((r) => (r.id === existing.id ? nextRule : r)));
      } else {
        await updateScopedRules([...scopedRules, nextRule]);
      }
      setDrawerMode(null);
      return;
    }

    if (!regexPattern.trim()) {
      setRuleFormError('请输入正则表达式源码');
      return;
    }
    try {
      // Validate regex syntax before saving
      new RegExp(regexPattern, regexFlags.trim() || 'gis');
    } catch (err) {
      setRuleFormError(`正则语法无效：${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    const nextRule: TagCleanRule = {
      id: existing ? existing.id : createId('rule'),
      name: ruleName.trim() || `自定义正则 /${regexPattern.slice(0, 18)}/`,
      enabled: existing ? existing.enabled : true,
      builtIn: existing ? existing.builtIn : false,
      mode: 'custom_regex',
      pattern: regexPattern,
      flags: regexFlags.trim() || 'gis',
      action: ruleAction,
      channelName:
        ruleAction === 'extract_channel' ? channelName.trim() || 'custom' : undefined,
      replaceWith: regexReplace.length > 0 ? regexReplace : undefined,
      order: existing ? existing.order : (scopedRules.length + 1) * 10,
    };
    if (existing) {
      await updateScopedRules(scopedRules.map((r) => (r.id === existing.id ? nextRule : r)));
    } else {
      await updateScopedRules([...scopedRules, nextRule]);
    }
    setDrawerMode(null);
  };

  const allPresets = useMemo<TagCleanPreset[]>(
    () => [...BUILTIN_TAG_CLEAN_PRESETS, ...(settings.tagCleanPresets ?? [])],
    [settings.tagCleanPresets],
  );

  const scopeLabel =
    ruleScope === 'character' && characterKey
      ? `角色「${characterName}」覆盖`
      : '全局规则';

  const handleRefreshSyncStatus = () => {
    setSyncStatus(controller.getInkframeTagCleanSyncStatus());
    setSyncFeedback(null);
  };

  const handleSyncPull = async () => {
    if (syncBusy) return;
    setSyncBusy('pull');
    setSyncFeedback(null);
    try {
      const result = await controller.pullTagCleanRulesFromInkframe(ruleScope);
      setSyncStatus(controller.getInkframeTagCleanSyncStatus());
      setSyncFeedback({
        level: 'success',
        message: `已从 Inkframe 拉取 ${result.count} 条规则到${scopeLabel}`,
      });
    } catch (err) {
      setSyncStatus(controller.getInkframeTagCleanSyncStatus());
      setSyncFeedback({
        level: 'danger',
        message: err instanceof Error ? err.message : '从 Inkframe 拉取规则失败',
      });
    } finally {
      setSyncBusy(null);
    }
  };

  const handleSyncPush = async () => {
    if (syncBusy) return;
    setSyncBusy('push');
    setSyncFeedback(null);
    try {
      const result = await controller.pushTagCleanRulesToInkframe(ruleScope);
      setSyncStatus(controller.getInkframeTagCleanSyncStatus());
      setSyncFeedback({
        level: 'success',
        message: `已将 ${result.count} 条${scopeLabel}推送到 Inkframe`,
      });
    } catch (err) {
      setSyncStatus(controller.getInkframeTagCleanSyncStatus());
      setSyncFeedback({
        level: 'danger',
        message: err instanceof Error ? err.message : '推送规则到 Inkframe 失败',
      });
    } finally {
      setSyncBusy(null);
    }
  };

  const handleApplyPreset = async (preset: TagCleanPreset) => {
    if (presetBusyId) return;
    setPresetBusyId(preset.id);
    setPresetError(null);
    try {
      await controller.applyTagCleanPreset(preset, ruleScope);
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : '应用预设失败');
    } finally {
      setPresetBusyId(null);
    }
  };

  const handleDeletePreset = async (presetId: string) => {
    if (presetBusyId) return;
    setPresetBusyId(presetId);
    setPresetError(null);
    try {
      await controller.deleteTagCleanPreset(presetId);
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : '删除预设失败');
    } finally {
      setPresetBusyId(null);
    }
  };

  const handleSaveCurrentAsPreset = async () => {
    const trimmed = newPresetName.trim();
    if (!trimmed || savingPreset) return;
    setSavingPreset(true);
    setPresetError(null);
    try {
      await controller.saveTagCleanPreset({
        id: createId('preset'),
        name: trimmed,
        stripInvisibleChars: settings.compatibility.stripInvisibleChars,
        rules: scopedRules.map((r) => ({ ...r })),
      });
      setNewPresetName('');
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : '保存预设失败');
    } finally {
      setSavingPreset(false);
    }
  };

  const handleMoveRule = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= scopedRules.length) return;
    const copy = [...scopedRules];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    await updateScopedRules(copy);
  };

  return (
    <div class="mg-col" style={{ gap: '16px' }}>
      {/* Scope Switcher + Compact Drawer Entry Actions */}
      <div class="mg-toolbar">
        <div class="mg-toolbar-group" role="tablist" aria-label="规则作用域">
          <button
            type="button"
            role="tab"
            aria-selected={ruleScope === 'global'}
            class={`mg-btn mg-btn--sm ${ruleScope === 'global' ? 'mg-btn--primary' : ''}`}
            onClick={() => setRuleScope('global')}
          >
            全局规则
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={ruleScope === 'character'}
            class={`mg-btn mg-btn--sm ${ruleScope === 'character' ? 'mg-btn--primary' : ''}`}
            disabled={!characterKey}
            title={characterKey ? `编辑角色「${characterName}」专属覆盖` : '当前未加载角色卡'}
            onClick={() => setRuleScope('character')}
          >
            角色覆盖{characterName ? ` · ${characterName}` : ''}
          </button>
        </div>

        <div class="mg-toolbar-group">
          <button
            type="button"
            class="mg-btn mg-btn--sm"
            onClick={() => {
              setSyncStatus(controller.getInkframeTagCleanSyncStatus());
              setDrawerMode('sync');
            }}
          >
            <RefreshCw size={13} />
            Inkframe 同步
            {syncStatus.available && <span class="mg-subtab-dot mg-subtab-dot--on" />}
          </button>
          <button
            type="button"
            class="mg-btn mg-btn--sm"
            onClick={() => setDrawerMode('sandbox')}
          >
            <FlaskConical size={13} />
            清洗测试台
          </button>
          <button
            type="button"
            class="mg-btn mg-btn--sm mg-btn--accent"
            onClick={openCreateRuleDrawer}
          >
            <Plus size={13} />
            新增规则
          </button>
        </div>
      </div>

      {/* Quick Presets */}
      <div class="mg-card" style={{ padding: '14px 16px' }}>
        <div class="mg-row-between" style={{ marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
          <div class="mg-row" style={{ gap: '7px' }}>
            <Sparkles size={14} style={{ color: 'var(--mg-entity)' }} />
            <span class="mg-serif" style={{ fontSize: '14.5px', fontWeight: 700 }}>
              预设快选
            </span>
          </div>
          <span class="mg-badge">应用目标：{scopeLabel}</span>
        </div>

        <div class="mg-tag-preset-grid">
          {allPresets.map((preset) => {
            const isBusy = presetBusyId === preset.id;
            return (
              <div key={preset.id} class="mg-tag-preset-item">
                <div class="mg-col" style={{ gap: '3px', minWidth: 0 }}>
                  <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '13px' }}>{preset.name}</strong>
                    {preset.builtIn ? (
                      <span class="mg-badge">内置</span>
                    ) : (
                      <span class="mg-badge mg-badge--loop">自定义</span>
                    )}
                    <span class="mg-badge mg-mono">{preset.rules.length} 条</span>
                  </div>
                  {preset.description && (
                    <div class="mg-hint" style={{ fontSize: '11.5px' }}>
                      {preset.description}
                    </div>
                  )}
                </div>

                <div class="mg-row" style={{ justifyContent: 'flex-end', gap: '6px' }}>
                  <button
                    type="button"
                    class="mg-btn mg-btn--xs mg-btn--primary"
                    aria-label={`一键应用预设 ${preset.name}`}
                    disabled={presetBusyId !== null}
                    onClick={() => handleApplyPreset(preset)}
                  >
                    {isBusy && <Loader2 size={12} class="mg-spin" />}
                    应用
                  </button>
                  {!preset.builtIn && (
                    <button
                      type="button"
                      class="mg-icon-btn"
                      aria-label={`删除自定义预设 ${preset.name}`}
                      title="删除自定义预设"
                      style={{ color: 'var(--mg-danger)' }}
                      disabled={presetBusyId !== null}
                      onClick={() => handleDeletePreset(preset.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div class="mg-tag-preset-save-row" style={{ marginTop: '10px' }}>
          <input
            type="text"
            class="mg-input"
            aria-label="自定义预设名称"
            placeholder="输入预设名称，将当前规则另存为预设…"
            value={newPresetName}
            onInput={(e) => setNewPresetName((e.target as HTMLInputElement).value)}
          />
          <button
            type="button"
            class="mg-btn mg-btn--sm"
            aria-label="保存当前为预设"
            disabled={!newPresetName.trim() || savingPreset}
            onClick={handleSaveCurrentAsPreset}
          >
            {savingPreset ? (
              <Loader2 size={13} class="mg-spin" />
            ) : (
              <BookmarkPlus size={13} />
            )}
            另存为预设
          </button>
        </div>

        {presetError && (
          <div class="mg-alert mg-alert--danger" role="alert" style={{ marginTop: '8px' }}>
            <span>{presetError}</span>
          </div>
        )}
      </div>

      {/* Character Override Status Banners */}
      {ruleScope === 'character' && characterKey && !hasCharOverride && (
        <div class="mg-alert mg-alert--info">
          <div class="mg-row-between" style={{ flex: 1, flexWrap: 'wrap', gap: '8px' }}>
            <span>
              角色「{characterName}」目前继承全局规则。可以为该角色卡派生一份专属清洗表。
            </span>
            <button
              type="button"
              class="mg-btn mg-btn--sm mg-btn--primary"
              onClick={() =>
                void controller.updateSettings((prev) => ({
                  ...prev,
                  characterRuleOverrides: {
                    ...prev.characterRuleOverrides,
                    [characterKey]: prev.tagRules.map((r) => ({ ...r })),
                  },
                }))
              }
            >
              派生专属覆盖
            </button>
          </div>
        </div>
      )}

      {ruleScope === 'character' && characterKey && hasCharOverride && (
        <div class="mg-row-between" style={{ flexWrap: 'wrap', gap: '8px' }}>
          <span class="mg-badge mg-badge--loop">
            正在编辑角色「{characterName}」专属覆盖
          </span>
          <button
            type="button"
            class="mg-btn mg-btn--xs mg-btn--danger"
            onClick={() =>
              void controller.updateSettings((prev) => {
                const nextOverrides = { ...prev.characterRuleOverrides };
                delete nextOverrides[characterKey];
                return { ...prev, characterRuleOverrides: nextOverrides };
              })
            }
          >
            移除覆盖（恢复继承全局）
          </button>
        </div>
      )}

      {/* Streamlined Rules List */}
      <div class="mg-col" style={{ gap: '8px' }}>
        {scopedRules.map((rule, idx) => (
          <div key={rule.id} class="mg-rule-row">
            <div class="mg-row" style={{ gap: '10px', flex: 1, minWidth: 0 }}>
              <button
                type="button"
                role="switch"
                aria-checked={rule.enabled}
                class={`mg-switch ${rule.enabled ? 'mg-switch--on' : ''}`}
                onClick={() =>
                  void updateScopedRules(
                    scopedRules.map((r) =>
                      r.id === rule.id ? { ...r, enabled: !r.enabled } : r,
                    ),
                  )
                }
              >
                <span class="mg-switch-thumb" />
              </button>

              <div style={{ minWidth: 0, flex: 1 }}>
                <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: '13px' }}>{rule.name}</strong>
                  {rule.builtIn ? (
                    <span class="mg-badge">内置</span>
                  ) : (
                    <span class="mg-badge mg-badge--loop">自定义</span>
                  )}
                  <span
                    class={`mg-badge ${
                      rule.action === 'drop_block'
                        ? 'mg-badge--event'
                        : rule.action === 'extract_channel'
                          ? 'mg-badge--tom'
                          : 'mg-badge--entity'
                    }`}
                  >
                    {TAG_ACTION_LABELS[rule.action]}
                    {rule.action === 'extract_channel' && rule.channelName
                      ? ` → ${rule.channelName}`
                      : ''}
                  </span>
                </div>
                <div class="mg-mono mg-hint" style={{ fontSize: '11.5px', marginTop: '2px' }}>
                  {rule.mode === 'tag_name'
                    ? `<${rule.tagName}>…</${rule.tagName}>`
                    : `/${rule.pattern}/${rule.flags ?? 'gis'}${rule.replaceWith ? ` → "${rule.replaceWith}"` : ''}`}
                </div>
              </div>
            </div>

            <div class="mg-row" style={{ gap: '4px', flexShrink: 0 }}>
              <button
                type="button"
                class="mg-icon-btn"
                title="编辑规则"
                aria-label={`编辑规则 ${rule.name}`}
                onClick={() => openEditRuleDrawer(rule)}
              >
                <Pencil size={13} />
              </button>
              <button
                type="button"
                class="mg-icon-btn"
                title="上移优先级"
                disabled={idx === 0}
                onClick={() => void handleMoveRule(idx, -1)}
              >
                <ArrowUp size={13} />
              </button>
              <button
                type="button"
                class="mg-icon-btn"
                title="下移优先级"
                disabled={idx === scopedRules.length - 1}
                onClick={() => void handleMoveRule(idx, 1)}
              >
                <ArrowDown size={13} />
              </button>
              {!rule.builtIn && (
                <button
                  type="button"
                  class="mg-icon-btn"
                  title="删除自定义规则"
                  style={{ color: 'var(--mg-danger)' }}
                  onClick={() =>
                    void updateScopedRules(scopedRules.filter((r) => r.id !== rule.id))
                  }
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Drawer 1: Create / Edit Rule */}
      <FocusDrawer
        open={drawerMode === 'rule'}
        title={editingRuleId ? '编辑清洗规则' : '新增清洗规则'}
        subtitle={`目标规则集：${scopeLabel}`}
        width="md"
        onClose={() => setDrawerMode(null)}
        footer={
          <div class="mg-row-between" style={{ width: '100%', gap: '8px' }}>
            <button
              type="button"
              class="mg-btn mg-btn--ghost"
              onClick={() => setDrawerMode(null)}
            >
              取消
            </button>
            <button
              type="button"
              class="mg-btn mg-btn--primary"
              onClick={() => void handleSaveRuleForm()}
            >
              {editingRuleId ? <Save size={14} /> : <Plus size={14} />}
              {editingRuleId ? '保存修改' : '添加到当前规则集'}
            </button>
          </div>
        }
      >
        <div class="mg-col" style={{ gap: '14px' }}>
          <div class="mg-row" style={{ gap: '6px' }}>
            <button
              type="button"
              class={`mg-chip ${ruleFormTab === 'tag_name' ? 'mg-chip--active' : ''}`}
              onClick={() => {
                setRuleFormTab('tag_name');
                setRuleFormError(null);
              }}
            >
              按标签名
            </button>
            <button
              type="button"
              class={`mg-chip ${ruleFormTab === 'custom_regex' ? 'mg-chip--active' : ''}`}
              onClick={() => {
                setRuleFormTab('custom_regex');
                setRuleFormError(null);
              }}
            >
              按自定义正则
            </button>
          </div>

          <div class="mg-form-grid">
            <div class="mg-field mg-form-span-2">
              <label class="mg-label">规则名称（可选）</label>
              <input
                type="text"
                class="mg-input"
                placeholder="如：排除 OOC 旁白块"
                value={ruleName}
                onInput={(e) => setRuleName((e.target as HTMLInputElement).value)}
              />
            </div>

            <div class="mg-field mg-form-span-2">
              <label class="mg-label">处理动作</label>
              <select
                class="mg-select"
                value={ruleAction}
                onChange={(e) =>
                  setRuleAction((e.target as HTMLSelectElement).value as TagAction)
                }
              >
                <option value="drop_block">整块排除（不进入正文抽取）</option>
                <option value="unwrap_keep">去壳保留正文（仅剥离外层标签）</option>
                <option value="extract_channel">分流至专用通道</option>
              </select>
            </div>

            {ruleFormTab === 'tag_name' ? (
              <div class="mg-field mg-form-span-2">
                <label class="mg-label">标签名（无需尖括号）</label>
                <input
                  type="text"
                  class="mg-input mg-mono"
                  placeholder="例如：ooc、inner_monologue、cot"
                  value={tagName}
                  onInput={(e) => {
                    setTagName((e.target as HTMLInputElement).value);
                    if (ruleFormError) setRuleFormError(null);
                  }}
                />
                <span class="mg-hint">自动容错大小写、属性与未闭合标签。</span>
              </div>
            ) : (
              <>
                <div class="mg-field mg-form-span-2">
                  <label class="mg-label">正则表达式源码</label>
                  <input
                    type="text"
                    class="mg-input mg-mono"
                    placeholder="例如：\[OOC:[^\]]*\]"
                    value={regexPattern}
                    onInput={(e) => {
                      setRegexPattern((e.target as HTMLInputElement).value);
                      if (ruleFormError) setRuleFormError(null);
                    }}
                  />
                </div>
                <div class="mg-field">
                  <label class="mg-label">Flags</label>
                  <input
                    type="text"
                    class="mg-input mg-mono"
                    placeholder="gis"
                    value={regexFlags}
                    onInput={(e) => setRegexFlags((e.target as HTMLInputElement).value)}
                  />
                </div>
                <div class="mg-field">
                  <label class="mg-label">替换文本（留空即移除）</label>
                  <input
                    type="text"
                    class="mg-input mg-mono"
                    placeholder="留空即移除"
                    value={regexReplace}
                    onInput={(e) => setRegexReplace((e.target as HTMLInputElement).value)}
                  />
                </div>
              </>
            )}

            {ruleAction === 'extract_channel' && (
              <div class="mg-field mg-form-span-2">
                <label class="mg-label">分流通道名</label>
                <input
                  type="text"
                  class="mg-input mg-mono"
                  placeholder="如：mvu / status / lore"
                  value={channelName}
                  onInput={(e) => setChannelName((e.target as HTMLInputElement).value)}
                />
              </div>
            )}
          </div>

          {ruleFormError && (
            <div class="mg-alert mg-alert--danger" role="alert">
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>{ruleFormError}</span>
            </div>
          )}
        </div>
      </FocusDrawer>

      {/* Drawer 2: Live Tag Cleaning Sandbox */}
      <FocusDrawer
        open={drawerMode === 'sandbox'}
        title="实时清洗测试台"
        subtitle={`基于当前「${scopeLabel}」实时预览，不影响原对话。`}
        headerBadge={
          <span class="mg-badge mg-mono">命中 {sandboxResult.removedSegments.length} 处</span>
        }
        width="lg"
        onClose={() => setDrawerMode(null)}
      >
        <div class="mg-col" style={{ gap: '12px' }}>
          {chronicle.length > 0 && (
            <div class="mg-field">
              <label class="mg-label">从当前对话载入楼层原文</label>
              <select
                class="mg-select"
                value={selectedSandboxFloor}
                onChange={(e) => {
                  const rawVal = (e.target as HTMLSelectElement).value;
                  setSelectedSandboxFloor(rawVal);
                  if (!rawVal) {
                    setSandboxRaw(DEFAULT_SANDBOX_RAW);
                    return;
                  }
                  const floorNum = Number(rawVal);
                  const found = chronicle.find((c) => c.floorId === floorNum);
                  if (found) setSandboxRaw(found.rawText);
                }}
              >
                <option value="">使用内置示例文本…</option>
                {chronicle
                  .slice()
                  .reverse()
                  .map((c) => (
                    <option key={`${c.floorId}-${c.swipeId}`} value={String(c.floorId)}>
                      #{c.floorId} {c.speaker}: {c.previewText.slice(0, 28)}
                    </option>
                  ))}
              </select>
            </div>
          )}

          <div class="mg-field">
            <label class="mg-label">测试原文</label>
            <textarea
              class="mg-textarea mg-mono"
              rows={5}
              style={{ fontSize: '12px' }}
              value={sandboxRaw}
              onInput={(e) => {
                setSelectedSandboxFloor('');
                setSandboxRaw((e.target as HTMLTextAreaElement).value);
              }}
            />
          </div>

          {sandboxResult.warnings.length > 0 && (
            <div class="mg-alert mg-alert--warning">
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div>
                {sandboxResult.warnings.map((w, i) => (
                  <div key={i}>{w}</div>
                ))}
              </div>
            </div>
          )}

          <div class="mg-row" role="tablist" aria-label="清洗结果切换" style={{ gap: '6px' }}>
            <button
              type="button"
              role="tab"
              aria-selected={sandboxTab === 'prose'}
              class={`mg-chip ${sandboxTab === 'prose' ? 'mg-chip--active' : ''}`}
              onClick={() => setSandboxTab('prose')}
            >
              送入抽取的纯净正文 ({sandboxResult.cleanedProse.length}字)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sandboxTab === 'removed'}
              class={`mg-chip ${sandboxTab === 'removed' ? 'mg-chip--event-active' : ''}`}
              onClick={() => setSandboxTab('removed')}
            >
              被排除 / 分流块 ({sandboxResult.removedSegments.length})
            </button>
          </div>

          {sandboxTab === 'prose' ? (
            <div class="mg-panel">
              <div class="mg-panel-header">
                <span class="mg-panel-title" style={{ fontSize: '13px' }}>
                  送入抽取的纯净正文
                </span>
                <span class="mg-hint mg-mono">{sandboxResult.cleanedProse.length} 字</span>
              </div>
              <div
                class="mg-panel-body mg-serif"
                style={{
                  whiteSpace: 'pre-wrap',
                  fontSize: '13px',
                  minHeight: '140px',
                }}
              >
                {sandboxResult.cleanedProse || '（清洗后正文为空）'}
              </div>
            </div>
          ) : (
            <div class="mg-col" style={{ gap: '8px' }}>
              {sandboxResult.removedSegments.length === 0 ? (
                <div class="mg-hint">未命中任何规则</div>
              ) : (
                sandboxResult.removedSegments.map((seg, i) => (
                  <div
                    key={i}
                    class="mg-card"
                    style={{ padding: '10px 12px', fontSize: '12px' }}
                  >
                    <div class="mg-row" style={{ gap: '6px', marginBottom: '4px', flexWrap: 'wrap' }}>
                      <strong>{seg.ruleName}</strong>
                      <span
                        class={`mg-badge ${
                          seg.action === 'extract_channel'
                            ? 'mg-badge--tom'
                            : seg.action === 'drop_block'
                              ? 'mg-badge--event'
                              : 'mg-badge--entity'
                        }`}
                      >
                        {TAG_ACTION_LABELS[seg.action]}
                        {seg.channelName ? ` · ${seg.channelName}` : ''}
                      </span>
                    </div>
                    <div
                      class="mg-mono mg-hint"
                      style={{
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-all',
                        fontSize: '11px',
                      }}
                    >
                      {seg.raw.slice(0, 260)}
                      {seg.raw.length > 260 ? '…' : ''}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </FocusDrawer>

      {/* Drawer 3: Inkframe Cross-Plugin Sync */}
      <FocusDrawer
        open={drawerMode === 'sync'}
        title="与 Inkframe 同步"
        subtitle={`当前操作作用域：${scopeLabel}`}
        headerBadge={
          syncStatus.mode === 'bridge' ? (
            <span class="mg-badge mg-badge--success">实时连接</span>
          ) : syncStatus.mode === 'settings' ? (
            <span class="mg-badge mg-badge--entity">已检测配置</span>
          ) : (
            <span class="mg-badge mg-badge--muted">未检测到</span>
          )
        }
        width="sm"
        onClose={() => setDrawerMode(null)}
      >
        <div class="mg-col" style={{ gap: '14px' }}>
          <div class="mg-row-between" style={{ gap: '8px' }}>
            <div class="mg-row" style={{ gap: '6px', flexWrap: 'wrap' }}>
              <span class="mg-label">连接状态</span>
              {syncStatus.mode === 'bridge' ? (
                <span class="mg-badge mg-badge--success">已连接 Inkframe（实时）</span>
              ) : syncStatus.mode === 'settings' ? (
                <span class="mg-badge mg-badge--entity">已检测到 Inkframe 配置</span>
              ) : (
                <span class="mg-badge mg-badge--muted">未检测到 Inkframe</span>
              )}
            </div>
            <button
              type="button"
              class="mg-icon-btn"
              aria-label="重新检测 Inkframe 连接状态"
              title="重新检测 Inkframe 连接状态"
              disabled={syncBusy !== null}
              onClick={handleRefreshSyncStatus}
            >
              <RefreshCw size={13} />
            </button>
          </div>

          <p class="mg-hint" style={{ margin: 0 }}>
            同步当前规则集；全局同步同时更新不可见字符设置，角色覆盖不改全局开关。同步回 ChronoWeave 时保留分流通道。
          </p>

          <div class="mg-col" style={{ gap: '8px' }}>
            <button
              type="button"
              class="mg-btn"
              style={{ width: '100%' }}
              aria-label="从 Inkframe 拉取标签清洗规则"
              title={
                syncStatus.available
                  ? `从 Inkframe 拉取规则到${scopeLabel}`
                  : '未检测到 Inkframe，请先启用 Inkframe'
              }
              disabled={syncBusy !== null || !syncStatus.available}
              onClick={handleSyncPull}
            >
              {syncBusy === 'pull' ? (
                <Loader2 size={14} class="mg-spin" />
              ) : (
                <Download size={14} />
              )}
              从 Inkframe 拉取到{scopeLabel}
            </button>

            <button
              type="button"
              class="mg-btn"
              style={{ width: '100%' }}
              aria-label="推送标签清洗规则到 Inkframe"
              title={
                syncStatus.available
                  ? `将当前${scopeLabel}推送到 Inkframe`
                  : '未检测到 Inkframe，请先启用 Inkframe'
              }
              disabled={syncBusy !== null || !syncStatus.available}
              onClick={handleSyncPush}
            >
              {syncBusy === 'push' ? (
                <Loader2 size={14} class="mg-spin" />
              ) : (
                <Upload size={14} />
              )}
              将当前{scopeLabel}推送到 Inkframe
            </button>
          </div>

          {syncFeedback && (
            <div class={`mg-alert mg-alert--${syncFeedback.level}`} role="status">
              <span>{syncFeedback.message}</span>
            </div>
          )}
        </div>
      </FocusDrawer>
    </div>
  );
}
