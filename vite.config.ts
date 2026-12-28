import { sveltekit } from '@sveltejs/kit/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const port = Number(env.PORT || process.env.PORT) || 5173;

  return {
    plugins: [sveltekit(), basicSsl()],
    server: {
      host: '0.0.0.0',
      port: port
    }
  };
});
