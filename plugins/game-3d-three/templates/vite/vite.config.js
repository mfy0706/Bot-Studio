// 交付前把这个工程的产物跑一遍：npm run build 必须退出码 0。
// base: './' 让产物能放到任意子目录（Electron / 静态托管 / itch.io 都能用）。
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 1600,
  },
});
