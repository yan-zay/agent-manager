import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'

const backendUrl = process.env.VITE_BACKEND_URL || 'http://localhost:3001'
const frontendPort = Number(process.env.AI_FACTORY_FRONTEND_PORT || '5173')
const frontendOrigin = `http://localhost:${frontendPort}`

export default defineConfig({
  plugins: [
    vue(),
    AutoImport({
      resolvers: [ElementPlusResolver()],
      imports: ['vue', 'vue-router'],
      dts: 'src/auto-imports.d.ts',
    }),
    Components({
      resolvers: [ElementPlusResolver()],
      dts: 'src/components.d.ts',
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vue-vendor': ['vue', 'vue-router'],
        },
      },
    },
  },
  server: {
    port: frontendPort,
    proxy: {
      '/api': {
        target: backendUrl,
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', proxyReq => proxyReq.setHeader('origin', frontendOrigin))
        },
      },
      '/socket.io': {
        target: backendUrl,
        changeOrigin: true,
        ws: true,
        configure(proxy) {
          proxy.on('proxyReqWs', proxyReq => proxyReq.setHeader('origin', frontendOrigin))
        },
      },
    },
  },
})
