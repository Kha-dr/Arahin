<script lang="ts">
  import {
    spatialResult,
    bleVectorPacket,
    bleTbtPacket,
    bleTbtDelta,
    bleIntersectionPacket,
    bleCombinedFrame,
    activeTbtGuidance,
    hudConfig,
    BlePacketProtocol
  } from '../stores/spatialStore';

  let viewMode: 'hex' | 'dec' = 'hex';
  let isExpanded = true;
  let showSchema = true;
  let copied = false;

  // Stable buffer states to prevent DOM height jitter / flickering
  let lastNonEmptyTbtPacket: Uint8Array = new Uint8Array([0x00]);
  let lastChangedFields: string[] = ['IDLE'];
  let lastTxFlags: number = 0;
  let isTransmittingThisTick = false;

  $: if ($bleTbtPacket && $bleTbtPacket.length > 0) {
    lastNonEmptyTbtPacket = $bleTbtPacket;
    lastChangedFields = $bleTbtDelta.changedFields;
    lastTxFlags = $bleTbtDelta.flags;
    isTransmittingThisTick = true;
  } else {
    isTransmittingThisTick = false;
  }

  function toHexString(bytes: Uint8Array): string {
    const hex: string[] = [];
    for (let i = 0; i < bytes.length; i++) {
      hex.push(bytes[i].toString(16).padStart(2, '0').toUpperCase());
    }
    return hex.join(' ');
  }

  function toDecString(bytes: Uint8Array): string {
    const pairs: string[] = [];
    for (let i = 0; i < bytes.length; i += 2) {
      if (i + 1 < bytes.length) {
        pairs.push(`(${bytes[i]}, ${bytes[i + 1]})`);
      } else {
        pairs.push(`(${bytes[i]})`);
      }
    }
    return pairs.join(' ');
  }

  function toSegmentsDecString(bytes: Uint8Array): string {
    const segments: string[] = [];
    for (let i = 0; i < bytes.length; i += 4) {
      if (i + 3 < bytes.length) {
        segments.push(`[(${bytes[i]}, ${bytes[i + 1]}) → (${bytes[i + 2]}, ${bytes[i + 3]})]`);
      }
    }
    return segments.join(' ');
  }

  async function copyBinary() {
    const frame = $hudConfig.bleMode === 'combined'
      ? $bleCombinedFrame
      : (() => {
          const vectorBytes = $bleVectorPacket;
          const interBytes = $bleIntersectionPacket;
          const tbtBytes = lastNonEmptyTbtPacket;
          const combined = new Uint8Array(vectorBytes.length + interBytes.length + tbtBytes.length);
          combined.set(vectorBytes, 0);
          combined.set(interBytes, vectorBytes.length);
          combined.set(tbtBytes, vectorBytes.length + interBytes.length);
          return combined;
        })();

    const text = viewMode === 'hex' ? toHexString(frame) : toDecString(frame);
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      // fallback
    }
  }

  $: totalBytes = $hudConfig.bleMode === 'combined'
    ? $bleCombinedFrame.length
    : ($bleVectorPacket.length + $bleIntersectionPacket.length + $bleTbtPacket.length);

  const OPCODE_NAMES: Record<number, string> = {
    0x01: 'STRAIGHT',
    0x02: 'TURN_LEFT',
    0x03: 'TURN_RIGHT',
    0x04: 'TURN_SLIGHT_LEFT',
    0x05: 'TURN_SLIGHT_RIGHT',
    0x06: 'TURN_SHARP_LEFT',
    0x07: 'TURN_SHARP_RIGHT',
    0x08: 'UTURN_LEFT',
    0x09: 'UTURN_RIGHT',
    0x0A: 'ROUNDABOUT',
    0x0B: 'RAMP_LEFT',
    0x0C: 'RAMP_RIGHT',
    0x0D: 'FORK_LEFT',
    0x0E: 'FORK_RIGHT',
    0x0F: 'MERGE',
    0x10: 'DEPART',
    0x11: 'DESTINATION'
  };

  interface LiveByteRow {
    offset: string;
    field: string;
    rawHex: string;
    parsedValue: string;
  }

  // 1. Live Vector Rows
  $: liveVectorRows = ((): LiveByteRow[] => {
    const bytes = $bleVectorPacket;
    if (!bytes || bytes.length === 0) return [];
    const rows: LiveByteRow[] = [];

    if ($hudConfig.bleCompression) {
      if (bytes.length >= 2) {
        rows.push({
          offset: '[0, 1]',
          field: 'Anchor Origin (X0, Y0)',
          rawHex: `0x${bytes[0].toString(16).padStart(2, '0').toUpperCase()} 0x${bytes[1].toString(16).padStart(2, '0').toUpperCase()}`,
          parsedValue: `(${bytes[0]}, ${bytes[1]}) Screen Anchor`
        });

        let curX = bytes[0];
        let curY = bytes[1];
        for (let i = 2; i < bytes.length; i++) {
          const byteVal = bytes[i];
          const dx = ((byteVal >> 4) & 0x0F) - 8;
          const dy = (byteVal & 0x0F) - 8;
          curX = Math.min(255, Math.max(0, curX + dx));
          curY = Math.min(255, Math.max(0, curY + dy));
          rows.push({
            offset: `[${i}]`,
            field: `Δ Node ${i - 1}`,
            rawHex: `0x${byteVal.toString(16).padStart(2, '0').toUpperCase()}`,
            parsedValue: `Δ(${dx >= 0 ? '+' : ''}${dx}, ${dy >= 0 ? '+' : ''}${dy}) ➔ (${curX}, ${curY})`
          });
        }
      }
    } else {
      const count = Math.floor(bytes.length / 2);
      for (let i = 0; i < count; i++) {
        const x = bytes[i * 2];
        const y = bytes[i * 2 + 1];
        rows.push({
          offset: `[${i * 2}, ${i * 2 + 1}]`,
          field: `Waypoint Node ${i}`,
          rawHex: `0x${x.toString(16).padStart(2, '0').toUpperCase()} 0x${y.toString(16).padStart(2, '0').toUpperCase()}`,
          parsedValue: `Screen Coordinate (${x}, ${y})`
        });
      }
    }
    return rows;
  })();

  // 2. Live Intersection Rows
  $: liveIntersectionRows = ((): LiveByteRow[] => {
    const bytes = $bleIntersectionPacket;
    if (!bytes || bytes.length < 4) return [];
    const rows: LiveByteRow[] = [];
    const count = Math.floor(bytes.length / 4);

    for (let i = 0; i < count; i++) {
      const offset = i * 4;
      const x1 = bytes[offset];
      const y1 = bytes[offset + 1];
      const x2 = bytes[offset + 2];
      const y2 = bytes[offset + 3];
      rows.push({
        offset: `[${offset}..${offset + 3}]`,
        field: `Crossroad Branch ${i + 1}`,
        rawHex: `${bytes[offset].toString(16).padStart(2, '0')} ${bytes[offset + 1].toString(16).padStart(2, '0')} ${bytes[offset + 2].toString(16).padStart(2, '0')} ${bytes[offset + 3].toString(16).padStart(2, '0')}`.toUpperCase(),
        parsedValue: `Start (${x1}, ${y1}) ➔ End (${x2}, ${y2})`
      });
    }
    return rows;
  })();

  // 3. Live TBT Delta Rows
  $: liveTbtRows = ((): LiveByteRow[] => {
    const bytes = lastNonEmptyTbtPacket;
    if (!bytes || bytes.length === 0) return [];
    const rows: LiveByteRow[] = [];

    const first = bytes[0];
    if (first >= 0x01 && first <= 0x11 && bytes.length >= 4) {
      const opcode = first;
      const dist = (bytes[1] << 8) | bytes[2];
      const laneMask = bytes[3];
      const streetName = BlePacketProtocol.detokenizeRoadName(bytes.slice(4));

      rows.push({
        offset: '[0]',
        field: 'Maneuver Opcode',
        rawHex: `0x${opcode.toString(16).padStart(2, '0').toUpperCase()}`,
        parsedValue: `${OPCODE_NAMES[opcode] || 'MANEUVER'} (0x${opcode.toString(16).toUpperCase()})`
      });
      rows.push({
        offset: '[1, 2]',
        field: 'Distance (uint16)',
        rawHex: `0x${bytes[1].toString(16).padStart(2, '0').toUpperCase()} 0x${bytes[2].toString(16).padStart(2, '0').toUpperCase()}`,
        parsedValue: `${dist} meters`
      });
      rows.push({
        offset: '[3]',
        field: 'Lane Bitmask',
        rawHex: `0x${laneMask.toString(16).padStart(2, '0').toUpperCase()}`,
        parsedValue: `0b${laneMask.toString(2).padStart(8, '0')}`
      });
      if (bytes.length > 4) {
        rows.push({
          offset: `[4..${bytes.length - 1}]`,
          field: 'Street Name',
          rawHex: toHexString(bytes.slice(4)),
          parsedValue: `"${streetName}"`
        });
      }
      return rows;
    }

    const flags = first;
    const flagNames: string[] = [];
    if (flags & 0x80) flagNames.push('FULL_SYNC');
    if (flags & 0x01) flagNames.push('HAS_OPCODE');
    if (flags & 0x10) flagNames.push('HAS_DIST_8BIT');
    else if (flags & 0x02) flagNames.push('HAS_DISTANCE');
    if (flags & 0x04) flagNames.push('HAS_LANES');
    if (flags & 0x08) flagNames.push('HAS_ROAD_NAME');

    rows.push({
      offset: '[0]',
      field: 'Update Flags Header',
      rawHex: `0x${flags.toString(16).padStart(2, '0').toUpperCase()}`,
      parsedValue: flagNames.length > 0 ? flagNames.join(' | ') : 'STANDBY (0 B)'
    });

    let idx = 1;
    if (flags & 0x01) {
      if (idx < bytes.length) {
        const op = bytes[idx];
        rows.push({
          offset: `[${idx}]`,
          field: 'Maneuver Opcode',
          rawHex: `0x${op.toString(16).padStart(2, '0').toUpperCase()}`,
          parsedValue: `${OPCODE_NAMES[op] || 'MANEUVER'} (0x${op.toString(16).toUpperCase()})`
        });
        idx++;
      }
    }

    if (flags & 0x10) {
      if (idx < bytes.length) {
        const d = bytes[idx];
        rows.push({
          offset: `[${idx}]`,
          field: 'Distance (Adaptive uint8)',
          rawHex: `0x${d.toString(16).padStart(2, '0').toUpperCase()}`,
          parsedValue: `${d} meters`
        });
        idx++;
      }
    } else if (flags & 0x02) {
      if (idx + 1 < bytes.length) {
        const d = (bytes[idx] << 8) | bytes[idx + 1];
        rows.push({
          offset: `[${idx}, ${idx + 1}]`,
          field: 'Distance (uint16)',
          rawHex: `0x${bytes[idx].toString(16).padStart(2, '0').toUpperCase()} 0x${bytes[idx + 1].toString(16).padStart(2, '0').toUpperCase()}`,
          parsedValue: `${d} meters`
        });
        idx += 2;
      }
    }

    if (flags & 0x04) {
      if (idx < bytes.length) {
        const l = bytes[idx];
        rows.push({
          offset: `[${idx}]`,
          field: 'Lane Bitmask',
          rawHex: `0x${l.toString(16).padStart(2, '0').toUpperCase()}`,
          parsedValue: `0b${l.toString(2).padStart(8, '0')}`
        });
        idx++;
      }
    }

    if (flags & 0x08) {
      if (idx < bytes.length) {
        const nameLen = bytes[idx];
        const nameBytes = bytes.slice(idx + 1, idx + 1 + nameLen);
        const nameStr = BlePacketProtocol.detokenizeRoadName(nameBytes);
        rows.push({
          offset: `[${idx}]`,
          field: 'Street Name Length',
          rawHex: `0x${nameLen.toString(16).padStart(2, '0').toUpperCase()}`,
          parsedValue: `${nameLen} Bytes`
        });
        rows.push({
          offset: `[${idx + 1}..${idx + nameLen}]`,
          field: 'Street Name (Tokenized)',
          rawHex: toHexString(nameBytes),
          parsedValue: `"${nameStr}"`
        });
      }
    }

    return rows;
  })();

  // 4. Live Unified Frame Header Rows
  $: liveUnifiedRows = ((): LiveByteRow[] => {
    const frame = $bleCombinedFrame;
    if (!frame || frame.length < 3) return [];
    return [
      {
        offset: '[0]',
        field: 'Length Section A (Road Vector)',
        rawHex: `0x${frame[0].toString(16).padStart(2, '0').toUpperCase()}`,
        parsedValue: `${frame[0]} Bytes`
      },
      {
        offset: '[1]',
        field: 'Length Section B (Intersections)',
        rawHex: `0x${frame[1].toString(16).padStart(2, '0').toUpperCase()}`,
        parsedValue: `${frame[1]} Bytes`
      },
      {
        offset: '[2]',
        field: 'Length Section C (TBT Delta)',
        rawHex: `0x${frame[2].toString(16).padStart(2, '0').toUpperCase()}`,
        parsedValue: `${frame[2]} Bytes`
      },
      {
        offset: `[3..${frame.length - 1}]`,
        field: 'Unified Sliced Payload',
        rawHex: `${frame.length - 3} Bytes`,
        parsedValue: `Total Envelope: ${frame.length} Bytes`
      }
    ];
  })();
