import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import fs from 'node:fs';
import path from 'node:path';

function copyStaticPwaAssets(): Plugin {
  return {
    name: 'copy-static-pwa-assets',
    writeBundle() {
      const rootDir = process.cwd();
      const outDir = path.resolve(rootDir, 'dist');
      for (const fileName of ['style.css']) {
        const src = path.join(rootDir, fileName);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(outDir, fileName));
        }
      }
      const assetsSrc = path.join(rootDir, 'assets');
      const assetsDest = path.join(outDir, 'assets');
      if (fs.existsSync(assetsSrc)) {
        fs.cpSync(assetsSrc, assetsDest, { recursive: true });
      }
    },
  };
}

export default defineConfig({
  plugins: [
    copyStaticPwaAssets(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'assets/nahla-icon.svg',
        'assets/nahla-icon-maskable.svg',
        'assets/nahla-icon-180.png',
        'assets/nahla-icon-192.png',
        'assets/nahla-icon-512.png',
        'assets/nahla-icon-maskable-512.png',
        'assets/nahla-mark.png',
        'assets/nahla-word.png',
        'assets/Capture.PNG',
      ],
      manifest: {
        id: '/',
        name: 'NAHLA — Ruang untuk Cerita',
        short_name: 'NAHLA',
        description: 'Simpan foto dan cerita berhargamu, lalu temukan kembali kapan saja.',
        lang: 'id',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait-primary',
        background_color: '#eef2ee',
        theme_color: '#eef2ee',
        icons: [
          {
            src: '/assets/nahla-icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/assets/nahla-icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/assets/nahla-icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: '/assets/nahla-icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        cleanupOutdatedCaches: true,
        navigateFallback: '/index.html',
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'gstatic-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
      devOptions: {
        enabled: true,
        type: 'module',
      },
    }),
  ],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
