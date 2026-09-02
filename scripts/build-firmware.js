import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT_DIR = path.resolve(__dirname, "..");
const FIRMWARE_DIR = path.join(ROOT_DIR, "hardware", "esp32");
const OUTPUT_DIR = path.join(ROOT_DIR, "static", "firmware");

const TARGETS = [
  {
    env: "esp32_gc9a01_round",
    output: "kilas_arahin_gc9a01_round.bin",
    name: '1.28" Circular GC9A01 LCD',
  },
  // { env: 'esp32_gc9a01_touch', output: 'kilas_arahin_gc9a01_touch.bin', name: '1.28" Circular GC9A01 Touch' },
  // { env: 'esp32_ssd1306_oled', output: 'kilas_arahin_ssd1306_oled.bin', name: '0.96" SSD1306 OLED' },
  // { env: 'esp32_st7789_rect',  output: 'kilas_arahin_st7789_rect.bin',  name: '1.3" ST7789 IPS LCD' }
];

function isPioInstalled() {
  try {
    execSync("pio --version", { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

async function main() {
  console.log("\n======================================================");
  console.log("       Kilas Arahin Firmware Production Builder       ");
  console.log("======================================================\n");

  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

  const pioAvailable = isPioInstalled();

  if (pioAvailable) {
    console.log(
      "✅ Found PlatformIO CLI (pio). Building firmware binaries for all targets...\n",
    );

    for (const target of TARGETS) {
      console.log(`🔨 Building [${target.env}] for ${target.name}...`);
      try {
        execSync(`pio run -d "${FIRMWARE_DIR}" -e ${target.env}`, {
          stdio: "inherit",
        });

        const srcBin = path.join(
          FIRMWARE_DIR,
          ".pio",
          "build",
          target.env,
          "firmware.bin",
        );
        const destBin = path.join(OUTPUT_DIR, target.output);

        if (fs.existsSync(srcBin)) {
          fs.copyFileSync(srcBin, destBin);
          const sizeKb = (fs.statSync(destBin).size / 1024).toFixed(1);
          console.log(
            `✨ Success: ${target.output} (${sizeKb} KB) -> static/firmware/\n`,
          );
        } else {
          console.warn(`⚠️ Warning: Compiled binary not found at ${srcBin}\n`);
        }
      } catch (err) {
        console.error(`❌ Failed to compile ${target.env}:`, err.message);
        if (process.env.CI) {
          throw new Error(`Firmware compilation failed for ${target.env}`);
        }
      }
    }
  } else {
    console.log("ℹ️  PlatformIO CLI (pio) is not found in your system PATH.");
    console.log("   To build real production binaries:");
    console.log("   1. Install PlatformIO: pip install platformio");
    console.log("   2. Re-run: npm run build:firmware\n");
    console.log(
      "📦 Creating mock/placeholder firmware binaries in static/firmware/ for Web Flasher preview...",
    );

    for (const target of TARGETS) {
      const destBin = path.join(OUTPUT_DIR, target.output);
      if (!fs.existsSync(destBin)) {
        // ESP32 Magic Header byte 0xE9 + padding
        const dummyHeader = Buffer.from([
          0xe9, 0x03, 0x02, 0x20, 0x40, 0x08, 0x00, 0x00,
        ]);
        const dummyPayload = Buffer.alloc(1024 * 16, 0xff);
        const combined = Buffer.concat([dummyHeader, dummyPayload]);
        fs.writeFileSync(destBin, combined);
        console.log(
          `   Created placeholder: ${target.output} (${(combined.length / 1024).toFixed(1)} KB)`,
        );
      } else {
        const sizeKb = (fs.statSync(destBin).size / 1024).toFixed(1);
        console.log(
          `   Existing file preserved: ${target.output} (${sizeKb} KB)`,
        );
      }
    }
  }

  console.log(
    "\n🎉 Firmware build task complete! Files ready in static/firmware/\n",
  );
}

main().catch((err) => {
  console.error("Fatal build error:", err);
  process.exit(1);
});
