import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { handleTcmApi } from './src/server/tcmApi';

function tcmApiPlugin(): Plugin {
  return {
    name: 'tcm-api-server',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        handleTcmApi(req, res, next);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tcmApiPlugin()],
  optimizeDeps: {
    include: ['pdf-lib', 'jszip', 'lucide-react'],
  },
});

