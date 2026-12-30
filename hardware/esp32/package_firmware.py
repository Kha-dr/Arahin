#!/usr/bin/env python3
"""
Arahin - Firmware Packaging Tool
Merges ESP32-S3 bootloader, partition table, and app binary into a 0x0 factory image.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import struct
import subprocess
import sys

DEFAULT_BOARD_ID = "waveshare_s3_amoled_175"
APP_BIN_NAME = "arahin.bin"


def find_bin(build_dir: Path, *names: str) -> Path:
    for n in names:
        p = build_dir / n
        if p.is_file():
            return p
    raise FileNotFoundError(f"Binary not found in {build_dir}: {names}")


def get_esptool_cmd() -> list[str]:
    for name in ["esptool.py", "esptool", "esptool.exe"]:
        p = shutil.which(name)
        if p:
            return [sys.executable, p] if p.lower().endswith(".py") else [p]
    return [sys.executable, "-m", "esptool"]


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build and merge Arahin ESP-IDF binaries into a single 0x0 factory image"
    )
    parser.add_argument(
        "build_dir",
        nargs="?",
        default="build",
        help="Directory of build output (default: 'build')",
    )
    parser.add_argument(
        "-o",
        "--output",
        default=None,
        help="Name of the factory binary file (default: resolved from boards.json or 'arahin.bin')",
    )
    parser.add_argument(
        "--chip",
        default=None,
        help="ESP chip type (default: resolved from boards.json or 'esp32s3')",
    )
    parser.add_argument(
        "--flash-size",
        default=None,
        help="Flash size (e.g. '8MB', '16MB'; resolved from boards.json if omitted)",
    )
    parser.add_argument(
        "--board",
        default=None,
        help="Board ID or name from boards/boards.json",
    )
    parser.add_argument(
        "--build",
        action="store_true",
        help="Compile the project using idf.py before merging binaries",
    )
    parser.add_argument(
        "--clean",
        action="store_true",
        help="Perform a clean rebuild (delete build_dir and set-target before building)",
    )
    parser.add_argument(
        "--sync-web",
        action="store_true",
        help="Copy boards.json, merged 0x0 factory binary, OTA binary, and ota_manifest.json to ../../static/firmware/",
    )
    parser.add_argument(
        "--dev-metrics",
        action="store_true",
        help="Enable CONFIG_ARAHIN_DEV_METRICS via sdkconfig.dev_metrics (dev builds only)",
    )
    parser.add_argument(
        "--extra-idf-args",
        default="",
        help="Extra CMake/IDF arguments forwarded to idf.py via shlex.split",
    )
    parser.add_argument(
        "--version",
        default=None,
        help="Override firmware semver (e.g. '1.2.3' or 'v1.2.3'; defaults to env/git tag/ble_arahin.h)",
    )
    return parser.parse_args(argv)


def load_boards_catalog() -> list[dict]:
    boards_json = Path(__file__).parent / "boards" / "boards.json"
    if boards_json.is_file():
        try:
            catalog = json.loads(boards_json.read_text(encoding="utf-8"))
            return catalog.get("boards", [])
        except Exception as exc:
            sys.stderr.write(f"[package_firmware] Failed to parse {boards_json}: {exc}\n")
            return []
    return []


def find_board_entry(
    board_query: str | None,
    output_name: str | None = None,
) -> dict | None:
    boards = load_boards_catalog()
    if board_query:
        for b in boards:
            if board_query in (b.get("id"), b.get("name")):
                return b
    if output_name:
        for b in boards:
            if output_name in (b.get("output_bin"), b.get("binary")):
                return b
    if len(boards) == 1 and not board_query and not output_name:
        return boards[0]
    return None


def resolve_board_flash_size(
    board_query: str | None,
    output_name: str | None,
    explicit_flash_size: str | None,
) -> str:
    if explicit_flash_size:
        return explicit_flash_size

    entry = find_board_entry(board_query, output_name)
    if entry and entry.get("flash_size"):
        return entry["flash_size"]

    return "8MB"


def parse_flash_size_bytes(flash_size_str: str) -> int:
    m = re.match(r"^\s*(\d+)\s*([KMGT]?B?)\s*$", flash_size_str.strip(), re.IGNORECASE)
    if not m:
        raise ValueError(f"Unsupported flash size format: {flash_size_str}")
    val = int(m.group(1))
    unit = m.group(2).upper()
    if unit in ("M", "MB"):
        return val * 1024 * 1024
    if unit in ("K", "KB"):
        return val * 1024
    if unit in ("G", "GB"):
        return val * 1024 * 1024 * 1024
    return val


def adjust_partition_table_for_flash_size(pt_path: Path, flash_size_bytes: int) -> None:
    raw = bytearray(pt_path.read_bytes())
    storage_entry_off = None
    storage_offset = 0
    old_storage_size = 0
    md5_entry_off = None

    for off in range(0, len(raw) - 31, 32):
        magic0, magic1 = raw[off], raw[off + 1]
        if magic0 == 0xAA and magic1 == 0x50:
            p_offset, p_size = struct.unpack_from("<II", raw, off + 4)
            label_bytes = raw[off + 12 : off + 28]
            label = label_bytes.split(b"\x00", 1)[0].decode("ascii", errors="ignore")
            if label == "storage":
                storage_entry_off = off
                storage_offset = p_offset
                old_storage_size = p_size
        elif magic0 == 0xEB and magic1 == 0xEB:
            md5_entry_off = off
            break
        elif magic0 == 0xFF and magic1 == 0xFF:
            break

    if storage_entry_off is None:
        return

    new_storage_size = flash_size_bytes - storage_offset
    if new_storage_size <= 0 or (new_storage_size % 4096) != 0:
        raise ValueError(
            f"Invalid calculated storage size {new_storage_size} bytes "
            f"(flash_size={flash_size_bytes}, storage_offset=0x{storage_offset:X})"
        )

    if new_storage_size == old_storage_size:
        print(
            f"[package_firmware] Partition 'storage' @ 0x{storage_offset:X} "
            f"already sized to {new_storage_size // 1024}K ({new_storage_size / (1024 * 1024):.2f} MB)"
        )
        return

    struct.pack_into("<I", raw, storage_entry_off + 8, new_storage_size)
    if md5_entry_off is not None:
        digest = hashlib.md5(bytes(raw[:md5_entry_off])).digest()
        raw[md5_entry_off + 16 : md5_entry_off + 32] = digest

    pt_path.write_bytes(bytes(raw))
    print(
        f"[package_firmware] Adjusted partition 'storage' @ 0x{storage_offset:X}: "
        f"{old_storage_size // 1024}K -> {new_storage_size // 1024}K "
        f"({new_storage_size / (1024 * 1024):.2f} MB)"
    )


def resolve_flash_segments(build_dir: Path) -> list[str]:
    flasher_args_path = build_dir / "flasher_args.json"
    if flasher_args_path.is_file():
        data = json.loads(flasher_args_path.read_text(encoding="utf-8"))
        flash_files = data.get("flash_files", {})
        if flash_files:
            sorted_entries = sorted(
                flash_files.items(),
                key=lambda kv: int(kv[0], 16),
            )
            segments: list[str] = []
            for offset_str, rel_path in sorted_entries:
                bin_path = build_dir / rel_path
                if not bin_path.is_file():
                    raise FileNotFoundError(f"Binary not found: {bin_path}")
                segments.extend([offset_str, str(bin_path)])
            return segments

    bootloader = find_bin(build_dir, "bootloader/bootloader.bin", "bootloader.bin")
    partition_table = find_bin(build_dir, "partition_table/partition-table.bin", "partition-table.bin")
    app_bin = find_bin(build_dir, APP_BIN_NAME)
    return [
        "0x0", str(bootloader),
        "0x8000", str(partition_table),
        "0x10000", str(app_bin),
    ]


def parse_semver(raw: str | None) -> str | None:
    if not raw:
        return None
    m = re.match(r"^v?(\d+)\.(\d+)\.(\d+)", raw.strip())
    if not m:
        return None
    return f"{int(m[1])}.{int(m[2])}.{int(m[3])}"


def read_firmware_version(
    firmware_dir: Path,
    override: str | None = None,
    fallback: str = "1.1.0",
) -> str:
    for raw in (override, os.environ.get("FW_VERSION"), os.environ.get("GITHUB_REF_NAME")):
        parsed = parse_semver(raw)
        if parsed:
            return parsed

    try:
        git_tag = subprocess.check_output(
            ["git", "describe", "--tags", "--abbrev=0"],
            cwd=str(firmware_dir),
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        parsed = parse_semver(git_tag)
        if parsed:
            return parsed
    except Exception:
        pass

    header = firmware_dir / "components" / "ble_arahin" / "include" / "ble_arahin.h"
    if not header.is_file():
        return fallback
    try:
        text = header.read_text(encoding="utf-8")
        maj = re.search(r"#define\s+FW_MAJ\s+(\d+)", text)
        min_ = re.search(r"#define\s+FW_MIN\s+(\d+)", text)
        pat = re.search(r"#define\s+FW_PAT\s+(\d+)", text)
        if maj and min_ and pat:
            return f"{int(maj.group(1))}.{int(min_.group(1))}.{int(pat.group(1))}"
    except Exception as exc:
        sys.stderr.write(f"[package_firmware] Failed to read firmware version from {header}: {exc}\n")
    return fallback


def update_ota_manifest(
    firmware_dir: Path,
    build_dir: Path,
    board_id: str,
    board_entry: dict | None,
    ota_bin: Path,
    version: str | None = None,
) -> Path:
    web_manifest_path = (firmware_dir / ".." / ".." / "static" / "firmware" / "ota_manifest.json").resolve()
    build_manifest_path = build_dir / "ota_manifest.json"

    boards_map: dict[str, dict] = {}
    for candidate in (web_manifest_path, build_manifest_path):
        if candidate.is_file():
            try:
                data = json.loads(candidate.read_text(encoding="utf-8"))
                if isinstance(data, dict) and isinstance(data.get("boards"), dict):
                    boards_map.update(data["boards"])
            except Exception as exc:
                sys.stderr.write(f"[package_firmware] Failed to parse {candidate}: {exc}\n")

    ota_bytes = ota_bin.read_bytes()
    sha256_hex = hashlib.sha256(ota_bytes).hexdigest()
    resolved_version = version or read_firmware_version(firmware_dir)

    boards_map[board_id] = {
        "id": board_id,
        "name": (board_entry.get("name") if board_entry else None) or board_id,
        "hardware_type_id": board_entry.get("hardware_type_id") if board_entry else None,
        "version": resolved_version,
        "ota_bin": ota_bin.name,
        "size": len(ota_bytes),
        "sha256": sha256_hex,
    }

    manifest = {"boards": boards_map}
    build_manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(
        f"[package_firmware] Updated {build_manifest_path.name}: "
        f"{board_id} v{resolved_version} ({len(ota_bytes)} bytes, sha256={sha256_hex[:12]}...)"
    )
    return build_manifest_path


def sync_to_web(
    firmware_dir: Path,
    factory_bin: Path,
    ota_bin: Path | None = None,
    ota_manifest: Path | None = None,
) -> None:
    web_fw_dir = (firmware_dir / ".." / ".." / "static" / "firmware").resolve()
    web_fw_dir.mkdir(parents=True, exist_ok=True)

    boards_src = firmware_dir / "boards" / "boards.json"
    if not boards_src.is_file():
        raise FileNotFoundError(f"boards.json not found: {boards_src}")

    boards_dst = web_fw_dir / "boards.json"
    bin_dst = web_fw_dir / factory_bin.name
    shutil.copy2(boards_src, boards_dst)
    shutil.copy2(factory_bin, bin_dst)
    synced = [str(boards_dst), str(bin_dst)]

    if ota_bin and ota_bin.is_file():
        ota_dst = web_fw_dir / ota_bin.name
        shutil.copy2(ota_bin, ota_dst)
        synced.append(str(ota_dst))

    if ota_manifest and ota_manifest.is_file():
        manifest_dst = web_fw_dir / ota_manifest.name
        shutil.copy2(ota_manifest, manifest_dst)
        synced.append(str(manifest_dst))

    print(f"[package_firmware] Synced {', '.join(synced)}")


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    board_query = (
        args.board
        or os.environ.get("BOARD")
        or os.environ.get("BOARD_NAME")
        or DEFAULT_BOARD_ID
    )
    board_entry = find_board_entry(board_query)
    board_id = (board_entry.get("id") if board_entry else None) or board_query

    chip = (
        args.chip
        or (board_entry.get("chip") if board_entry else None)
        or "esp32s3"
    )

    output_name = (
        args.output
        or os.environ.get("FACTORY_BIN")
        or (board_entry.get("output_bin") if board_entry else None)
        or APP_BIN_NAME
    )

    extra_idf_args = (
        args.extra_idf_args
        or os.environ.get("EXTRA_IDF_ARGS")
        or (board_entry.get("extra_idf_args") if board_entry else None)
        or f"-DBOARD_PROFILE={board_id}"
    )

    build_dir = Path(args.build_dir)
    if not build_dir.is_dir() and (Path(__file__).parent / args.build_dir).is_dir():
        build_dir = Path(__file__).parent / args.build_dir
    build_dir = build_dir.resolve()

    target_build_dir = build_dir if build_dir.name == board_id else (build_dir / board_id)

    if not args.build and not target_build_dir.is_dir() and not build_dir.is_dir():
        sys.stderr.write(f"Error: Build directory '{target_build_dir}' not found.\n")
        return 1

    firmware_dir = Path(__file__).resolve().parent
    fw_version = read_firmware_version(firmware_dir, override=args.version)
    defaults_file = firmware_dir / "sdkconfig.defaults"
    local_defaults = firmware_dir / "sdkconfig.local"
    defaults_files = [defaults_file]
    if args.dev_metrics:
        dev_metrics_defaults = firmware_dir / "sdkconfig.dev_metrics"
        if not dev_metrics_defaults.is_file():
            raise FileNotFoundError(f"Dev metrics defaults file not found: {dev_metrics_defaults}")
        defaults_files.append(dev_metrics_defaults)
        print("[package_firmware] Dev metrics enabled (CONFIG_ARAHIN_DEV_METRICS=y)")
    if local_defaults.is_file():
        defaults_files.append(local_defaults)
    defaults_arg = ";".join(str(f.resolve()) for f in defaults_files)

    if args.build:
        target_build_dir.mkdir(parents=True, exist_ok=True)
        target_sdkconfig = target_build_dir / "sdkconfig"

        if target_sdkconfig.is_file():
            target_mtime = target_sdkconfig.stat().st_mtime
            stale_defaults = [
                df.name for df in defaults_files if df.is_file() and df.stat().st_mtime > target_mtime
            ]
            if stale_defaults:
                print(
                    f"[package_firmware] {', '.join(stale_defaults)} is newer than {target_sdkconfig.name}; "
                    f"deleting stale sdkconfig to regenerate for {board_id}"
                )
                target_sdkconfig.unlink()

        extra_args_list = shlex.split(extra_idf_args) if extra_idf_args else []
        config_args = []
        if not any(arg.startswith("-DSDKCONFIG=") or arg == "-DSDKCONFIG" for arg in extra_args_list):
            config_args.append(f"-DSDKCONFIG={str(target_sdkconfig.resolve())}")
        if not any(arg.startswith("-DSDKCONFIG_DEFAULTS=") or arg == "-DSDKCONFIG_DEFAULTS" for arg in extra_args_list):
            config_args.append(f"-DSDKCONFIG_DEFAULTS={defaults_arg}")
        if not any(arg.startswith("-DFW_VERSION=") or arg == "-DFW_VERSION" for arg in extra_args_list):
            config_args.append(f"-DFW_VERSION={fw_version}")
        board_ble_name = str(board_entry.get("ble_name") or "").strip() if board_entry else ""
        if board_ble_name and not any(arg.startswith("-DBOARD_BLE_NAME=") or arg == "-DBOARD_BLE_NAME" for arg in extra_args_list):
            config_args.append(f"-DBOARD_BLE_NAME={board_ble_name}")

        board_id_file = target_build_dir / ".board_id"
        config_signature = f"{board_id} {fw_version} {board_ble_name} {extra_idf_args}".strip()
        if args.dev_metrics:
            config_signature = f"{config_signature} dev_metrics=1"

        if args.clean:
            print(f"[package_firmware] Cleaning build directory: {target_build_dir}")
            shutil.rmtree(target_build_dir, ignore_errors=True)
            target_build_dir.mkdir(parents=True, exist_ok=True)
            cmd_target = ["idf.py", "-B", str(target_build_dir)] + config_args + extra_args_list + ["set-target", chip]
            print(f"[package_firmware] Running: {' '.join(cmd_target)}")
            subprocess.run(cmd_target, check=True)
        else:
            cached_signature = None
            if board_id_file.is_file():
                cached_signature = board_id_file.read_text(encoding="utf-8").strip()
            if cached_signature != config_signature:
                print(f"[package_firmware] Board configuration changed ({cached_signature} -> {config_signature}), clearing CMakeCache.txt")
                cache_file = target_build_dir / "CMakeCache.txt"
                if cache_file.is_file():
                    cache_file.unlink()
                if target_sdkconfig.is_file():
                    target_sdkconfig.unlink()

        cmd_build = ["idf.py", "-B", str(target_build_dir)] + config_args + extra_args_list + ["build"]
        print(f"[package_firmware] Running: {' '.join(cmd_build)}")
        subprocess.run(cmd_build, check=True)

        target_build_dir.mkdir(parents=True, exist_ok=True)
        board_id_file.write_text(config_signature, encoding="utf-8")

    flash_size = resolve_board_flash_size(board_query, output_name, args.flash_size)
    flash_size_bytes = parse_flash_size_bytes(flash_size)

    search_dir = target_build_dir if (target_build_dir / APP_BIN_NAME).is_file() else build_dir
    segments = resolve_flash_segments(search_dir)
    for i in range(0, len(segments) - 1, 2):
        if int(segments[i], 16) == 0x8000:
            adjust_partition_table_for_flash_size(Path(segments[i + 1]), flash_size_bytes)
            break

    factory_bin = build_dir / output_name
    cmd = get_esptool_cmd() + [
        "--chip", chip,
        "merge_bin",
        "-o", str(factory_bin),
        "--flash_mode", "keep",
        "--flash_size", flash_size,
        *segments,
    ]

    print(f"[package_firmware] Running: {' '.join(cmd)}")
    subprocess.run(cmd, check=True)

    if build_dir != target_build_dir and target_build_dir.is_dir():
        target_factory_bin = target_build_dir / output_name
        shutil.copy2(factory_bin, target_factory_bin)

    app_bin = find_bin(search_dir, APP_BIN_NAME)
    ota_bin_name = f"arahin_{board_id}_ota.bin"
    ota_bin = build_dir / ota_bin_name
    if app_bin.resolve() != ota_bin.resolve():
        shutil.copy2(app_bin, ota_bin)
    if build_dir != target_build_dir and target_build_dir.is_dir():
        target_ota_bin = target_build_dir / ota_bin_name
        if app_bin.resolve() != target_ota_bin.resolve():
            shutil.copy2(app_bin, target_ota_bin)

    ota_manifest = update_ota_manifest(
        firmware_dir=firmware_dir,
        build_dir=build_dir,
        board_id=board_id,
        board_entry=board_entry,
        ota_bin=ota_bin,
        version=fw_version,
    )

    if args.sync_web:
        sync_to_web(firmware_dir, factory_bin, ota_bin=ota_bin, ota_manifest=ota_manifest)

    print(f"[package_firmware] Finished: {factory_bin.name}, {ota_bin.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
