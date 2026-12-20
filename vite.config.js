import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  envDir: '..',                       // reads VITE_DISCORD_CLIENT_ID from the root .env
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    port: 5173,
    allowedHosts: true,               // lets the cloudflared tunnel host through
    hmr: { clientPort: 443 },         // hot reload through the HTTPS tunnel
    proxy: {
      '/api': { target: 'http://localhost:3001', changeOrigin: true, ws: true }
    }
  }
});
