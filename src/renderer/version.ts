// 应用版本号由 vite.config.ts 在构建时注入，避免界面里写死导致版本对不上
declare const __APP_VERSION__: string;
export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';
