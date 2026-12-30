import { execSync } from 'node:child_process';
import { sveltekit } from '@sveltejs/kit/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig, loadEnv } from 'vite';

function resolveAppVersion(envVersion?: string): string {
  const trimmed = envVersion?.trim();
  if (trimmed) {
    return /^\d+\.\d+/.test(trimmed) ? `v${trimmed}` : trimmed;
  }

  try {
    const raw = execSync('git describe --tags --always', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();

    if (/^v?\d+\.\d+/.test(raw)) {
      return raw.startsWith('v') ? raw : `v${raw}`;
    }
    if (/^[0-9a-f]{7,}$/i.test(raw)) {
      return `dev-${raw.slice(0, 7)}`;
    }
    return raw || 'dev';
  } catch {
    return 'dev';
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const port = Number(env.PORT || process.env.PORT) || 5173;

  return {
    plugins: [sveltekit(), basicSsl()],
    define: {
      __APP_VERSION__: JSON.stringify(resolveAppVersion(env.APP_VERSION || process.env.APP_VERSION))
    },
    server: {
      host: '0.0.0.0',
      port: port,
      fs: {
        allow: ['hardware']
      }
    }
  };
});
