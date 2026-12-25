import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const apiOrigin = process.env.VITE_API_ORIGIN ?? 'http://127.0.0.1:3001';

export default defineConfig({
  plugins: [react()],
  define: {
    global: 'globalThis',
  },
  resolve: {
    alias: {
      buffer: 'buffer',
      'node:buffer': 'buffer',
    },
  },
  optimizeDeps: {
    include: ['buffer'],
  },
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks: {
          solana: [
            '@solana/web3.js',
            '@solana/wallet-adapter-base',
            '@solana/wallet-adapter-phantom',
            '@solana/wallet-adapter-solflare',
            '@solana/wallet-adapter-react',
            '@solana/wallet-adapter-react-ui',
          ],
          'solana-kit': ['@solana/kit'],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: apiOrigin,
        changeOrigin: true,
      },
      '/llms.txt': {
        target: apiOrigin,
        changeOrigin: true,
      },
      '/openapi.json': {
        target: apiOrigin,
        changeOrigin: true,
      },
      '/SKILL.md': {
        target: apiOrigin,
        changeOrigin: true,
      },
      '/.well-known': {
        target: apiOrigin,
        changeOrigin: true,
      },
      '/mcp': {
        target: apiOrigin,
        changeOrigin: true,
      },
    },
  },
});
