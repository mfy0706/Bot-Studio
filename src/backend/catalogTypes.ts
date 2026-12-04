// Catalog 能探测的驱动形状（各适配器用自己的方法名，这里统一成 status()）
import type { ProviderAdapter, ProviderId } from '../shared/types.js';

export interface ProviderStatusResult {
  login: 'ok' | 'required' | 'unknown';
  detail?: string;
  version?: string;
  models?: Array<{ id: string; label?: string; isDefault?: boolean }>;
  modelsReason?: string;
}

export interface CatalogEntry extends ProviderAdapter {
  id: ProviderId;
  status(): Promise<ProviderStatusResult>;
}
