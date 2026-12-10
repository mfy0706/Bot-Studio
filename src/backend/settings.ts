// 全局设置：键值表存储，读取时与默认值合并（新增字段不用迁移）。
import { DEFAULT_SETTINGS, type Settings, type ProviderId } from '../shared/types.js';
import { asOptionalString, isProviderId } from '../shared/utils.js';
import type { Db } from './db.js';

export class SettingsStore {
  constructor(private readonly db: Db) {}

  get(): Settings {
    const rows = this.db.all<{ key: string; value: string }>('SELECT key, value FROM settings');
    const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const r of rows) {
      try {
        merged[r.key] = JSON.parse(r.value);
      } catch {
        // 坏行忽略，用默认值
      }
    }
    const out = merged as unknown as Settings;
    // 老数据迁移：有地址但没 profiles，就补一条
    if (!out.directProfiles.length && out.directBaseUrl) {
      out.directProfiles = [{ id: 'default', name: '默认接口', baseUrl: out.directBaseUrl, apiKey: out.directApiKey, model: out.directModel }];
      out.activeDirectProfile = 'default';
    }
    return out;
  }

  /** 只接受已知字段，类型逐一校验；返回更新后的设置。 */
  set(patch: Record<string, unknown>): Settings {
    const cur = this.get();
    const next: Settings = { ...cur };
    if (Array.isArray(patch.directProfiles)) {
      next.directProfiles = patch.directProfiles
        .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
        .map((x) => ({
          id: String(x.id ?? '').slice(0, 64),
          name: String(x.name ?? '接口').slice(0, 60),
          baseUrl: String(x.baseUrl ?? '').slice(0, 2_000),
          apiKey: String(x.apiKey ?? '').slice(0, 2_000),
          model: String(x.model ?? '').slice(0, 200),
        }))
        .filter((x) => x.id)
        .slice(0, 20);
    }
    if (patch.activeDirectProfile !== undefined) next.activeDirectProfile = asOptionalString(patch.activeDirectProfile, 64) ?? '';
    if (patch.usageQuotas !== undefined && patch.usageQuotas !== null && typeof patch.usageQuotas === 'object' && !Array.isArray(patch.usageQuotas)) {
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(patch.usageQuotas as Record<string, unknown>)) {
        const n = typeof v === 'number' ? v : Number(v);
        if (k && Number.isFinite(n) && n > 0) out[String(k).slice(0, 64)] = Math.round(n);
      }
      next.usageQuotas = out;
    }
    if (patch.directBaseUrl !== undefined) next.directBaseUrl = asOptionalString(patch.directBaseUrl, 2_000) ?? '';
    if (patch.directApiKey !== undefined) next.directApiKey = asOptionalString(patch.directApiKey, 2_000) ?? '';
    if (patch.directModel !== undefined) next.directModel = asOptionalString(patch.directModel, 200) ?? '';
    if (patch.defaultModel !== undefined) next.defaultModel = asOptionalString(patch.defaultModel, 200) ?? '';
    if (patch.defaultProvider !== undefined && isProviderId(patch.defaultProvider)) {
      next.defaultProvider = patch.defaultProvider as ProviderId;
    }
    if (typeof patch.maxToolRounds === 'number' && Number.isInteger(patch.maxToolRounds)) {
      next.maxToolRounds = Math.min(200, Math.max(1, patch.maxToolRounds));
    }
    if (typeof patch.commandTimeoutMs === 'number' && Number.isFinite(patch.commandTimeoutMs)) {
      next.commandTimeoutMs = Math.min(3_600_000, Math.max(1_000, Math.round(patch.commandTimeoutMs)));
    }
    if (typeof patch.contextBudgetChars === 'number' && Number.isFinite(patch.contextBudgetChars)) {
      // 8k 以下会明显丢上下文；1M 字符已是超大窗口（≈几十万 token），再大只会把钱烧在没人看的历史上
      next.contextBudgetChars = Math.min(1_000_000, Math.max(8_000, Math.round(patch.contextBudgetChars)));
    }
    if (typeof patch.compactTriggerChars === 'number' && Number.isFinite(patch.compactTriggerChars)) {
      // 太小会动不动就压缩（一条长回复就触发）；太大压缩就形同虚设。4k～1M 之间随便调
      next.compactTriggerChars = Math.min(1_000_000, Math.max(4_000, Math.round(patch.compactTriggerChars)));
    }
    if (typeof patch.automationEnabled === 'boolean') next.automationEnabled = patch.automationEnabled;
    if (typeof patch.desktopNotifications === 'boolean') next.desktopNotifications = patch.desktopNotifications;
    if (typeof patch.notificationPreview === 'boolean') next.notificationPreview = patch.notificationPreview;
    if (patch.theme === 'dark' || patch.theme === 'light' || patch.theme === 'system') next.theme = patch.theme;
    if (patch.logoColor !== undefined) {
      const c = asOptionalString(patch.logoColor, 20) ?? '';
      next.logoColor = /^#[0-9a-f]{6}$/i.test(c) ? c : DEFAULT_SETTINGS.logoColor;
    }
    if (Array.isArray(patch.modelServers)) {
      next.modelServers = patch.modelServers
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.trim())
        .filter(Boolean)
        .slice(0, 20);
    }
    if (Array.isArray(patch.agentFolders)) {
      next.agentFolders = patch.agentFolders
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.trim())
        .filter(Boolean)
        .slice(0, 20);
    }
    if (typeof patch.localDetection === 'boolean') next.localDetection = patch.localDetection;
    if (typeof patch.onboarded === 'boolean') next.onboarded = patch.onboarded;
    if (Array.isArray(patch.customAssistants)) {
      next.customAssistants = patch.customAssistants
        .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
        .map((x) => ({
          id: String(x.id ?? '').slice(0, 64),
          name: String(x.name ?? '').slice(0, 60),
          command: String(x.command ?? '').slice(0, 2_000),
          kind: (x.kind === 'acp' ? 'acp' : 'cli') as 'cli' | 'acp',
        }))
        .filter((x) => x.id && x.name && x.command)
        .slice(0, 20);
    }
    if (patch.bubbleColor !== undefined) {
      const c = asOptionalString(patch.bubbleColor, 20) ?? '';
      next.bubbleColor = /^#[0-9a-f]{6}$/i.test(c) ? c : DEFAULT_SETTINGS.bubbleColor;
    }
    if (patch.locale === 'zh-CN' || patch.locale === 'en') next.locale = patch.locale;
    if (patch.legacyBotRoot !== undefined) next.legacyBotRoot = asOptionalString(patch.legacyBotRoot, 1_000) ?? '';
    if (Array.isArray(patch.enabledPlugins)) next.enabledPlugins = patch.enabledPlugins.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 100)).slice(0, 100);
    if (patch.pluginMarketUrl !== undefined) {
      const url = asOptionalString(patch.pluginMarketUrl, 2_000) ?? '';
      next.pluginMarketUrl = /^https?:\/\//i.test(url) ? url.replace(/\/+$/, '') : '';
    }
    if (typeof patch.automationPort === 'number' && Number.isInteger(patch.automationPort)) {
      next.automationPort = Math.min(65_535, Math.max(1_024, patch.automationPort));
    }
    // 若直接改了地址/密钥/模型，同步进当前 profile（保持两边一致）
    if ((patch.directBaseUrl !== undefined || patch.directApiKey !== undefined || patch.directModel !== undefined) && next.directProfiles.length) {
      const active = next.directProfiles.find((p) => p.id === next.activeDirectProfile) ?? next.directProfiles[0];
      active.baseUrl = next.directBaseUrl;
      active.apiKey = next.directApiKey;
      active.model = next.directModel;
      next.activeDirectProfile = active.id;
    }
    this.db.transact(() => {
      for (const [k, v] of Object.entries(next)) {
        if (JSON.stringify(cur[k as keyof Settings]) === JSON.stringify(v)) continue;
        this.db.run(
          'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          k,
          JSON.stringify(v),
        );
        this.db.dispatch('settings', 'global', 'setting-changed', { key: k, value: v });
      }
    });
    return next;
  }
}
