import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const ENV_PATH = path.join(ROOT_DIR, '.env');
const ESP32_CONFIG_PATH = path.join(ROOT_DIR, 'hardware', 'esp32', 'src', 'Config.h');
const ZEPPOS_CONFIG_PATH = path.join(ROOT_DIR, 'hardware', 'zeppos', 'shared', 'Config.js');

export function getPwaUrlFromEnv() {
  let pwaUrl = process.env.PUBLIC_PWA_URL || process.env.PWA_URL;

  if (!pwaUrl && fs.existsSync(ENV_PATH)) {
    const envContent = fs.readFileSync(ENV_PATH, 'utf-8');
    const match = envContent.match(/^PUBLIC_PWA_URL\s*=\s*['"]?([^'"\r\n]+)['"]?/m) ||
                  envContent.match(/^PWA_URL\s*=\s*['"]?([^'"\r\n]+)['"]?/m);
    if (match) {
      pwaUrl = match[1].trim();
    }
  }

  if (!pwaUrl) {
    pwaUrl = 'https://arahin.pages.dev';
  }

  // Derive domain/hostname
  let domain = 'arahin.pages.dev';
  try {
    const parsed = new URL(pwaUrl.startsWith('http') ? pwaUrl : `https://${pwaUrl}`);
    domain = parsed.host || parsed.hostname;
  } catch {
    domain = pwaUrl.replace(/^https?:\/\//, '').split('/')[0];
  }

  return { pwaUrl, domain };
}

export function syncEnvToHardware() {
  const { pwaUrl, domain } = getPwaUrlFromEnv();
  console.log(`🌐 Synchronizing environment PWA URL: ${pwaUrl} (${domain})`);

  // 1. Sync hardware/esp32/src/Config.h
  if (fs.existsSync(ESP32_CONFIG_PATH)) {
    let content = fs.readFileSync(ESP32_CONFIG_PATH, 'utf-8');
    content = content.replace(
      /#define PWA_WEBSITE_URL\s+"[^"]*"/,
      `#define PWA_WEBSITE_URL                "${pwaUrl}"`
    );
    content = content.replace(
      /#define PWA_DISPLAY_DOMAIN_STR\s+"[^"]*"/,
      `#define PWA_DISPLAY_DOMAIN_STR         "${domain}"`
    );
    fs.writeFileSync(ESP32_CONFIG_PATH, content, 'utf-8');
    console.log(`  ✅ Synced -> hardware/esp32/src/Config.h`);
  }

  // 2. Sync hardware/zeppos/shared/Config.js
  if (fs.existsSync(ZEPPOS_CONFIG_PATH)) {
    let content = fs.readFileSync(ZEPPOS_CONFIG_PATH, 'utf-8');
    content = content.replace(
      /PWA_WEBSITE_URL:\s*'[^']*'/,
      `PWA_WEBSITE_URL: '${pwaUrl}'`
    );
    content = content.replace(
      /PWA_DISPLAY_DOMAIN:\s*'[^']*'/,
      `PWA_DISPLAY_DOMAIN: '${domain}'`
    );
    fs.writeFileSync(ZEPPOS_CONFIG_PATH, content, 'utf-8');
    console.log(`  ✅ Synced -> hardware/zeppos/shared/Config.js`);
  }
}

// Run directly if invoked as CLI script
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  syncEnvToHardware();
}
