import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
export default defineConfig({
  base: './', plugins: [react()],
  resolve: { alias: { 'socket.io-client': path.resolve('../shims/socket.io-client.js') } },
  build: { outDir: '../../dist', emptyOutDir: false, target: 'es2022', rollupOptions: { input: ['index.html', 'client.html'] } },
});
