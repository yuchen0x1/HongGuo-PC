import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Web / PWA 客户端独立 Vite 配置（不复用根目录 vite.config.js，根配置属于 Electron 渲染层）。
const webRoot = fileURLToPath(new URL('.', import.meta.url));
const apiTarget = process.env.HONGGUO_API_TARGET || 'http://127.0.0.1:8787';

export default defineConfig({
  root: webRoot,
  base: './',
  plugins: [react()],
  build: {
    outDir: '../dist-web',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 5175,
    strictPort: true,
  },
});
