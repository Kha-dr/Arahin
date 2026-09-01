import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';
import { syncEnvToHardware } from './sync-env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const PACKAGE_JSON_PATH = path.join(ROOT_DIR, 'package.json');
const VERSION_CONFIG_PATH = path.join(ROOT_DIR, 'src', 'lib', 'config', 'versionConfig.ts');
const FIRMWARE_CONFIG_PATH = path.join(ROOT_DIR, 'hardware', 'esp32', 'src', 'Config.h');
const ZEPPOS_CONFIG_PATH = path.join(ROOT_DIR, 'hardware', 'zeppos', 'shared', 'Config.js');
const ZEPPOS_APP_JSON_PATH = path.join(ROOT_DIR, 'hardware', 'zeppos', 'app.json');

function parseSemver(verStr) {
  const match = verStr.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    throw new Error(`Invalid semver version string: "${verStr}". Expected format: X.Y.Z (e.g. 1.1.0)`);
  }
  return {
    major: parseInt(match[1], 10),
    minor: parseInt(match[2], 10),
    patch: parseInt(match[3], 10),
    versionStr: `${match[1]}.${match[2]}.${match[3]}`,
    protocolStr: `${match[1]}.${match[2]}`,
    protocolHex: `0x${parseInt(match[1], 10).toString(16).padStart(2, '0').toUpperCase()}`
  };
}

function getNextVersion(currentVer, bumpType) {
  const parsed = parseSemver(currentVer);
  if (bumpType === 'major') {
    return `${parsed.major + 1}.0.0`;
  } else if (bumpType === 'minor') {
    return `${parsed.major}.${parsed.minor + 1}.0`;
  } else if (bumpType === 'patch') {
    return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  } else {
    // Direct version passed (e.g. "1.2.0")
    return parseSemver(bumpType).versionStr;
  }
}

async function main() {
  const arg = process.argv[2] || 'patch';

  console.log('\n======================================================');
  console.log('       Kilas Arahin Automatic Version Synchronizer    ');
  console.log('======================================================\n');

  // 1. Read current package.json version
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf-8'));
  const currentVersion = pkg.version || '1.0.0';
  const targetVersion = getNextVersion(currentVersion, arg);
  const semver = parseSemver(targetVersion);
  const today = new Date().toISOString().split('T')[0];

  console.log(`📌 Current Version: v${currentVersion}`);
  console.log(`🚀 Bumping to:      v${semver.versionStr} (Protocol v${semver.protocolStr})\n`);

  // 2. Update package.json
  pkg.version = semver.versionStr;
  fs.writeFileSync(PACKAGE_JSON_PATH, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
  console.log(`✅ [1/3] Updated package.json -> v${semver.versionStr}`);

  // 3. Update src/lib/config/versionConfig.ts
  if (fs.existsSync(VERSION_CONFIG_PATH)) {
    let content = fs.readFileSync(VERSION_CONFIG_PATH, 'utf-8');
    content = content.replace(/export const APP_VERSION = '[^']+';/, `export const APP_VERSION = '${semver.versionStr}';`);
    content = content.replace(/export const PROTOCOL_VERSION = '[^']+';/, `export const PROTOCOL_VERSION = '${semver.protocolStr}';`);
    content = content.replace(/export const TARGET_FIRMWARE_VERSION = '[^']+';/, `export const TARGET_FIRMWARE_VERSION = '${semver.versionStr}';`);
    content = content.replace(/firmwareVersion:\s*'[^']+',/, `firmwareVersion: '${semver.versionStr}',`);
    content = content.replace(/protocolVersion:\s*'[^']+',/, `protocolVersion: '${semver.protocolStr}',`);
    content = content.replace(/releaseDate:\s*'[^']+',/, `releaseDate: '${today}',`);
    fs.writeFileSync(VERSION_CONFIG_PATH, content, 'utf-8');
    console.log(`✅ [2/3] Updated src/lib/config/versionConfig.ts -> v${semver.versionStr} (Protocol v${semver.protocolStr})`);
  }

  // 4. Update hardware/esp32/src/Config.h
  if (fs.existsSync(FIRMWARE_CONFIG_PATH)) {
    let content = fs.readFileSync(FIRMWARE_CONFIG_PATH, 'utf-8');
    content = content.replace(/#define KILAS_FIRMWARE_VERSION_STR\s+"[^"]+"/, `#define KILAS_FIRMWARE_VERSION_STR     "${semver.versionStr}"`);
    content = content.replace(/#define KILAS_PROTOCOL_VERSION\s+0x[0-9a-fA-F]+/, `#define KILAS_PROTOCOL_VERSION         ${semver.protocolHex}`);
    content = content.replace(/#define KILAS_FW_VERSION_MAJOR\s+\d+/, `#define KILAS_FW_VERSION_MAJOR         ${semver.major}`);
    content = content.replace(/#define KILAS_FW_VERSION_MINOR\s+\d+/, `#define KILAS_FW_VERSION_MINOR         ${semver.minor}`);
    content = content.replace(/#define KILAS_FW_VERSION_PATCH\s+\d+/, `#define KILAS_FW_VERSION_PATCH         ${semver.patch}`);
    fs.writeFileSync(FIRMWARE_CONFIG_PATH, content, 'utf-8');
    console.log(`✅ [3/4] Updated hardware/esp32 Config.h -> v${semver.versionStr} (${semver.major}.${semver.minor}.${semver.patch})`);
  }

  // 5. Update hardware/zeppos/shared/Config.js and app.json
  if (fs.existsSync(ZEPPOS_CONFIG_PATH)) {
    let content = fs.readFileSync(ZEPPOS_CONFIG_PATH, 'utf-8');
    content = content.replace(/export const ZEPP_APP_VERSION = '[^']+';/, `export const ZEPP_APP_VERSION = '${semver.versionStr}';`);
    content = content.replace(/export const ZEPP_PROTOCOL_VERSION = '[^']+';/, `export const ZEPP_PROTOCOL_VERSION = '${semver.protocolStr}';`);
    fs.writeFileSync(ZEPPOS_CONFIG_PATH, content, 'utf-8');
  }
  if (fs.existsSync(ZEPPOS_APP_JSON_PATH)) {
    let content = fs.readFileSync(ZEPPOS_APP_JSON_PATH, 'utf-8');
    content = content.replace(/"name":\s*"[^"]+"/, `"name": "${semver.versionStr}"`);
    fs.writeFileSync(ZEPPOS_APP_JSON_PATH, content, 'utf-8');
    console.log(`✅ [4/4] Updated hardware/zeppos -> v${semver.versionStr} (Protocol v${semver.protocolStr})`);
  }

  // 6. Sync environment variables (.env) to hardware configs
  syncEnvToHardware();

  // 7. Automatically re-compile / update firmware binaries
  console.log('\n📦 Re-building firmware production binaries for static/firmware/...');
  try {
    execSync('node scripts/build-firmware.js', { stdio: 'inherit', cwd: ROOT_DIR });
  } catch (err) {
    console.warn('⚠️ Note: Firmware build skipped or failed:', err.message);
  }

  console.log(`\n🎉 Version synchronization complete! All components are at v${semver.versionStr}.\n`);
}

main().catch((err) => {
  console.error('Fatal error during version sync:', err);
  process.exit(1);
});
