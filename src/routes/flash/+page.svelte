<script lang="ts">
  import { onMount } from 'svelte';
  import { dev } from '$app/environment';
  import { t } from '$lib/stores/localeStore';
  import { appTheme, toggleTheme } from '$lib/stores/themeStore';
  import {
    DEFAULT_FLASH_OFFSET,
    DEFAULT_GITHUB_REPO,
    EspFlasherService,
    fetchGithubReleases,
    loadBoardsCatalog,
    type BoardCatalogEntry,
    type GithubRelease
  } from '$lib/services/EspFlasherService';

  type FirmwareSource = 'local' | 'github';

  let boards: BoardCatalogEntry[] = [];
  let selectedBoardId = '';
  let catalogLoading = true;
  let catalogError: string | null = null;

  let firmwareSource: FirmwareSource = dev ? 'local' : 'github';
  let githubReleases: GithubRelease[] = [];
  let selectedReleaseTag = '';
  let releasesLoading = false;
  let releasesError: string | null = null;

  const FLASH_BAUD_RATE = 921600;
  let eraseFlash = false;

  let isSerialSupported = false;
  let isFlashing = false;
  let flashProgress = 0;
  let flashStatus: 'idle' | 'flashing' | 'success' | 'error' = 'idle';
  let flashError: string | null = null;
  let terminalLogs: string[] = [];

  let flasherService: EspFlasherService | null = null;

  $: selectedBoard = boards.find((b) => b.id === selectedBoardId) || null;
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
    addLog('Kilas Arahin Web Serial Flasher initialized.');
    if (!isSerialSupported) {
      addLog('⚠️ Web Serial API is not supported in this browser. Please use Google Chrome or Microsoft Edge on PC/Mac.');
    } else {
      addLog('Ready to connect. Plug your ESP32 via USB and click Connect & Flash.');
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
      addLog(`Loaded ${loaded.length} board(s) from /firmware/boards.json.`);
    } catch (err: any) {
      boards = [];
      selectedBoardId = '';
      catalogError = err?.message || 'Failed to load /firmware/boards.json.';
      addLog(`❌ CATALOG ERROR: ${catalogError}`);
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
        releasesError = `No published releases found in GitHub repository ${DEFAULT_GITHUB_REPO}.`;
        addLog(`⚠️ ${releasesError}`);
      } else {
        if (!selectedReleaseTag || !releases.some((r) => r.tag_name === selectedReleaseTag)) {
          selectedReleaseTag = releases[0].tag_name;
        }
        addLog(`Loaded ${releases.length} GitHub release(s) from ${DEFAULT_GITHUB_REPO}.`);
      }
    } catch (err: any) {
      githubReleases = [];
      selectedReleaseTag = '';
      releasesError = err?.message || `Failed to fetch GitHub releases from ${DEFAULT_GITHUB_REPO}.`;
      addLog(`❌ GITHUB RELEASES ERROR: ${releasesError}`);
    } finally {
      releasesLoading = false;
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

  function addLog(msg: string) {
    const time = new Date().toLocaleTimeString();
    terminalLogs = [...terminalLogs, `[${time}] ${msg}`];
  }

  async function handleStartFlash() {
    if (!isSerialSupported) {
      flashError = $t.flasher.errSerialUnsupported;
      flashStatus = 'error';
      return;
    }

    flashError = null;

    if (!selectedBoard) {
      flashError = catalogError || $t.flasher.errNoBoardSelected;
      flashStatus = 'error';
      addLog(`❌ ERROR: ${flashError}`);
      return;
    }

    if (firmwareSource === 'github' && !matchingGithubAsset) {
      flashError = $t.flasher.errAssetMissing
        .replace('{bin}', selectedBoard.output_bin)
        .replace('{tag}', selectedReleaseTag || '(none)');
      flashStatus = 'error';
      addLog(`❌ ERROR: ${flashError}`);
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

      if (firmwareSource === 'github' && matchingGithubAsset) {
        binaryUrl = matchingGithubAsset.browser_download_url;
      } else if (dev && firmwareSource === 'local') {
        binaryUrl = `/firmware/${selectedBoard.output_bin}`;
      }

      const result = await flasherService.connectAndFlash({
        baudRate: FLASH_BAUD_RATE,
        eraseAll: eraseFlash,
        flashOffset: DEFAULT_FLASH_OFFSET,
        boardEntry: selectedBoard,
        expectedChip: selectedBoard.chip,
        binaryUrl,
        onLog: (msg) => {
          addLog(msg);
        },
        onProgress: (_fileIndex, written, total) => {
          if (total > 0) {
            flashProgress = Math.min(100, Math.round((written / total) * 100));
          }
        }
      });

      flashProgress = 100;
      addLog(`✨ SUCCESS: Flashed ${result.chipName} (${result.macAddr}) at 0x0 successfully!`);
      addLog('Board is booting and advertising as "Kilas Arahin" over BLE.');
      flashStatus = 'success';
    } catch (err: any) {
      console.warn('[Flasher] Error:', err);
      flashError = err?.message || $t.flasher.errFlashInterrupted;
      addLog(`❌ ERROR: ${flashError}`);
      flashStatus = 'error';
    } finally {
      isFlashing = false;
      if (flasherService) {
        await flasherService.disconnect();
      }
    }
  }

  function handleClearLogs() {
    terminalLogs = [];
    addLog('Terminal cleared.');
  }
</script>

<svelte:head>
  <title>{$t.flasher.pageTitle}</title>
</svelte:head>

<main class="flasher-page">
  <!-- Top App Bar -->
  <header class="flasher-header">
    <div class="header-left">
      <a href="/" class="m3-icon-button back-btn" title={$t.flasher.backToNav} aria-label={$t.flasher.backToNav}>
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
      <button class="m3-icon-button" on:click={toggleTheme} title={$t.nav.theme} aria-label={$t.nav.theme}>
        <span class="material-symbols-outlined">
          {$appTheme === 'dark' ? 'light_mode' : 'dark_mode'}
        </span>
      </button>
    </div>
  </header>

  <!-- Content Container -->
  <div class="flasher-container">
    <!-- Controls, Board Catalog & Embedded Serial Console -->
    <div class="flasher-controls-card">
      <div class="card-section">
        <h2 class="section-title">
          <span class="material-symbols-outlined sec-icon">developer_board</span>
          {$t.flasher.selectDisplay}
        </h2>
        <p class="section-desc">
          {$t.flasher.selectBoardDesc}
        </p>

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
                  <div class="preset-header-row">
                    <span class="preset-name">{board.name}</span>
                    <div class="preset-tags">
                      <span class="version-tag">{board.chip.toUpperCase()}</span>
                      <span class="res-tag">{board.flash_size}</span>
                      <span class="res-tag">{board.resolution}</span>
                    </div>
                  </div>
                  {#if board.description}
                    <span class="preset-desc">{board.description}</span>
                  {/if}
                  <div class="board-specs-row">
                    <span class="spec-badge controller-badge">{board.controller}</span>
                    <span class="spec-badge {board.touch ? 'touch-yes' : 'touch-no'}">
                      {board.touch ? $t.flasher.touchYes : $t.flasher.touchNo}
                    </span>
                    <span class="spec-badge bin-badge">{board.output_bin}</span>
                  </div>
                </div>
              </button>
            {/each}
          </div>
        {/if}
      </div>

      <div class="m3-divider"></div>

      <!-- Firmware Source Selector -->
      <div class="card-section">
        <span class="param-label">{$t.flasher.firmwareSource}{dev ? '' : ` — ${$t.flasher.sourceGithub}`}</span>
        {#if dev}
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
          <div class="source-detail-box">
            {#if selectedBoard}
              <span>{$t.flasher.localPathLabel}: <code>/firmware/{selectedBoard.output_bin}</code> ({$t.flasher.mergedOffset})</span>
            {:else}
              <span>{$t.flasher.selectBoardPrompt}</span>
            {/if}
          </div>
        {:else}
          <div class="source-detail-box github-box">
            <div class="github-row">
              <span class="github-repo">{$t.flasher.repoLabel}: <code>{DEFAULT_GITHUB_REPO}</code></span>
              <button
                type="button"
                class="retry-btn"
                disabled={releasesLoading}
                on:click={loadReleases}
              >
                {releasesLoading ? $t.flasher.loading : $t.flasher.refresh}
              </button>
            </div>

            {#if releasesError}
              <div class="status-banner error-banner" role="alert">
                <span class="material-symbols-outlined">error</span>
                <span>{releasesError}</span>
              </div>
            {:else if githubReleases.length > 0}
              <select bind:value={selectedReleaseTag} class="m3-select">
                {#each githubReleases as rel}
                  <option value={rel.tag_name}>
                    {rel.tag_name}{rel.name && rel.name !== rel.tag_name ? ` — ${rel.name}` : ''}
                  </option>
                {/each}
              </select>
              {#if selectedBoard}
                {#if matchingGithubAsset}
                  <div class="asset-match ok">
                    {$t.flasher.assetMatched}: <code>{matchingGithubAsset.name}</code>
                    ({(matchingGithubAsset.size / 1024).toFixed(1)} KB)
                  </div>
                {:else}
                  <div class="asset-match missing">
                    {$t.flasher.assetNotFound
                      .replace('{bin}', selectedBoard.output_bin)
                      .replace('{tag}', selectedReleaseTag)}
                  </div>
                {/if}
              {/if}
            {/if}
          </div>
        {/if}
      </div>

      <div class="m3-divider"></div>

      <!-- Clean Install / Erase Flash Toggle -->
      <div class="card-section">
        <button
          type="button"
          role="switch"
          aria-checked={eraseFlash}
          class="erase-toggle-row"
          class:active={eraseFlash}
          on:click={() => (eraseFlash = !eraseFlash)}
        >
          <div class="erase-icon-box">
            <span class="material-symbols-outlined">cleaning_services</span>
          </div>
          <div class="erase-copy">
            <span class="erase-title">{$t.flasher.eraseFlash}</span>
            <span class="erase-desc">{$t.flasher.eraseFlashDesc}</span>
          </div>
          <span class="m3-switch-track" aria-hidden="true">
            <span class="m3-switch-thumb"></span>
          </span>
        </button>
      </div>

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

      <!-- Action Button & Progress -->
      <div class="card-actions">
        <button
          class="m3-button m3-button-filled flash-btn"
          disabled={isFlashing || !isSerialSupported}
          on:click={handleStartFlash}
        >
          <span class="material-symbols-outlined">bolt</span>
          <span>{isFlashing ? $t.flasher.flashing : $t.flasher.connectFlash}</span>
        </button>

        {#if isFlashing || flashProgress > 0}
          <div class="progress-container">
            <div class="progress-bar">
              <div class="progress-fill" style="width: {flashProgress}%;"></div>
            </div>
            <span class="progress-text">{flashProgress}%</span>
          </div>
        {/if}
      </div>

      <div class="m3-divider"></div>

      <!-- Embedded Web Serial Terminal -->
      <div class="terminal-card">
        <div class="terminal-header">
          <div class="term-title-group">
            <span class="material-symbols-outlined term-icon">terminal</span>
            <span class="term-title">{$t.flasher.serialConsoleTitle}</span>
          </div>
          <button class="m3-icon-button mini" on:click={handleClearLogs} title={$t.flasher.clearTerminal} aria-label={$t.flasher.clearTerminal}>
            <span class="material-symbols-outlined" style="font-size: 16px;">delete_sweep</span>
          </button>
        </div>
        <div class="terminal-body">
          {#each terminalLogs as log}
            <div class="terminal-line">{log}</div>
          {/each}
        </div>
      </div>
    </div>

    <!-- Quick Step-by-Step Guide -->
    <div class="guide-card">
      <h3 class="guide-title">
        <span class="material-symbols-outlined guide-icon">help</span>
        {$t.flasher.instructionsTitle}
      </h3>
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
    padding: 12px 20px;
    background: var(--md-sys-color-surface-container);
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .header-titles {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .page-title {
    font-size: 1.15rem;
    font-weight: 700;
    margin: 0;
  }

  .webserial-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 0.72rem;
    font-weight: 800;
    padding: 2px 8px;
    border-radius: var(--md-shape-corner-full);
  }

  .webserial-chip.supported {
    background: rgba(16, 185, 129, 0.15);
    color: #10b981;
  }

  .webserial-chip.unsupported {
    background: rgba(239, 68, 68, 0.15);
    color: #ef4444;
  }

  .flasher-container {
    max-width: 780px;
    margin: 0 auto;
    padding: 20px 16px;
    width: 100%;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .flasher-controls-card {
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-extra-large);
    padding: 20px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .section-title {
    font-size: 1rem;
    font-weight: 700;
    margin: 0 0 4px 0;
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--md-sys-color-primary);
  }

  .section-desc {
    font-size: 0.82rem;
    color: var(--md-sys-color-on-surface-variant);
    margin: 0 0 12px 0;
  }

  .presets-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .preset-item {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 12px 14px;
    display: flex;
    align-items: center;
    gap: 12px;
    cursor: pointer;
    transition: all 0.15s ease;
    width: 100%;
    text-align: left;
    font-family: inherit;
    color: inherit;
  }

  .preset-item:hover {
    background: var(--md-sys-color-surface-container-highest);
    border-color: var(--md-sys-color-primary);
  }

  .preset-item.selected {
    border-color: var(--md-sys-color-primary);
    background: rgba(0, 229, 255, 0.06);
  }

  .preset-icon-box {
    width: 40px;
    height: 40px;
    border-radius: 10px;
    background: var(--md-sys-color-surface-container-highest);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--md-sys-color-primary);
    flex-shrink: 0;
  }

  .preset-info {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
  }

  .preset-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }

  .preset-name {
    font-size: 0.9rem;
    font-weight: 700;
  }

  .preset-tags {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .version-tag {
    font-size: 0.70rem;
    font-weight: 800;
    padding: 1px 6px;
    background: rgba(0, 229, 255, 0.12);
    border-radius: 4px;
    color: var(--md-sys-color-primary);
    font-family: monospace;
  }

  .res-tag {
    font-size: 0.70rem;
    font-weight: 800;
    padding: 1px 6px;
    background: var(--md-sys-color-surface-container-highest);
    border-radius: 4px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .preset-desc {
    font-size: 0.76rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .board-specs-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 2px;
  }

  .spec-badge {
    font-size: 0.68rem;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 4px;
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface-variant);
  }

  .spec-badge.touch-yes {
    background: rgba(16, 185, 129, 0.15);
    color: #10b981;
  }

  .spec-badge.touch-no {
    background: rgba(148, 163, 184, 0.15);
    color: var(--md-sys-color-on-surface-variant);
  }

  .spec-badge.bin-badge {
    font-family: monospace;
  }

  .source-tabs {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 8px;
    margin-top: 6px;
    margin-bottom: 10px;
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
    font-size: 0.78rem;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    transition: all 0.15s ease;
  }

  .source-tab .material-symbols-outlined {
    font-size: 16px;
  }

  .source-tab.active {
    border-color: var(--md-sys-color-primary);
    background: rgba(0, 229, 255, 0.08);
    color: var(--md-sys-color-primary);
  }

  .source-detail-box {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 10px 12px;
    font-size: 0.78rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .github-box {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .github-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .asset-match {
    font-size: 0.75rem;
    font-weight: 600;
  }

  .asset-match.ok {
    color: #10b981;
  }

  .asset-match.missing {
    color: #ef4444;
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

  .status-banner.success-banner {
    background: rgba(16, 185, 129, 0.12);
    border: 1px solid rgba(16, 185, 129, 0.4);
    color: #10b981;
    font-weight: 600;
  }

  .status-banner.info-banner {
    background: rgba(0, 229, 255, 0.08);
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

  .m3-divider {
    height: 1px;
    background: var(--md-sys-color-outline-variant);
    width: 100%;
  }

  .param-label {
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant);
  }

  .m3-select {
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 8px 12px;
    font-size: 0.85rem;
    font-family: inherit;
  }

  .erase-toggle-row {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 14px;
    border-radius: var(--md-shape-corner-large);
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface);
    text-align: left;
    font-family: inherit;
    cursor: pointer;
    transition: border-color 0.15s ease, background 0.15s ease;
  }

  .erase-toggle-row:hover {
    background: var(--md-sys-color-surface-container-highest);
    border-color: var(--md-sys-color-outline);
  }

  .erase-toggle-row.active {
    border-color: rgba(245, 158, 11, 0.55);
    background: rgba(245, 158, 11, 0.08);
  }

  .erase-icon-box {
    width: 36px;
    height: 36px;
    border-radius: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface-variant);
    transition: background 0.15s ease, color 0.15s ease;
  }

  .erase-toggle-row.active .erase-icon-box {
    background: rgba(245, 158, 11, 0.18);
    color: #f59e0b;
  }

  .erase-copy {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .erase-title {
    font-size: 0.86rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .erase-desc {
    font-size: 0.74rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .m3-switch-track {
    width: 44px;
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
    background: var(--md-sys-color-outline);
    transition: transform 0.18s ease, background 0.18s ease;
  }

  .erase-toggle-row.active .m3-switch-track {
    background: #f59e0b;
    border-color: #f59e0b;
  }

  .erase-toggle-row.active .m3-switch-thumb {
    transform: translateX(20px);
    background: #141414;
  }

  .card-actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .flash-btn {
    width: 100%;
    padding: 12px;
    font-size: 0.95rem;
    font-weight: 700;
    gap: 8px;
    justify-content: center;
  }

  .progress-container {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .progress-bar {
    flex: 1;
    height: 8px;
    background: var(--md-sys-color-surface-container-highest);
    border-radius: 4px;
    overflow: hidden;
  }

  .progress-fill {
    height: 100%;
    background: var(--md-sys-color-primary);
    transition: width 0.3s ease;
  }

  .progress-text {
    font-size: 0.78rem;
    font-weight: 800;
    color: var(--md-sys-color-primary);
  }

  .terminal-card {
    background: #0d1117;
    border: 1px solid #30363d;
    border-radius: var(--md-shape-corner-medium);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .terminal-header {
    background: #161b22;
    padding: 8px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-bottom: 1px solid #30363d;
  }

  .term-title-group {
    display: flex;
    align-items: center;
    gap: 6px;
    color: #58a6ff;
    font-size: 0.82rem;
    font-weight: 700;
  }

  .terminal-body {
    padding: 10px 12px;
    max-height: 220px;
    overflow-y: auto;
    font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
    font-size: 0.76rem;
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
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 14px 16px;
  }

  .guide-title {
    font-size: 0.9rem;
    font-weight: 700;
    margin: 0 0 8px 0;
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--md-sys-color-primary);
  }

  .guide-steps {
    margin: 0;
    padding-left: 18px;
    font-size: 0.8rem;
    color: var(--md-sys-color-on-surface-variant);
    display: flex;
    flex-direction: column;
    gap: 6px;
    line-height: 1.4;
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

  .m3-icon-button.mini {
    padding: 4px;
    color: #8b949e;
  }
</style>
