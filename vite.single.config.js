import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const PRIMARY_NAME = '写清风-WBreeze-v3.9-离线体验版.html';
const OBSOLETE_HTMLS = [
  '写清风-WBreeze-v3.4-离线体验版.html',
  '写清风-WBreeze-v3.3-离线体验版.html',
  '写清风-WBreeze-v3.2-离线体验版.html',
  '写清风-WBreeze-v3.1-离线体验版.html',
  '写清风-WBreeze-v3.0-离线体验版.html',
  '写清风-WBreeze-v1.21-离线体验版.html',
  '写清风-WBreeze-离线体验版.html'
];

/** v3.2 单文件产物改名，仅保留单份权威离线包（消除 3x 重复体积膨胀） */
function singleFileOutput() {
  return {
    name: 'wbreeze-single-output',
    closeBundle() {
      const built = resolve(root, 'dist-single', 'index.html');
      const renamed = resolve(root, 'dist-single', PRIMARY_NAME);
      if (existsSync(built)) renameSync(built, renamed);
      if (existsSync(renamed)) {
        const evidenceDir = resolve(root, 'docs', 'competition_evidence');
        mkdirSync(evidenceDir, { recursive: true });
        for (const stale of OBSOLETE_HTMLS) {
          const p = resolve(evidenceDir, stale);
          if (existsSync(p)) rmSync(p, { force: true });
        }
        copyFileSync(renamed, resolve(evidenceDir, PRIMARY_NAME));
      }
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), viteSingleFile(), singleFileOutput()],
  esbuild: {
    drop: ['debugger'],
    pure: ['console.debug']
  },
  build: {
    target: 'es2020',
    outDir: 'dist-single',
    assetsDir: 'assets',
    sourcemap: false,
    cssCodeSplit: false,
    /* 单文件离线包内联 W4-Personal + W4-Variants 双 WOFF2 字库，零外部网络请求 */
    assetsInlineLimit: 12 * 1024 * 1024,
    chunkSizeWarningLimit: 2500
  }
});
