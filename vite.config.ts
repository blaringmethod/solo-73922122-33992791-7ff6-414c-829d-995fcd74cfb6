import { defineConfig } from 'vite';

// 校样页开发服务器：容器/本地均监听所有网卡，便于 Docker Compose 端口映射。
export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: false,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
