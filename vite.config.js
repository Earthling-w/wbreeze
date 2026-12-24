import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 纯静态产物：使用相对基址，确保 dist/ 在任意静态托管路径下均可直接访问
export default defineConfig({
  base: './',
  plugins: [react()],
  esbuild: {
    drop: ['debugger'],
    pure: ['console.debug']
  },
  build: {
    target: 'es2020',
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    chunkSizeWarningLimit: 900
  },
  /* 3000 字排版计时用例对 CPU 争用敏感：文件串行执行，避免并行假超时。 */
  test: {
    fileParallelism: false
  }
});
