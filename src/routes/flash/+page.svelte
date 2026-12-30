<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { dev } from '$app/environment';
  import { locale, t, setLocale } from '$lib/stores/localeStore';
  import { appTheme, toggleTheme } from '$lib/stores/themeStore';
  import {
    DEFAULT_FLASH_OFFSET,
    DEFAULT_GITHUB_REPO,
    EspFlasherService,
    fetchGithubReleases,
    formatFlashBytes,
    inspectEspBinary,
    loadBoardsCatalog,
    type BoardCatalogEntry,
    type EspBinaryInspection,
    type GithubRelease
  } from '$lib/services/EspFlasherService';

  type FirmwareSource = 'local' | 'github' | 'custom';

  const GITHUB_WORKFLOW_URL = `https://github.com/${DEFAULT_GITHUB_REPO}/actions/workflows/firmware_ci.yml`;

  let boards: BoardCatalogEntry[] = [];
  let selectedBoardId = '';
  let catalogLoading = true;
  let catalogError: string | null = null;

  let firmwareSource: FirmwareSource = dev ? 'local' : 'github';
  let githubReleases: GithubRelease[] = [];
  let selectedReleaseTag = '';
  let releasesLoading = false;
  let releasesError: string | null = null;
  let customBinFile: File | null = null;
  let customBinInspection: EspBinaryInspection | null = null;
  let customFileInputEl: HTMLInputElement | null = null;

  const FLASH_BAUD_RATE = 921600;
  let eraseFlash = false;

  let isSerialSupported = false;
  let isFlashing = false;
  let flashProgress = 0;
  let flashStatus: 'idle' | 'flashing' | 'success' | 'error' = 'idle';
  let flashError: string | null = null;
  let terminalLogs: string[] = [];

  let consoleOpen = false;
  let terminalBodyEl: HTMLDivElement | null = null;

  let flasherService: EspFlasherService | null = null;

  $: selectedBoard = boards.find((b) => b.id === selectedBoardId) || null;
  $: customBinBlocked = Boolean(
    customBinInspection &&
      (!customBinInspection.isValidMagic || customBinInspection.isAppOnlyImage)
  );
  $: selectedRelease = githubReleases.find((r) => r.tag_name === selectedReleaseTag) || null;
  $: matchingGithubAsset =
    selectedBoard && selectedRelease
      ? (() => {
          const exact = selectedRelease.assets.find((a) => a.name === selectedBoard.output_bin);
          if (exact) return exact;
          const base = selectedBoard.output_bin.replace(/\.bin$/i, '');
          return (
            selectedRelease.assets.find(
              (a) => a.name.startsWith(`${base}_`) && a.name.endsWith('.bin') && !a.name.endsWith('_ota.bin')
            ) || null
          );
        })()
      : null;

  onMount(async () => {
    isSerialSupported = EspFlasherService.isSupported();
    flasherService = new EspFlasherService();
    void addLog('Kilas Arahin Web Serial Flasher initialized.');
    if (!isSerialSupported) {
      void addLog('Web Serial API is not supported in this browser. Please use Google Chrome or Microsoft Edge on PC/Mac.');
    } else {
      void addLog('Ready to connect. Plug your ESP32 via USB and click Connect & Flash.');
    }

    await Promise.all([
      refreshCatalog(),
      !dev ? loadReleases() : Promise.resolve()
    ]);
  });

  async function refreshCatalog() {
    catalogLoading = true;
    catalogError = null;
    try {
      const loaded = await loadBoardsCatalog('/firmware/boards.json');
      boards = loaded;
      if (!selectedBoardId || !loaded.some((b) => b.id === selectedBoardId)) {
        selectedBoardId = loaded[0]?.id || '';
      }
      void addLog(`Loaded ${loaded.length} board(s) from /firmware/boards.json.`);
    } catch (err: any) {
      boards = [];
      selectedBoardId = '';
      catalogError = err?.message || $t.flasher.errCatalogLoad;
      void addLog(`CATALOG ERROR: ${catalogError}`);
    } finally {
      catalogLoading = false;
    }
  }

  async function loadReleases() {
    releasesLoading = true;
    releasesError = null;
    try {
      const releases = await fetchGithubReleases(DEFAULT_GITHUB_REPO);
      githubReleases = releases;
      if (releases.length === 0) {
        selectedReleaseTag = '';
        releasesError = $t.flasher.errNoReleases.replace('{repo}', DEFAULT_GITHUB_REPO);
        void addLog(releasesError);
      } else {
        if (!selectedReleaseTag || !releases.some((r) => r.tag_name === selectedReleaseTag)) {
          const latestStable = releases.find((r) => !r.prerelease);
          selectedReleaseTag = latestStable ? latestStable.tag_name : releases[0].tag_name;
        }
        void addLog(`Loaded ${releases.length} GitHub release(s) from ${DEFAULT_GITHUB_REPO}.`);
      }
    } catch (err: any) {
      githubReleases = [];
      selectedReleaseTag = '';
      releasesError = err?.message || $t.flasher.errFetchReleases.replace('{repo}', DEFAULT_GITHUB_REPO);
      void addLog(`GITHUB RELEASES ERROR: ${releasesError}`);
    } finally {
      releasesLoading = false;
    }
  }

  async function handleCustomFileChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0] || null;
    if (!file) return;
    customBinFile = file;
    customBinInspection = null;
    firmwareSource = 'custom';
    flashError = null;
    try {
      const buf = await file.arrayBuffer();
      if (customBinFile !== file) return;
      const inspection = inspectEspBinary(new Uint8Array(buf));
      customBinInspection = inspection;
      const chipLabel = inspection.chipName || 'Unknown chip';
      const appLabel = inspection.appDesc
        ? `${inspection.appDesc.projectName || 'unknown'} ${inspection.appDesc.version || ''}`.trim()
        : 'no app descriptor';
      void addLog(
        `Selected custom binary: ${file.name} (${(file.size / 1024).toFixed(1)} KB) — ${chipLabel} · ${appLabel} · ${formatFlashBytes(inspection.requiredFlashBytes)} layout.`
      );
      if (!inspection.isValidMagic) {
        void addLog(
          `ERROR: Invalid ESP32 image header in ${file.name} (expected 0xE9, got 0x${inspection.magic.toString(16).toUpperCase()}).`
        );
      } else if (inspection.isAppOnlyImage) {
        void addLog(
          `WARNING: ${file.name} is an OTA/app-only image and cannot be flashed at 0x0. Use a merged factory .bin image.`
        );
      }
    } catch (err: any) {
      if (customBinFile !== file) return;
      customBinInspection = null;
      flashError = `Failed to inspect ${file.name}: ${err?.message || String(err)}`;
      void addLog(`ERROR: ${flashError}`);
    }
  }

  function clearCustomFile() {
    customBinFile = null;
    customBinInspection = null;
    if (customFileInputEl) {
      customFileInputEl.value = '';
    }
    if (firmwareSource === 'custom') {
      firmwareSource = dev ? 'local' : 'github';
    }
  }

  function selectSource(source: FirmwareSource) {
    if (!dev && source === 'local') return;
    firmwareSource = source;
    flashError = null;
    if (source === 'github' && githubReleases.length === 0 && !releasesLoading) {
      void loadReleases();
    }
  }

  async function addLog(msg: string) {
    const time = new Date().toLocaleTimeString();
    terminalLogs = [...terminalLogs.slice(-299), `[${time}] ${msg}`];
    if (consoleOpen && terminalBodyEl) {
      await tick();
      terminalBodyEl.scrollTop = terminalBodyEl.scrollHeight;
    }
  }

  async function handleStartFlash() {
    if (!isSerialSupported) {
      flashError = $t.flasher.errSerialUnsupported;
      flashStatus = 'error';
      consoleOpen = true;
      return;
    }

    flashError = null;

    if (firmwareSource !== 'custom' && !selectedBoard) {
      flashError = catalogError || $t.flasher.errNoBoardSelected;
      flashStatus = 'error';
      consoleOpen = true;
      void addLog(`ERROR: ${flashError}`);
      return;
    }

    if (firmwareSource === 'custom' && !customBinFile) {
      flashError = 'Please choose a .bin firmware file to flash.';
      flashStatus = 'error';
      consoleOpen = true;
      void addLog(`ERROR: ${flashError}`);
      return;
    }

    if (firmwareSource === 'github' && !matchingGithubAsset) {
      flashError = $t.flasher.errAssetMissing
        .replace('{bin}', selectedBoard?.output_bin || '')
        .replace('{tag}', selectedReleaseTag || '(none)');
      flashStatus = 'error';
      consoleOpen = true;
      void addLog(`ERROR: ${flashError}`);
      return;
    }

    try {
      isFlashing = true;
      flashStatus = 'flashing';
      flashProgress = 0;

      if (!flasherService) {
        flasherService = new EspFlasherService();
      }

      let binaryUrl: string | undefined = undefined;
      let fileData: ArrayBuffer | undefined = undefined;

      if (firmwareSource === 'custom' && customBinFile) {
        fileData = await customBinFile.arrayBuffer();
      } else if (firmwareSource === 'github' && matchingGithubAsset && selectedReleaseTag) {
        binaryUrl = `/firmware/releases/${encodeURIComponent(selectedReleaseTag)}/${encodeURIComponent(matchingGithubAsset.name)}`;
      } else if (dev && firmwareSource === 'local' && selectedBoard) {
        binaryUrl = `/firmware/${selectedBoard.output_bin}`;
      }

      const result = await flasherService.connectAndFlash({
        baudRate: FLASH_BAUD_RATE,
        eraseAll: eraseFlash,
        flashOffset: DEFAULT_FLASH_OFFSET,
        boardEntry: selectedBoard || undefined,
        expectedChip: firmwareSource === 'custom' ? undefined : selectedBoard?.chip,
        binaryUrl,
        fileData,
        onLog: (msg) => {
          void addLog(msg);
        },
        onProgress: (_fileIndex, written, total) => {
          if (total > 0) {
            flashProgress = Math.min(100, Math.round((written / total) * 100));
          }
        }
      });

      flashProgress = 100;
      void addLog(`SUCCESS: Flashed ${result.chipName} (${result.macAddr}) at 0x0 successfully!`);
      void addLog('Board is booting and advertising as "Kilas Arahin" over BLE.');
      flashStatus = 'success';
    } catch (err: any) {
      console.warn('[Flasher] Error:', err);
      const rawMsg = err?.message || $t.flasher.errFlashInterrupted;
      if (firmwareSource === 'github' && matchingGithubAsset && /HTTP 404|Failed to fetch/i.test(rawMsg)) {
        flashError = `${rawMsg} — Download manually from GitHub Releases and use Custom .bin.`;
        void addLog(`ERROR: ${rawMsg}`);
        void addLog(`HINT: Direct download: ${matchingGithubAsset.browser_download_url}`);
      } else {
        flashError = rawMsg;
        void addLog(`ERROR: ${flashError}`);
      }
      flashStatus = 'error';
      consoleOpen = true;
    } finally {
      isFlashing = false;
      if (flasherService) {
        await flasherService.disconnect();
      }
    }
  }

  function handleClearLogs() {
    terminalLogs = [];
    void addLog('Terminal cleared.');
  }
