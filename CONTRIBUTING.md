# Contributing to Arahin

Thank you for contributing to Arahin. By submitting a pull request to this repository, you agree to the following terms based on the directory you modify.

## 1. Board Profiles (`hardware/esp32/boards/`)

Before adding a new board, follow the hardware architecture, registration steps (`board_def.h`, `board.c`, `boards.json`, `board_config/Kconfig`, `board_config/CMakeLists.txt`), and bring-up checks in [hardware/esp32/BOARDS.md](hardware/esp32/BOARDS.md).

- New or updated board profiles under `hardware/esp32/boards/` (and their catalog entries in `hardware/esp32/boards/boards.json` and `hardware/esp32/BOARDS.md`) are licensed under **GPL-3.0** (`hardware/esp32/LICENSE`).
- You retain copyright ownership of your board profile code.
- Board profiles registered in `hardware/esp32/boards/boards.json` are built and published as open-source GPL-3.0 firmware binaries by `.github/workflows/firmware_ci.yml`.
- Any third-party display initialization sequences or vendor constants included in a board profile must comply with GPL-3.0 and be documented in `THIRD_PARTY_NOTICES.md`.

## 2. Core Firmware, Web App, and Documentation

For contributions outside `hardware/esp32/boards/` (including `hardware/esp32/main/`, `hardware/esp32/components/`, `src/`, `static/`, and documentation):

1. Your contribution is licensed to the public under the directory's applicable license:
   - `hardware/esp32/`: **GPL-3.0** (`hardware/esp32/LICENSE`)
   - `src/` and `static/`: **AGPL-3.0** (`src/LICENSE`)
   - `docs/` and documentation (`*.md`): **CC BY-NC-SA 4.0** (`docs/LICENSE`)
2. **Dual-Licensing Grant (CLA):** Because `khadr.dev` offers commercial licenses alongside the open-source licenses above, by submitting a pull request outside `hardware/esp32/boards/`, you also grant `khadr.dev` a perpetual, worldwide, non-exclusive, royalty-free license to distribute and relicense your contribution under both the repository's public licenses and separate commercial licenses.
3. You confirm that your contribution is your original work (or that you have the right to grant these licenses) and that any third-party code is clearly identified.
