import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: process.env.VITE_BASE || '/',
  plugins: [
    solid(),
    tailwindcss(),
    {
      name: 'harbor-hosted-umami',
      transformIndexHtml() {
        if (process.env.VITE_HOSTED !== '1') return [];
        return [
          {
            tag: 'script',
            attrs: {
              defer: true,
              src: 'https://cloud.umami.is/script.js',
              'data-website-id': '17effa21-8dd3-4992-af5e-b51e2f83e7f9',
              'data-domains': 'nikhilsahani.com',
            },
            injectTo: 'head',
          },
        ];
      },
    },
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@xterm/')) {
            return 'xterm';
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:7777',
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyRes', (proxyRes, req, res) => {
            const contentType = String(proxyRes.headers['content-type'] ?? '');
            const isSSE = contentType.includes('text/event-stream');
            const finishClient = () => {
              if (!res.writableEnded) {
                res.end();
              }
            };
            proxyRes.on('aborted', finishClient);
            proxyRes.on('error', finishClient);
            if (isSSE) {
              proxyRes.on('close', finishClient);
            }
            req.on('close', () => {
              if (!proxyRes.destroyed) {
                proxyRes.destroy();
              }
            });
          });
        },
      },
      '/ws': {
        target: 'ws://127.0.0.1:7777',
        ws: true,
      },
    },
  },
});
