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
    board: "waveshare_s3_amoled_175",
    output: "arahin_waveshare_s3_amoled_175.bin",
    name: "Waveshare ESP32-S3-Touch-AMOLED-1.75",
  },
];

function isIdfInstalled() {
  try {
    execSync("idf.py --version", { stdio: "pipe" });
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

  const idfAvailable = isIdfInstalled();

  if (idfAvailable) {
    console.log(
      "✅ Found ESP-IDF CLI (idf.py). Building firmware binaries for all targets...\n",
    );

    for (const target of TARGETS) {
      console.log(`🔨 Building [${target.board}] for ${target.name}...`);
      try {
        execSync(
          `python3 package_firmware.py build --board ${target.board} --build --sync-web`,
          {
            cwd: FIRMWARE_DIR,
            stdio: "inherit",
          },
        );
      } catch (err) {
        console.error(`❌ Failed to compile ${target.board}:`, err.message);
        if (process.env.CI) {
          throw new Error(`Firmware compilation failed for ${target.board}`);
        }
      }
    }
  } else {
    console.log("ℹ️  ESP-IDF CLI (idf.py) is not found in your system PATH.");
    console.log("   To build real production binaries:");
    console.log("   1. Run inside ESP-IDF container: BOARD=waveshare_s3_amoled_175 docker compose run --rm firmware");
    console.log("   2. Or with ESP-IDF sourced: python3 hardware/esp32/package_firmware.py build --board waveshare_s3_amoled_175 --build --sync-web\n");

    for (const target of TARGETS) {
      const destBin = path.join(OUTPUT_DIR, target.output);
      if (fs.existsSync(destBin)) {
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
