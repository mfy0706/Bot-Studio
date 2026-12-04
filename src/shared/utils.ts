import { randomUUID } from 'node:crypto';

export const newId = (prefix: string) => `${prefix}-${randomUUID()}`;
export const now = () => new Date().toISOString();

export { ACCESS_LABELS, PROVIDER_LABELS, isAccessLevel, isProviderId, asString, asOptionalString, asStringArray } from './labels.js';
