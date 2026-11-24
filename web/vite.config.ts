import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [solid(), tailwindcss()],
  server: {
    port: 5173,
    // Brick 2: uncomment when Go daemon is running on :7777
    // proxy: {
    //   '/api': {
    //     target: 'http://127.0.0.1:7777',
    //     changeOrigin: true,
    //   },
    //   '/ws': {
    //     target: 'ws://127.0.0.1:7777',
    //     ws: true,
    //   },
    // },
  },
});