</script>

<svelte:head>
  <title>{$t.flasher.pageTitle}</title>
</svelte:head>

<main class="flasher-page">
  <header class="flasher-header">
    <div class="header-left">
      <a href="/" class="m3-icon-button" title={$t.flasher.backToNav} aria-label={$t.flasher.backToNav}>
        <span class="material-symbols-outlined">arrow_back</span>
      </a>
      <div class="header-titles">
        <h1 class="page-title">{$t.flasher.title}</h1>
        <span class="webserial-chip {isSerialSupported ? 'supported' : 'unsupported'}">
          <span class="material-symbols-outlined" style="font-size: 14px;">
            {isSerialSupported ? 'check_circle' : 'warning'}
          </span>
          {isSerialSupported ? $t.flasher.webSerialReady : $t.flasher.webSerialUnsupported}
        </span>
      </div>
    </div>

    <div class="header-right">
      <button
        type="button"
        class="lang-toggle-btn"
        on:click={() => setLocale($locale === 'id' ? 'en' : 'id')}
        title={$t.settings.language}
        aria-label={$t.settings.language}
      >
        {$locale === 'id' ? 'ID' : 'EN'}
      </button>
      <button
        type="button"
        class="m3-icon-button"
        on:click={toggleTheme}
        title={$t.nav.theme}
        aria-label={$t.nav.theme}
      >
        <span class="material-symbols-outlined">
          {$appTheme === 'dark' ? 'light_mode' : 'dark_mode'}
        </span>
      </button>
    </div>
  </header>

  <div class="flasher-container">
    <div class="flasher-controls-card">
      <!-- Hardware Board Selection -->
      <section class="card-section">
        <div class="section-heading">
          <span class="section-kicker">{$t.flasher.selectDisplay}</span>
          <p class="control-hint">{$t.flasher.selectBoardDesc}</p>
        </div>

        {#if catalogLoading}
          <div class="status-banner info-banner">
            <span class="material-symbols-outlined">hourglass_top</span>
            <span>{$t.flasher.loadingCatalog}</span>
          </div>
        {:else if catalogError}
          <div class="status-banner error-banner" role="alert">
            <span class="material-symbols-outlined">error</span>
            <div class="banner-body">
              <strong>{$t.flasher.catalogErrorTitle}</strong>
              <span>{catalogError}</span>
            </div>
            <button type="button" class="retry-btn" on:click={refreshCatalog}>{$t.flasher.retry}</button>
          </div>
        {:else}
          <div class="presets-list">
            {#each boards as board}
              <button
                type="button"
                class="preset-item"
                class:selected={selectedBoardId === board.id}
                on:click={() => {
                  selectedBoardId = board.id;
                  flashError = null;
                }}
              >
                <div class="preset-icon-box">
                  <span class="material-symbols-outlined">
                    {board.touch ? 'touch_app' : board.shape === 'circle' ? 'radio_button_unchecked' : 'crop_square'}
                  </span>
                </div>
                <div class="preset-info">
                  <span class="preset-name control-label">{board.name}</span>
                  <span class="control-hint">
                    {board.chip.toUpperCase()} · {board.resolution} · {board.touch ? $t.flasher.touchYes : $t.flasher.touchNo} · {board.flash_size}
                  </span>
                </div>
                {#if selectedBoardId === board.id}
                  <span class="material-symbols-outlined preset-check" aria-hidden="true">check_circle</span>
                {/if}
              </button>
            {/each}
          </div>
        {/if}
      </section>

      <!-- Firmware Version / Source -->
      <section class="card-section">
        <input
          bind:this={customFileInputEl}
          type="file"
          accept=".bin,application/octet-stream"
          class="sr-only-input"
          on:change={handleCustomFileChange}
        />
        <div class="section-header-row">
          <span class="section-kicker">{$t.flasher.firmwareSource}</span>
          <div class="header-mini-actions">
            <button
              type="button"
              class="mini-custom-btn"
              class:active={firmwareSource === 'custom'}
              on:click={() => customFileInputEl?.click()}
              title="Upload custom .bin (0x0)"
            >
              <span class="material-symbols-outlined">upload_file</span>
              <span>Custom .bin</span>
            </button>
            {#if firmwareSource === 'github'}
              <button
                type="button"
                class="m3-icon-button mini-refresh"
                disabled={releasesLoading}
                on:click={loadReleases}
                title={$t.flasher.refresh}
                aria-label={$t.flasher.refresh}
              >
                <span class="material-symbols-outlined" class:spinning={releasesLoading}>refresh</span>
              </button>
            {/if}
          </div>
        </div>

        {#if dev && firmwareSource !== 'custom'}
          <div class="source-tabs" role="tablist" aria-label={$t.flasher.firmwareSource}>
            <button
              type="button"
              role="tab"
              aria-selected={firmwareSource === 'local'}
              class="source-tab"
              class:active={firmwareSource === 'local'}
              on:click={() => selectSource('local')}
            >
              <span class="material-symbols-outlined">folder</span>
              <span>{$t.flasher.sourceLocal}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={firmwareSource === 'github'}
              class="source-tab"
              class:active={firmwareSource === 'github'}
              on:click={() => selectSource('github')}
            >
              <span class="material-symbols-outlined">cloud_download</span>
              <span>{$t.flasher.sourceGithub}</span>
            </button>
          </div>
        {/if}

        {#if dev && firmwareSource === 'local'}
          {#if selectedBoard}
            <div class="local-path-preview">
              <code>/firmware/{selectedBoard.output_bin}</code>
            </div>
          {:else}
            <p class="control-hint">{$t.flasher.selectBoardPrompt}</p>
          {/if}
        {:else if firmwareSource === 'custom'}
          <div class="custom-bin-row">
            <button
              type="button"
              class="custom-bin-btn"
              on:click={() => customFileInputEl?.click()}
            >
              <span class="material-symbols-outlined">upload_file</span>
              <span>{customBinFile ? customBinFile.name : 'Choose .bin file (0x0)'}</span>
            </button>
            {#if customBinFile}
              <button
                type="button"
                class="m3-icon-button mini-refresh"
                on:click={clearCustomFile}
                title="Clear file"
                aria-label="Clear file"
              >
                <span class="material-symbols-outlined">close</span>
              </button>
            {/if}
          </div>
          {#if customBinFile}
            <div class="local-path-preview">
              <code>{customBinFile.name} · {(customBinFile.size / 1024).toFixed(1)} KB @ 0x0</code>
            </div>
            {#if customBinInspection}
              {#if !customBinInspection.isValidMagic}
                <div class="status-banner error-banner" role="alert">
                  <span class="material-symbols-outlined">error</span>
                  <div class="banner-body">
                    <strong>Invalid ESP32 image</strong>
                    <span>Expected magic byte 0xE9, got 0x{customBinInspection.magic.toString(16).toUpperCase()}.</span>
                  </div>
                </div>
              {:else if customBinInspection.isAppOnlyImage}
                <div class="status-banner warn-banner" role="alert">
                  <span class="material-symbols-outlined">warning</span>
                  <div class="banner-body">
                    <strong>OTA / app-only image detected</strong>
                    <span>
                      {customBinInspection.chipName || 'ESP32'}{#if customBinInspection.appDesc?.projectName} · {customBinInspection.appDesc.projectName}{customBinInspection.appDesc.version ? ` v${customBinInspection.appDesc.version}` : ''}{/if} — cannot be flashed at 0x0. Use a merged factory .bin image.
                    </span>
                  </div>
                </div>
              {:else}
                <div class="status-banner success-banner" role="status">
                  <span class="material-symbols-outlined">check_circle</span>
                  <span>
                    {customBinInspection.chipName || 'ESP32'}{#if customBinInspection.appDesc?.projectName} · {customBinInspection.appDesc.projectName}{customBinInspection.appDesc.version ? ` v${customBinInspection.appDesc.version}` : ''}{/if} · {formatFlashBytes(customBinInspection.requiredFlashBytes)} layout · {customBinInspection.hasPartitionTable ? 'Valid factory image (0x0)' : 'Valid header (0x0)'}
                  </span>
                </div>
              {/if}
            {/if}
          {/if}
          <a
            href={GITHUB_WORKFLOW_URL}
            target="_blank"
            rel="noopener noreferrer"
            class="gh-workflow-link"
          >
            <span class="material-symbols-outlined">build</span>
            <span>Build custom firmware on GitHub Actions</span>
            <span class="material-symbols-outlined">open_in_new</span>
          </a>
        {:else if releasesError}
          <div class="status-banner error-banner" role="alert">
            <span class="material-symbols-outlined">error</span>
            <span>{releasesError}</span>
          </div>
        {:else if githubReleases.length > 0}
          <select bind:value={selectedReleaseTag} class="m3-select">
            {#each githubReleases as rel}
              <option value={rel.tag_name}>
                {rel.tag_name}{rel.prerelease ? ' (Pre-release)' : ''}{rel.name && rel.name !== rel.tag_name ? ` — ${rel.name}` : ''}
              </option>
            {/each}
          </select>
          {#if selectedBoard && selectedRelease && !matchingGithubAsset}
            <div class="status-banner warn-banner" role="status">
              <span class="material-symbols-outlined">warning</span>
              <span>
                {$t.flasher.assetNotFound
                  .replace('{bin}', selectedBoard.output_bin)
                  .replace('{tag}', selectedReleaseTag)}
              </span>
            </div>
          {/if}
        {/if}
      </section>

      <!-- Clean Install / Erase Flash Toggle -->
      <section class="card-section">
        <button
          type="button"
          role="switch"
          aria-checked={eraseFlash}
          class="erase-toggle-row"
          class:active={eraseFlash}
          on:click={() => (eraseFlash = !eraseFlash)}
        >
          <div class="label-stack">
            <span class="control-label">{$t.flasher.eraseFlash}</span>
            <span class="control-hint">{$t.flasher.eraseFlashDesc}</span>
          </div>
          <span class="m3-switch-track" aria-hidden="true">
            <span class="m3-switch-thumb"></span>
          </span>
        </button>
      </section>

      <!-- Flash Action & Status -->
      <section class="card-section">
        {#if flashStatus === 'error' && flashError}
          <div class="status-banner error-banner" role="alert">
            <span class="material-symbols-outlined">error</span>
            <div class="banner-body">
              <strong>{$t.flasher.flashError}</strong>
              <span>{flashError}</span>
            </div>
          </div>
        {:else if flashStatus === 'success'}
          <div class="status-banner success-banner" role="status">
            <span class="material-symbols-outlined">check_circle</span>
            <span>{$t.flasher.flashSuccess}</span>
          </div>
        {/if}

        <div class="card-actions">
          <button
            type="button"
            class="m3-button m3-button-filled flash-btn"
            disabled={
              isFlashing ||
              !isSerialSupported ||
              (firmwareSource === 'custom'
                ? !customBinFile || customBinBlocked
                : catalogLoading ||
                  !selectedBoard ||
                  (firmwareSource === 'github' && (releasesLoading || !matchingGithubAsset)))
            }
            on:click={handleStartFlash}
          >
            <span class="material-symbols-outlined">bolt</span>
            <span>{isFlashing ? $t.flasher.flashing : $t.flasher.connectFlash}</span>
          </button>

          {#if flashStatus === 'success'}
            <a href="/" class="m3-button m3-button-filled open-app-btn">
              <span class="material-symbols-outlined">navigation</span>
              <span>{$t.flasher.openMainApp}</span>
            </a>
          {/if}

          {#if isFlashing || flashProgress > 0}
            <div class="progress-container">
              <div class="progress-bar">
                <div class="progress-fill" style="width: {flashProgress}%;"></div>
              </div>
              <span class="progress-text">{flashProgress}%</span>
            </div>
          {/if}
        </div>
      </section>

      <!-- Collapsible Serial Console -->
      <section class="card-section">
        <details class="console-disclosure" bind:open={consoleOpen}>
          <summary class="console-summary">
            <span class="console-summary-title">
              <span class="material-symbols-outlined term-icon">terminal</span>
              <span class="control-label">{$t.flasher.serialConsoleTitle}</span>
            </span>
            <span class="console-summary-meta">
              <span>{terminalLogs.length} {$t.flasher.linesUnit}</span>
              <span class="material-symbols-outlined console-chevron">expand_more</span>
            </span>
          </summary>

          <div class="console-body">
            <div class="terminal-card">
              <div class="terminal-toolbar">
                <button
                  type="button"
                  class="m3-icon-button mini"
                  on:click={handleClearLogs}
                  title={$t.flasher.clearTerminal}
                  aria-label={$t.flasher.clearTerminal}
                >
                  <span class="material-symbols-outlined" style="font-size: 16px;">delete_sweep</span>
                </button>
              </div>
              <div class="terminal-body" bind:this={terminalBodyEl}>
                {#each terminalLogs as log}
                  <div class="terminal-line">{log}</div>
                {/each}
              </div>
            </div>
          </div>
        </details>
      </section>
    </div>

    <!-- Quick Step-by-Step Guide -->
    <div class="guide-card">
      <span class="section-kicker">{$t.flasher.instructionsTitle}</span>
      <ol class="guide-steps">
        <li>{$t.flasher.step1}</li>
        <li>{$t.flasher.step2}</li>
        <li>{$t.flasher.step3}</li>
      </ol>
    </div>
  </div>
</main>

<style>
  .flasher-page {
    min-height: 100vh;
    background: var(--md-sys-color-surface);
    color: var(--md-sys-color-on-surface);
    display: flex;
    flex-direction: column;
  }

  .flasher-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 20px;
    background: var(--md-sys-color-surface-container);
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    flex: 1;
  }

  .header-titles {
    display: flex;
    align-items: center;
    gap: 8px 10px;
    flex-wrap: wrap;
    min-width: 0;
  }

  .header-right {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .page-title {
    font-size: 1.05rem;
    font-weight: 700;
    margin: 0;
    line-height: 1.25;
  }

  .webserial-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 0.72rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: var(--md-shape-corner-full);
    white-space: nowrap;
  }

  .webserial-chip.supported {
    background: rgba(16, 185, 129, 0.15);
    color: #10b981;
  }

  .webserial-chip.unsupported {
    background: rgba(239, 68, 68, 0.15);
    color: #ef4444;
  }

  .lang-toggle-btn {
    height: 30px;
    padding: 0 10px;
    border-radius: 9999px;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-on-surface);
    font-size: 0.74rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    font-family: inherit;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .lang-toggle-btn:hover {
    background: var(--md-sys-color-surface-container-highest);
    border-color: var(--md-sys-color-primary);
  }

  .flasher-container {
    max-width: 720px;
    margin: 0 auto;
    padding: 20px 16px;
    width: 100%;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .flasher-controls-card {
    background: var(--md-sys-color-surface-container-low);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-extra-large);
    padding: 18px 20px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .card-section {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .card-section + .card-section {
    border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 55%, transparent);
    padding-top: 16px;
  }

  .section-heading {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .section-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  /* 3-tier SettingsModal typography hierarchy */
  .section-kicker {
    font-size: 0.7rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--md-sys-color-primary);
  }

  .control-label {
    font-size: 0.9rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
    line-height: 1.3;
  }

  .control-hint {
    display: block;
    font-size: 0.76rem;
    font-weight: 400;
    color: var(--md-sys-color-on-surface-variant);
    opacity: 0.82;
    line-height: 1.45;
    margin: 0;
  }

  .label-stack {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    flex: 1;
  }

  .presets-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .preset-item {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 11px 14px;
    display: flex;
    align-items: center;
    gap: 12px;
    cursor: pointer;
    transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
    width: 100%;
    text-align: left;
    font-family: inherit;
    color: var(--md-sys-color-on-surface);
  }

  .preset-item:hover {
    background: var(--md-sys-color-surface-container-highest);
    border-color: var(--md-sys-color-primary);
  }

  .preset-item.selected {
    border-color: var(--md-sys-color-primary);
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }

  .preset-item.selected .preset-name {
    color: var(--md-sys-color-on-primary-container);
  }

  .preset-item.selected .control-hint {
    color: var(--md-sys-color-on-primary-container);
    opacity: 0.85;
  }

  .preset-icon-box {
    width: 38px;
    height: 38px;
    border-radius: 10px;
    background: var(--md-sys-color-surface-container-highest);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--md-sys-color-primary);
    flex-shrink: 0;
  }

  .preset-item.selected .preset-icon-box {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .preset-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex: 1;
    min-width: 0;
  }

  .preset-check {
    font-size: 20px;
    color: var(--md-sys-color-primary);
    flex-shrink: 0;
  }

  .preset-item.selected .preset-check {
    color: var(--md-sys-color-on-primary-container);
  }

  .source-tabs {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 8px;
  }

  .source-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 10px;
    border-radius: var(--md-shape-corner-medium);
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface-variant);
    font-size: 0.8rem;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
  }

  .source-tab .material-symbols-outlined {
    font-size: 16px;
  }

  .source-tab:hover {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .source-tab.active {
    border-color: var(--md-sys-color-primary);
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }

  .local-path-preview {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 8px 12px;
    font-size: 0.78rem;
    color: var(--md-sys-color-on-surface-variant);
    overflow-x: auto;
    white-space: nowrap;
  }

  .mini-refresh {
    width: 30px;
    height: 30px;
    padding: 4px;
  }

  .mini-refresh .material-symbols-outlined {
    font-size: 18px;
  }

  .spinning {
    animation: spin 0.9s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .m3-select {
    width: 100%;
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 9px 12px;
    font-size: 0.85rem;
    font-family: inherit;
    outline: none;
  }

  .m3-select:focus {
    border-color: var(--md-sys-color-primary);
  }

  .status-banner {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border-radius: var(--md-shape-corner-medium);
    font-size: 0.8rem;
  }

  .status-banner .banner-body {
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex: 1;
  }

  .status-banner.error-banner {
    background: rgba(239, 68, 68, 0.12);
    border: 1px solid rgba(239, 68, 68, 0.4);
    color: #ef4444;
  }

  .status-banner.warn-banner {
    background: rgba(245, 158, 11, 0.12);
    border: 1px solid rgba(245, 158, 11, 0.4);
    color: #f59e0b;
  }

  .status-banner.success-banner {
    background: rgba(16, 185, 129, 0.12);
    border: 1px solid rgba(16, 185, 129, 0.4);
    color: #10b981;
    font-weight: 600;
  }

  .status-banner.info-banner {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface-variant);
  }

  .retry-btn {
    background: transparent;
    border: 1px solid currentColor;
    color: inherit;
    border-radius: var(--md-shape-corner-small, 6px);
    padding: 4px 10px;
    font-size: 0.74rem;
    font-weight: 700;
    cursor: pointer;
    font-family: inherit;
  }

  .header-mini-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .mini-custom-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 9px;
    border-radius: 9999px;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container-low);
    color: var(--md-sys-color-on-surface-variant);
    font-family: inherit;
    font-size: 0.72rem;
    font-weight: 600;
    cursor: pointer;
  }

  .mini-custom-btn .material-symbols-outlined {
    font-size: 14px;
  }

  .mini-custom-btn:hover,
  .mini-custom-btn.active {
    border-color: var(--md-sys-color-primary);
    color: var(--md-sys-color-primary);
  }

  .sr-only-input {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    border: 0;
  }

  .custom-bin-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .custom-bin-btn {
    flex: 1;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 10px 14px;
    border-radius: var(--md-shape-corner-medium, 10px);
    border: 1px dashed var(--md-sys-color-outline);
    background: var(--md-sys-color-surface-container-low);
    color: var(--md-sys-color-on-surface);
    font-family: inherit;
    font-size: 0.84rem;
    font-weight: 600;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .custom-bin-btn:hover {
    border-color: var(--md-sys-color-primary);
    color: var(--md-sys-color-primary);
  }

  .gh-workflow-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--md-sys-color-primary);
    text-decoration: none;
    align-self: flex-start;
  }

  .gh-workflow-link:hover {
    text-decoration: underline;
  }

  .gh-workflow-link .material-symbols-outlined {
    font-size: 15px;
  }

  .erase-toggle-row {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 2px 0;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface);
    text-align: left;
    font-family: inherit;
    cursor: pointer;
  }

  .m3-switch-track {
    width: 42px;
    height: 24px;
    border-radius: 9999px;
    background: var(--md-sys-color-surface-container-highest);
    border: 1px solid var(--md-sys-color-outline);
    position: relative;
    flex-shrink: 0;
    transition: background 0.18s ease, border-color 0.18s ease;
  }

  .m3-switch-thumb {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--md-sys-color-on-surface-variant);
    transition: transform 0.18s ease, background 0.18s ease;
  }

  .erase-toggle-row.active .m3-switch-track {
    background: var(--md-sys-color-primary);
    border-color: var(--md-sys-color-primary);
  }

  .erase-toggle-row.active .m3-switch-thumb {
    transform: translateX(18px);
    background: var(--md-sys-color-on-primary);
  }

  .card-actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .flash-btn,
  .open-app-btn {
    width: 100%;
    box-sizing: border-box;
    padding: 12px;
    font-size: 0.92rem;
    font-weight: 700;
    gap: 8px;
    justify-content: center;
    text-decoration: none;
  }

  .progress-container {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .progress-bar {
    flex: 1;
    height: 7px;
    background: var(--md-sys-color-surface-container-highest);
    border-radius: 9999px;
    overflow: hidden;
  }

  .progress-fill {
    height: 100%;
    background: var(--md-sys-color-primary);
    transition: width 0.25s ease;
  }

  .progress-text {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.76rem;
    font-weight: 700;
    color: var(--md-sys-color-primary);
  }

  .console-disclosure {
    display: flex;
    flex-direction: column;
  }

  .console-summary {
    list-style: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    cursor: pointer;
    padding: 2px 0;
    user-select: none;
  }

  .console-summary::-webkit-details-marker {
    display: none;
  }

  .console-summary-title {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .term-icon {
    font-size: 18px;
    color: var(--md-sys-color-primary);
  }

  .console-summary-meta {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.72rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .console-chevron {
    font-size: 18px;
    transition: transform 0.18s ease;
  }

  .console-disclosure[open] .console-chevron {
    transform: rotate(180deg);
  }

  .console-body {
    margin-top: 10px;
  }

  .terminal-card {
    background: #0d1117;
    border: 1px solid #30363d;
    border-radius: var(--md-shape-corner-medium);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .terminal-toolbar {
    background: #161b22;
    padding: 4px 8px;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    border-bottom: 1px solid #30363d;
  }

  .terminal-body {
    padding: 10px 12px;
    max-height: 220px;
    overflow-y: auto;
    font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
    font-size: 0.75rem;
    color: #7ee787;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .terminal-line {
    word-break: break-all;
    line-height: 1.4;
  }

  .guide-card {
    background: var(--md-sys-color-surface-container-low);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 14px 18px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .guide-steps {
    margin: 0;
    padding-left: 18px;
    font-size: 0.8rem;
    color: var(--md-sys-color-on-surface-variant);
    display: flex;
    flex-direction: column;
    gap: 6px;
    line-height: 1.45;
  }

  .m3-button {
    border-radius: var(--md-shape-corner-full);
    border: none;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    font-family: inherit;
  }

  .m3-button-filled {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .m3-button-filled:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .m3-icon-button {
    background: transparent;
    border: none;
    color: var(--md-sys-color-on-surface-variant);
    cursor: pointer;
    padding: 6px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
  }

  .m3-icon-button:hover:not(:disabled) {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .m3-icon-button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .m3-icon-button.mini {
    padding: 4px;
    color: #8b949e;
  }
</style>