</script>

<div class="m3-card inspector-card">
  <div class="inspector-header">
    <div class="header-left">
      <span class="material-symbols-outlined inspector-icon">bluetooth</span>
      <span class="m3-card-title">HUD BLE Binary Stream Inspector</span>
      <span class="byte-badge">{totalBytes} B</span>
      <span class="mode-pill">{$hudConfig.bleMode === 'combined' ? '1x Unified Frame' : '3x GATT Chars'}</span>
      {#if $hudConfig.bleCompression}
        <span class="ultra-pill">⚡ DELTA & SIMPLIFIED PATH</span>
      {/if}
    </div>

    <div class="header-actions">
      <!-- BLE Mode Quick Switch -->
      <div class="m3-toggle-group">
        <button
          class={$hudConfig.bleMode !== 'combined' ? 'active' : ''}
          on:click={() => hudConfig.update(c => ({ ...c, bleMode: 'separate' }))}
          title="3 Separate GATT Characteristics (≤20B each)"
        >
          3x GATT
        </button>
        <button
          class={$hudConfig.bleMode === 'combined' ? 'active' : ''}
          on:click={() => hudConfig.update(c => ({ ...c, bleMode: 'combined' }))}
          title="1 Unified Combined Frame [LenA, LenB, LenC, Payload...]"
        >
          1x FRAME
        </button>
      </div>

      <!-- Delta & Simplified Path Toggle Chip -->
      <button
        class="m3-tonal-chip"
        class:active-chip={$hudConfig.bleCompression}
        on:click={() => hudConfig.update(c => ({ ...c, bleCompression: !c.bleCompression }))}
        title="Toggle Pre-calculated Delta Updates, Turn Icons, Distance Integers & Simplified Vertices"
      >
        <span class="material-symbols-outlined chip-icon">compress</span>
        <span>{$hudConfig.bleCompression ? 'DELTA ON' : 'DELTA'}</span>
      </button>

      <!-- Hex / Dec Toggle -->
      <div class="m3-toggle-group">
        <button
          class={viewMode === 'hex' ? 'active' : ''}
          on:click={() => (viewMode = 'hex')}
        >
          HEX
        </button>
        <button
          class={viewMode === 'dec' ? 'active' : ''}
          on:click={() => (viewMode = 'dec')}
        >
          DEC
        </button>
      </div>

      <button
        class="m3-tonal-chip"
        class:active-schema={showSchema}
        on:click={() => (showSchema = !showSchema)}
        title="Toggle Payload Structure & Schema"
      >
        <span class="material-symbols-outlined chip-icon">schema</span>
        <span>{showSchema ? 'HIDE SPEC' : 'SPEC'}</span>
      </button>

      <button class="m3-tonal-chip" on:click={copyBinary} title="Copy active BLE byte stream">
        <span class="material-symbols-outlined chip-icon">
          {copied ? 'check' : 'content_copy'}
        </span>
        <span>{copied ? 'COPIED' : 'COPY'}</span>
      </button>

      <button class="m3-icon-toggle" on:click={() => (isExpanded = !isExpanded)}>
        <span class="material-symbols-outlined">
          {isExpanded ? 'expand_less' : 'expand_more'}
        </span>
      </button>
    </div>
  </div>

  {#if isExpanded}
    <div class="inspector-body">
      <!-- 1. Live Vector Road Stream -->
      <div class="stream-section">
        <div class="section-title-row">
          <div class="sec-left">
            <span class="material-symbols-outlined sec-icon">polyline</span>
            <span class="section-label">1. ACTIVE ROAD VECTOR (`bleVectorPacket`)</span>
          </div>
          <span class="section-badge">
            {#if $hudConfig.bleCompression}
              {$bleVectorPacket.length} Bytes (50% Nibble Compressed)
            {:else}
              {$bleVectorPacket.length} Bytes ({$bleVectorPacket.length / 2} pts)
            {/if}
          </span>
        </div>
        {#if $bleVectorPacket.length === 0}
          <div class="empty-state">No route nodes inside current HUD viewport.</div>
        {:else}
          <div class="code-surface">
            {#if viewMode === 'hex'}
              <code>{toHexString($bleVectorPacket)}</code>
            {:else}
              <code>{toDecString($bleVectorPacket)}</code>
            {/if}
          </div>
          {#if $hudConfig.bleCompression}
            <div class="tbt-meta">
              <span>Format: <code>[X0, Y0 (2B), (ΔX1:ΔY1 (1B)), (ΔX2:ΔY2 (1B))...]</code></span>
              <span class="efficiency-badge">⚡ 50% vector bytes saved</span>
            </div>
          {/if}
        {/if}
      </div>

      <!-- 2. Live Real Road Intersections Stream -->
      <div class="stream-section">
        <div class="section-title-row">
          <div class="sec-left">
            <span class="material-symbols-outlined sec-icon inter-icon">alt_route</span>
            <span class="section-label">2. REAL ROAD INTERSECTIONS (`bleIntersectionPacket`)</span>
          </div>
          <span class="section-badge inter-badge">
            {#if $hudConfig.showGhostRoads === false}
              Disabled (0 Bytes)
            {:else}
              {$bleIntersectionPacket.length} Bytes ({$bleIntersectionPacket.length / 4} branches)
            {/if}
          </span>
        </div>
        {#if $hudConfig.showGhostRoads === false}
          <div class="empty-state">Disabled in Display Settings (0 bytes transmitted over BLE).</div>
        {:else if $bleIntersectionPacket.length === 0}
          <div class="empty-state">No intersecting side streets in current HUD radius.</div>
        {:else}
          <div class="code-surface inter-surface">
            {#if viewMode === 'hex'}
              <code>{toHexString($bleIntersectionPacket)}</code>
            {:else}
              <code>{toSegmentsDecString($bleIntersectionPacket)}</code>
            {/if}
          </div>
          <div class="tbt-meta">
            <span>Branches: <code>{$bleIntersectionPacket.length / 4} visible</code></span>
            <span>Payload: <code>{$bleIntersectionPacket.length} Bytes</code> (4B per vector branch)</span>
          </div>
        {/if}
      </div>

      <!-- 3. Live Turn-by-Turn & Lane Minimal Delta Packet -->
      <div class="stream-section">
        <div class="section-title-row">
          <div class="sec-left">
            <span class="material-symbols-outlined sec-icon tbt-icon">electric_bolt</span>
            <span class="section-label">3. TBT DELTA STREAM (`bleTbtPacket`)</span>
          </div>
          <div class="sec-right-badges">
            {#if $hudConfig.showTurnByTurn === false}
              <span class="section-badge disabled-badge">Disabled (0 Bytes)</span>
            {:else if isTransmittingThisTick}
              <span class="delta-tag tx-active">
                TX: {lastChangedFields.join(' + ')} ({$bleTbtPacket.length}B)
              </span>
            {:else}
              <span class="delta-tag tx-idle">
                STANDBY (0 B)
              </span>
            {/if}
          </div>
        </div>

        {#if $hudConfig.showTurnByTurn === false}
          <div class="empty-state">Disabled in Display Settings (0 bytes transmitted over BLE).</div>
        {:else if !$activeTbtGuidance.currentStep}
          <div class="empty-state">No active navigation route maneuver.</div>
        {:else}
          <!-- Stable code surface that displays the active/last emitted buffer without height jumps -->
          <div class="code-surface tbt-surface" class:is-tx={isTransmittingThisTick}>
            {#if viewMode === 'hex'}
              <code>{toHexString(lastNonEmptyTbtPacket)}</code>
            {:else}
              <code>{Array.from(lastNonEmptyTbtPacket).join(', ')}</code>
            {/if}
          </div>
          <div class="tbt-meta">
            <span>Flags: <code>0x{lastTxFlags.toString(16).padStart(2, '0').toUpperCase()}</code></span>
            <span>Dist: <code>{$activeTbtGuidance.distanceToManeuverMeters}m</code></span>
            {#if lastNonEmptyTbtPacket.length <= 4 && lastNonEmptyTbtPacket.length > 0}
              <span class="efficiency-badge">⚡ {lastNonEmptyTbtPacket.length === 2 ? '2-Byte Adaptive Tick (92% saved)' : '85% saved (delta sent)'}</span>
            {:else}
              <span>Clean Road: <code>"{BlePacketProtocol.getCleanRoadName($activeTbtGuidance.currentStep.streetName)}"</code></span>
            {/if}
          </div>
        {/if}
      </div>

      <!-- 4. If Unified Mode: Show Combined Frame -->
      {#if $hudConfig.bleMode === 'combined'}
        <div class="stream-section combined-section">
          <div class="section-title-row">
            <div class="sec-left">
              <span class="material-symbols-outlined sec-icon combined-icon">hub</span>
              <span class="section-label">4. UNIFIED COMPOSITE FRAME (`bleCombinedFrame`)</span>
            </div>
            <span class="section-badge combined-badge">{$bleCombinedFrame.length} Bytes (Single Packet)</span>
          </div>
          <div class="code-surface combined-surface">
            {#if viewMode === 'hex'}
              <code>{toHexString($bleCombinedFrame)}</code>
            {:else}
              <code>{Array.from($bleCombinedFrame).join(', ')}</code>
            {/if}
          </div>
          <div class="tbt-meta">
            <span>Header: <code>LenA={$bleCombinedFrame[0]}B, LenB={$bleCombinedFrame[1]}B, LenC={$bleCombinedFrame[2]}B</code></span>
            <span>Payload: <code>{$bleCombinedFrame.length - 3}B</code></span>
          </div>
        </div>
      {/if}

      <!-- 5. Payload Structure & Byte Layout Specification -->
      {#if showSchema}
        <div class="schema-container">
          <div class="schema-header">
            <span class="material-symbols-outlined schema-icon">table_chart</span>
            <span class="schema-title">PAYLOAD STRUCTURE & DELTA COMPRESSION PROTOCOL</span>
          </div>

          <!-- Visual Frame Diagram -->
          <div class="packet-diagram">
            <div class="diagram-bar">
              <div class="diagram-chunk chunk-vector" style="flex: 2;">
                <span class="chunk-title">SECTION A: MAIN ROAD</span>
                <span class="chunk-bytes">{$hudConfig.bleCompression ? '[X0, Y0, ΔX1:ΔY1 ...]' : '[X1, Y1, X2, Y2 ...]'}</span>
              </div>
              <div class="diagram-chunk chunk-inter" style="flex: 2;">
                <span class="chunk-title">SECTION B: INTERSECTIONS</span>
                <span class="chunk-bytes">[X_st, Y_st, X_en, Y_en] x M</span>
              </div>
              <div class="diagram-chunk chunk-tbt" style="flex: 3;">
                <span class="chunk-title">SECTION C: TBT DELTA (2–20B)</span>
                <span class="chunk-bytes">[FLAGS | DIST (2B/3B) OR + LANES + ROAD]</span>
              </div>
            </div>
          </div>

          <!-- Section A Table (Live Real-Time Data) -->
          <div class="table-group">
            <div class="group-caption">Section A: Active Road Polyline (`bleVectorPacket` — {liveVectorRows.length} nodes)</div>
            <table class="layout-table">
              <thead>
                <tr>
                  <th style="width: 15%;">Byte Offset</th>
                  <th style="width: 28%;">Field</th>
                  <th style="width: 22%;">Raw Hex</th>
                  <th style="width: 35%;">Live Parsed Value</th>
                </tr>
              </thead>
              <tbody>
                {#if liveVectorRows.length === 0}
                  <tr>
                    <td colspan="4" class="muted-td">No active route nodes in current HUD viewport.</td>
                  </tr>
                {:else}
                  {#each liveVectorRows as row}
                    <tr>
                      <td><code>{row.offset}</code></td>
                      <td><b>{row.field}</b></td>
                      <td><code>{row.rawHex}</code></td>
                      <td>{row.parsedValue}</td>
                    </tr>
                  {/each}
                {/if}
              </tbody>
            </table>
          </div>

          <!-- Section B Table (Live Real-Time Data) -->
          <div class="table-group">
            <div class="group-caption">Section B: Real Road Intersections (`bleIntersectionPacket` — {liveIntersectionRows.length} branches)</div>
            <table class="layout-table">
              <thead>
                <tr>
                  <th style="width: 15%;">Byte Offset</th>
                  <th style="width: 28%;">Field</th>
                  <th style="width: 22%;">Raw Hex</th>
                  <th style="width: 35%;">Live Parsed Value</th>
                </tr>
              </thead>
              <tbody>
                {#if liveIntersectionRows.length === 0}
                  <tr>
                    <td colspan="4" class="muted-td">No active crossroads or disabled in settings (0 Bytes).</td>
                  </tr>
                {:else}
                  {#each liveIntersectionRows as row}
                    <tr>
                      <td><code>{row.offset}</code></td>
                      <td><b>{row.field}</b></td>
                      <td><code>{row.rawHex}</code></td>
                      <td>{row.parsedValue}</td>
                    </tr>
                  {/each}
                {/if}
              </tbody>
            </table>
          </div>

          <!-- Section C Table (Live Real-Time Data) -->
          <div class="table-group">
            <div class="group-caption">Section C: Turn-by-Turn Delta Stream (`bleTbtPacket` — {lastNonEmptyTbtPacket.length} Bytes)</div>
            <table class="layout-table">
              <thead>
                <tr>
                  <th style="width: 15%;">Byte Offset</th>
                  <th style="width: 28%;">Field</th>
                  <th style="width: 22%;">Raw Hex</th>
                  <th style="width: 35%;">Live Parsed Value</th>
                </tr>
              </thead>
              <tbody>
                {#if liveTbtRows.length === 0}
                  <tr>
                    <td colspan="4" class="muted-td">No active maneuver or guidance disabled.</td>
                  </tr>
                {:else}
                  {#each liveTbtRows as row}
                    <tr>
                      <td><code>{row.offset}</code></td>
                      <td><b>{row.field}</b></td>
                      <td><code>{row.rawHex}</code></td>
                      <td>{row.parsedValue}</td>
                    </tr>
                  {/each}
                {/if}
              </tbody>
            </table>
          </div>

          <!-- Section D: Unified Frame Header Table -->
          {#if $hudConfig.bleMode === 'combined'}
            <div class="table-group">
              <div class="group-caption">Section D: Unified Frame Layout (`bleCombinedFrame` — {$bleCombinedFrame.length} Bytes)</div>
              <table class="layout-table">
                <thead>
                  <tr>
                    <th style="width: 15%;">Offset</th>
                    <th style="width: 28%;">Header Field</th>
                    <th style="width: 22%;">Length / Hex</th>
                    <th style="width: 35%;">Envelope Allocation</th>
                  </tr>
                </thead>
                <tbody>
                  {#each liveUnifiedRows as row}
                    <tr>
                      <td><code>{row.offset}</code></td>
                      <td><b>{row.field}</b></td>
                      <td><code>{row.rawHex}</code></td>
                      <td>{row.parsedValue}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {/if}
        </div>
      {/if}

      <div class="legend-row">
        <span>Vector: <code>{$hudConfig.bleCompression ? '[X0, Y0, ΔX:ΔY (1B/pt)]' : '[X1, Y1, ...]'}</code></span>
        <span>Intersections: <code>[X_st, Y_st, X_en, Y_en]</code></span>
        <span>TBT Delta: <code>{$hudConfig.bleCompression ? '[FLAGS, DIST] (2B)' : '[FLAGS, D_HI, D_LO] (3B)'}</code></span>
        <span>Mode: <code>{$hudConfig.bleMode === 'combined' ? '1x Unified Frame' : '3x GATT Chars'}</code></span>
      </div>
    </div>
  {/if}
</div>

<style>
  .inspector-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 12px 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    box-shadow: var(--md-elevation-1);
  }

  .inspector-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .inspector-icon {
    font-size: 20px;
    color: var(--md-sys-color-primary);
  }

  .m3-card-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
  }

  .byte-badge {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
  }

  .mode-pill {
    background: var(--md-sys-color-tertiary-container);
    color: var(--md-sys-color-on-tertiary-container);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 4px;
  }

  .ultra-pill {
    background: rgba(0, 230, 118, 0.2);
    color: #00e676;
    border: 1px solid rgba(0, 230, 118, 0.4);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 800;
    padding: 2px 6px;
    border-radius: 4px;
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .m3-toggle-group {
    display: flex;
    background: var(--md-sys-color-surface-container-high);
    border-radius: var(--md-shape-corner-small);
    padding: 2px;
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  .m3-toggle-group button {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    font-weight: 700;
    padding: 3px 8px;
    border-radius: var(--md-shape-corner-extra-small);
    color: var(--md-sys-color-on-surface-variant);
    transition: all 0.2s;
    cursor: pointer;
  }

  .m3-toggle-group button.active {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .m3-tonal-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    border-radius: var(--md-shape-corner-small);
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    font-weight: 700;
    transition: all 0.2s;
    cursor: pointer;
  }

  .m3-tonal-chip:hover {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .m3-tonal-chip.active-chip {
    background: rgba(0, 230, 118, 0.2);
    color: #00e676;
    border-color: #00e676;
  }

  .m3-tonal-chip.active-schema {
    background: var(--md-sys-color-tertiary-container);
    color: var(--md-sys-color-on-tertiary-container);
    border-color: var(--md-sys-color-tertiary);
  }

  .chip-icon {
    font-size: 14px;
  }

  .m3-icon-toggle {
    width: 28px;
    height: 28px;
    border-radius: var(--md-shape-corner-full);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--md-sys-color-on-surface-variant);
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    cursor: pointer;
  }

  .m3-icon-toggle:hover {
    background: var(--md-sys-color-surface-container-highest);
  }

  .inspector-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-top: 8px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
  }

  .stream-section {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .combined-section {
    background: rgba(168, 85, 247, 0.06);
    border: 1px solid rgba(168, 85, 247, 0.2);
    border-radius: var(--md-shape-corner-medium);
    padding: 8px;
  }

  .section-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .sec-left {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .sec-right-badges {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .delta-tag {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 8px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 3px;
    transition: all 0.2s;
  }

  .tx-active {
    background: rgba(0, 230, 118, 0.2);
    color: #00e676;
    border: 1px solid rgba(0, 230, 118, 0.4);
  }

  .tx-idle {
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-outline);
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  .disabled-badge {
    color: var(--md-sys-color-error);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
  }

  .efficiency-badge {
    color: #00e676;
    font-weight: 600;
  }

  .sec-icon {
    font-size: 14px;
    color: var(--md-sys-color-primary);
  }

  .inter-icon {
    color: #f59e0b;
  }

  .tbt-icon {
    color: var(--hud-compass-cyan, #00e676);
  }

  .combined-icon {
    color: #c084fc;
  }

  .section-label {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface-variant);
    letter-spacing: 0.5px;
  }

  .section-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    color: var(--hud-telemetry-blue, #38bdf8);
    font-weight: 600;
  }

  .inter-badge {
    color: #f59e0b;
  }

  .combined-badge {
    color: #c084fc;
  }

  .code-surface {
    background: var(--md-sys-color-surface-container-lowest);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 8px 10px;
    min-height: 36px;
    max-height: 80px;
    overflow-y: auto;
    transition: border-color 0.2s, box-shadow 0.2s;
  }

  .code-surface.is-tx {
    border-color: rgba(0, 230, 118, 0.5);
  }

  .combined-surface code {
    color: #c084fc;
  }

  code {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    color: var(--md-sys-color-primary);
    word-break: break-all;
    line-height: 1.6;
  }

  .inter-surface code {
    color: #f59e0b;
  }

  .tbt-surface code {
    color: var(--hud-compass-cyan, #00e676);
  }

  .tbt-meta {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    color: var(--md-sys-color-outline);
    padding: 2px 2px;
    min-height: 16px;
  }

  .tbt-meta code {
    font-size: 9px;
    color: var(--md-sys-color-on-surface);
  }

  .empty-state {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    color: var(--md-sys-color-outline);
    font-style: italic;
    padding: 6px 0;
    min-height: 36px;
    display: flex;
    align-items: center;
  }

  /* Schema & Protocol Layout Spec */
  .schema-container {
    background: var(--md-sys-color-surface-container-low);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .schema-header {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .schema-icon {
    font-size: 16px;
    color: var(--md-sys-color-primary);
  }

  .schema-title {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    font-weight: 800;
    color: var(--md-sys-color-on-surface);
    letter-spacing: 0.5px;
  }

  .packet-diagram {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .diagram-bar {
    display: flex;
    gap: 4px;
    border-radius: var(--md-shape-corner-small);
    overflow: hidden;
  }

  .diagram-chunk {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 6px 8px;
    border-radius: 4px;
    text-align: center;
  }

  .chunk-vector {
    background: rgba(56, 189, 248, 0.15);
    border: 1px solid rgba(56, 189, 248, 0.4);
    color: #38bdf8;
  }

  .chunk-inter {
    background: rgba(245, 158, 11, 0.15);
    border: 1px solid rgba(245, 158, 11, 0.4);
    color: #f59e0b;
  }

  .chunk-tbt {
    background: rgba(0, 230, 118, 0.15);
    border: 1px solid rgba(0, 230, 118, 0.4);
    color: #00e676;
  }

  .chunk-title {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 800;
    letter-spacing: 0.2px;
  }

  .chunk-bytes {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 8px;
    opacity: 0.9;
  }

  .table-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .group-caption {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface-variant);
  }

  .layout-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 10px;
  }

  .layout-table th,
  .layout-table td {
    padding: 5px 8px;
    text-align: left;
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .layout-table th {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface-variant);
    background: var(--md-sys-color-surface-container-high);
  }

  .layout-table td {
    color: var(--md-sys-color-on-surface);
  }

  .layout-table td code {
    font-size: 9px;
    padding: 1px 4px;
    border-radius: 3px;
    background: var(--md-sys-color-surface-container-lowest);
  }

  .muted-td {
    color: var(--md-sys-color-outline);
    font-style: italic;
    text-align: center;
    padding: 10px 8px !important;
    font-family: var(--md-sys-typescale-font-mono);
  }

  .legend-row {
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    color: var(--md-sys-color-outline);
    padding-top: 4px;
    border-top: 1px dashed var(--md-sys-color-outline-variant);
  }

  .legend-row code {
    color: var(--hud-compass-cyan);
    font-size: 9px;
  }
</style>
