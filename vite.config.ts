import { sveltekit } from '@sveltejs/kit/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, type Plugin } from 'vite';
import { syncEnvToHardware } from './scripts/sync-env.js';

function envHardwareSyncPlugin(): Plugin {
  return {
    name: 'vite-plugin-env-hardware-sync',
    buildStart() {
      syncEnvToHardware();
    },
    handleHotUpdate(ctx) {
      if (ctx.file.endsWith('.env')) {
        syncEnvToHardware();
      }
    }
  };
}

export default defineConfig({
  plugins: [envHardwareSyncPlugin(), sveltekit(), basicSsl()],
  server: {
    host: '0.0.0.0',
    port: 5173
  }
});
