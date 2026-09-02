import { sveltekit } from '@sveltejs/kit/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, loadEnv, type Plugin } from 'vite';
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

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const port = Number(env.PORT || process.env.PORT) || 5173;

  return {
    plugins: [envHardwareSyncPlugin(), sveltekit(), basicSsl()],
    server: {
      host: '0.0.0.0',
      port: port
    }
  };
});
