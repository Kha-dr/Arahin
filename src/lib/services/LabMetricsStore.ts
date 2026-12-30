import { writable } from 'svelte/store';

export interface PwaMetrics {
  canvasFps: number;
  canvasDrawMs: number;
  spatialCalcMs: number;
  bleTxHz: number;
  bleWriteMs: number;
  bleBytesPerSec: number;
  bleCoalesced: number;
  gpsHz: number;
}

export interface BoardMetrics {
  connected: boolean;
  metricsEnabled: boolean;
  portLabel: string;
  lastSampleAt: number;
  drawFps: number;
  bleRxHz: number;
  drawCbUs: number;
  flushUs: number;
  routeCbUs: number;
  lastPerfAt: number;
  bleDrops: number;
  freeDmaKb: number;
  minDmaKb: number;
  freeHeapKb: number;
  cpu0: number;
  cpu1: number;
  stkMain: number;
  stkLvgl: number;
  stkBle: number;
}

export interface SerialLogEntry {
  ts: number;
  text: string;
  isMetric: boolean;
}

export interface PwaLogEntry {
  ts: number;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface MetricStats {
  min: number;
  avg: number;
  p95: number;
  max: number;
}

export interface SessionSummary {
  durationSec: number;
  sampleCount: number;
  totalBleDrops: number;
  totalBleCoalesced: number;
  minDmaKb: number;
  canvasFps: MetricStats;
  canvasDrawMs: MetricStats;
  spatialCalcMs: MetricStats;
  bleTxHz: MetricStats;
  bleWriteMs: MetricStats;
  bleBytesPerSec: MetricStats;
  gpsHz: MetricStats;
  boardDrawFps: MetricStats;
  boardBleRxHz: MetricStats;
  boardDrawCbUs: MetricStats;
  boardFlushUs: MetricStats;
  boardCpu0: MetricStats;
  boardCpu1: MetricStats;
  boardFreeDmaKb: MetricStats;
}

export interface RecordingState {
  active: boolean;
  startedAt: number;
  sampleCount: number;
  summary: SessionSummary | null;
}

// Minimal Web Serial API interfaces (avoids external @types/w3c-web-serial dependency)
interface SerialPortFilter {
  usbVendorId?: number;
  usbProductId?: number;
}

interface SerialPortInfo {
  usbVendorId?: number;
  usbProductId?: number;
}

interface SerialPortLike {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  getInfo?: () => SerialPortInfo;
  addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
}

interface NavigatorSerialLike {
  requestPort(options?: { filters?: SerialPortFilter[] }): Promise<SerialPortLike>;
}

const initialPwaMetrics: PwaMetrics = {
  canvasFps: 0,
  canvasDrawMs: 0,
  spatialCalcMs: 0,
  bleTxHz: 0,
  bleWriteMs: 0,
  bleBytesPerSec: 0,
  bleCoalesced: 0,
  gpsHz: 0
};

const initialBoardMetrics: BoardMetrics = {
  connected: false,
  metricsEnabled: false,
  portLabel: '',
  lastSampleAt: 0,
  drawFps: 0,
  bleRxHz: 0,
  drawCbUs: 0,
  flushUs: 0,
  routeCbUs: 0,
  lastPerfAt: 0,
  bleDrops: 0,
  freeDmaKb: 0,
  minDmaKb: 0,
  freeHeapKb: 0,
  cpu0: 0,
  cpu1: 0,
  stkMain: 0,
  stkLvgl: 0,
  stkBle: 0
};

const initialRecordingState: RecordingState = {
  active: false,
  startedAt: 0,
  sampleCount: 0,
  summary: null
};

export const pwaMetrics = writable<PwaMetrics>({ ...initialPwaMetrics });
export const boardMetrics = writable<BoardMetrics>({ ...initialBoardMetrics });
export const serialLogs = writable<SerialLogEntry[]>([]);
export const pwaLogs = writable<PwaLogEntry[]>([]);
export const recordingState = writable<RecordingState>({ ...initialRecordingState });

// ==================== LIGHTWEIGHT PIPELINE INSTRUMENTATION ====================

const WINDOW_MS = 1000;
const PUBLISH_THROTTLE_MS = 200;
const EMA_ALPHA = 0.2;
const MAX_SERIAL_LOGS = 200;
const MAX_PWA_LOGS = 150;
const RECORDING_SAMPLE_MS = 500;

let pwaConsoleHookInstalled = false;
let inPwaLogHook = false;

function formatLogArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.message ? `${arg.name}: ${arg.message}` : arg.name;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

export function pushPwaLog(level: 'info' | 'warn' | 'error', message: string): void {
  const clean = message.trim();
  if (!clean) return;
  const truncated = clean.length > 400 ? `${clean.slice(0, 397)}...` : clean;
  pwaLogs.update((logs) => {
    const next = [...logs, { ts: Date.now(), level, message: truncated }];
    return next.length > MAX_PWA_LOGS ? next.slice(next.length - MAX_PWA_LOGS) : next;
  });
}

export function clearPwaLogs(): void {
  pwaLogs.set([]);
}

function installPwaConsoleHook(): void {
  if (pwaConsoleHookInstalled || typeof window === 'undefined' || typeof console === 'undefined') {
    return;
  }
  pwaConsoleHookInstalled = true;

  const origWarn = console.warn.bind(console);
  const origError = console.error.bind(console);

  console.warn = (...args: unknown[]) => {
    origWarn(...args);
    if (inPwaLogHook) return;
    inPwaLogHook = true;
    try {
      pushPwaLog('warn', args.map(formatLogArg).join(' '));
    } finally {
      inPwaLogHook = false;
    }
  };

  console.error = (...args: unknown[]) => {
    origError(...args);
    if (inPwaLogHook) return;
    inPwaLogHook = true;
    try {
      pushPwaLog('error', args.map(formatLogArg).join(' '));
    } finally {
      inPwaLogHook = false;
    }
  };
}

installPwaConsoleHook();

const nowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const round2 = (v: number): number => Math.round(v * 100) / 100;

let canvasTimestamps: number[] = [];
let gpsTimestamps: number[] = [];
let bleWriteEvents: Array<{ ts: number; bytes: number }> = [];

let emaCanvasDrawMs = 0;
let hasCanvasDraw = false;
let emaSpatialCalcMs = 0;
let hasSpatialCalc = false;
let lastSpatialAt = 0;
let emaBleWriteMs = 0;
let hasBleWrite = false;
let bleCoalescedTotal = 0;

let currentPwaSnapshot: PwaMetrics = { ...initialPwaMetrics };
let currentBoardSnapshot: BoardMetrics = { ...initialBoardMetrics };

let lastPublishAt = -Infinity;
let publishTimer: ReturnType<typeof setTimeout> | null = null;
let decayTimer: ReturnType<typeof setTimeout> | null = null;

function pruneWindow(arr: number[], cutoff: number): void {
  let drop = 0;
  while (drop < arr.length && arr[drop] < cutoff) {
    drop++;
  }
  if (drop > 0) {
    arr.splice(0, drop);
  }
}

function pruneBleWindow(arr: Array<{ ts: number; bytes: number }>, cutoff: number): void {
  let drop = 0;
  while (drop < arr.length && arr[drop].ts < cutoff) {
    drop++;
  }
  if (drop > 0) {
    arr.splice(0, drop);
  }
}

function computePwaSnapshot(now: number): PwaMetrics {
  const cutoff = now - WINDOW_MS;
  pruneWindow(canvasTimestamps, cutoff);
  pruneWindow(gpsTimestamps, cutoff);
  pruneBleWindow(bleWriteEvents, cutoff);

  const canvasFps = canvasTimestamps.length;
  const gpsHz = gpsTimestamps.length;
  const bleTxHz = bleWriteEvents.length;

  let bleBytesPerSec = 0;
  for (let i = 0; i < bleWriteEvents.length; i++) {
    bleBytesPerSec += bleWriteEvents[i].bytes;
  }

  const canvasDrawMs = canvasFps > 0 ? round2(emaCanvasDrawMs) : 0;
  const bleWriteMs = bleTxHz > 0 ? round2(emaBleWriteMs) : 0;
  const spatialCalcMs =
    hasSpatialCalc && now - lastSpatialAt <= 2500 ? round2(emaSpatialCalcMs) : 0;

  return {
    canvasFps,
    canvasDrawMs,
    spatialCalcMs,
    bleTxHz,
    bleWriteMs,
    bleBytesPerSec,
    bleCoalesced: bleCoalescedTotal,
    gpsHz
  };
}

function scheduleDecayIfActive(): void {
  const hasActiveWindow =
    canvasTimestamps.length > 0 ||
    gpsTimestamps.length > 0 ||
    bleWriteEvents.length > 0 ||
    (hasSpatialCalc && nowMs() - lastSpatialAt <= 2500);

  if (!hasActiveWindow) {
    if (decayTimer !== null) {
      clearTimeout(decayTimer);
      decayTimer = null;
    }
    return;
  }

  if (decayTimer !== null) {
    clearTimeout(decayTimer);
  }
  decayTimer = setTimeout(() => {
    decayTimer = null;
    publishPwaMetricsNow();
  }, 1100);
}

export function publishPwaMetricsNow(): PwaMetrics {
  if (publishTimer !== null) {
    clearTimeout(publishTimer);
    publishTimer = null;
  }
  const now = nowMs();
  lastPublishAt = now;
  currentPwaSnapshot = computePwaSnapshot(now);
  pwaMetrics.set(currentPwaSnapshot);
  scheduleDecayIfActive();
  return currentPwaSnapshot;
}

function schedulePwaPublish(now: number): void {
  const elapsed = now - lastPublishAt;
  if (elapsed >= PUBLISH_THROTTLE_MS) {
    publishPwaMetricsNow();
    return;
  }
  if (publishTimer === null) {
    publishTimer = setTimeout(() => {
      publishTimer = null;
      publishPwaMetricsNow();
    }, Math.max(10, PUBLISH_THROTTLE_MS - elapsed));
  }
}

export function recordCanvasDraw(drawMs: number): void {
  const now = nowMs();
  const safeMs = Number.isFinite(drawMs) && drawMs >= 0 ? drawMs : 0;
  canvasTimestamps.push(now);
  emaCanvasDrawMs = hasCanvasDraw ? emaCanvasDrawMs * (1 - EMA_ALPHA) + safeMs * EMA_ALPHA : safeMs;
  hasCanvasDraw = true;
  schedulePwaPublish(now);
}

export function recordSpatialCalc(calcMs: number): void {
  const now = nowMs();
  const safeMs = Number.isFinite(calcMs) && calcMs >= 0 ? calcMs : 0;
  emaSpatialCalcMs = hasSpatialCalc
    ? emaSpatialCalcMs * (1 - EMA_ALPHA) + safeMs * EMA_ALPHA
    : safeMs;
  hasSpatialCalc = true;
  lastSpatialAt = now;
  schedulePwaPublish(now);
}

export function recordGpsTick(): void {
  const now = nowMs();
  gpsTimestamps.push(now);
  schedulePwaPublish(now);
}

export function recordBleWrite(durationMs: number, bytes: number): void {
  const now = nowMs();
  const safeMs = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
  const safeBytes = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  bleWriteEvents.push({ ts: now, bytes: safeBytes });
  emaBleWriteMs = hasBleWrite ? emaBleWriteMs * (1 - EMA_ALPHA) + safeMs * EMA_ALPHA : safeMs;
  hasBleWrite = true;
  schedulePwaPublish(now);
}

export function recordBleCoalesced(): void {
  bleCoalescedTotal += 1;
  schedulePwaPublish(nowMs());
}

export function resetLabMetrics(): void {
  if (publishTimer !== null) {
    clearTimeout(publishTimer);
    publishTimer = null;
  }
  if (decayTimer !== null) {
    clearTimeout(decayTimer);
    decayTimer = null;
  }
  canvasTimestamps = [];
  gpsTimestamps = [];
  bleWriteEvents = [];
  emaCanvasDrawMs = 0;
  hasCanvasDraw = false;
  emaSpatialCalcMs = 0;
  hasSpatialCalc = false;
  lastSpatialAt = 0;
  emaBleWriteMs = 0;
  hasBleWrite = false;
  bleCoalescedTotal = 0;
  lastPublishAt = -Infinity;
  currentPwaSnapshot = { ...initialPwaMetrics };
  pwaMetrics.set(currentPwaSnapshot);
}

// ==================== 500ms IN-MEMORY SESSION RECORDER ====================

interface AlignedSample {
  pwa: PwaMetrics;
  board: BoardMetrics;
}

let recordingSamples: AlignedSample[] = [];
let recordingTimer: ReturnType<typeof setInterval> | null = null;
let recActive = false;
let recStartedAt = 0;
let recStartCoalesced = 0;
let recFirstBoardDrops: number | null = null;

function computeMetricStats(values: number[]): MetricStats {
  if (values.length === 0) {
    return { min: 0, avg: 0, p95: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) {
    sum += sorted[i];
  }
  const p95Index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1));
  return {
    min: round2(sorted[0]),
    avg: round2(sum / sorted.length),
    p95: round2(sorted[p95Index]),
    max: round2(sorted[sorted.length - 1])
  };
}

function captureAlignedSample(): void {
  const pwa = publishPwaMetricsNow();
  const board = { ...currentBoardSnapshot };
  if (board.connected && board.lastSampleAt > 0 && recFirstBoardDrops === null) {
    recFirstBoardDrops = board.bleDrops;
  }
  recordingSamples.push({ pwa, board });
  recordingState.set({
    active: true,
    startedAt: recStartedAt,
    sampleCount: recordingSamples.length,
    summary: null
  });
}

export function startRecording(): void {
  if (recordingTimer !== null) {
    clearInterval(recordingTimer);
    recordingTimer = null;
  }
  recActive = true;
  recStartedAt = Date.now();
  recStartCoalesced = bleCoalescedTotal;
  recFirstBoardDrops =
    currentBoardSnapshot.connected && currentBoardSnapshot.lastSampleAt > 0
      ? currentBoardSnapshot.bleDrops
      : null;
  recordingSamples = [];

  recordingState.set({
    active: true,
    startedAt: recStartedAt,
    sampleCount: 0,
    summary: null
  });

  recordingTimer = setInterval(() => {
    if (!recActive) return;
    captureAlignedSample();
  }, RECORDING_SAMPLE_MS);
}

export function stopRecording(): SessionSummary | null {
  if (!recActive) {
    return null;
  }
  recActive = false;
  if (recordingTimer !== null) {
    clearInterval(recordingTimer);
    recordingTimer = null;
  }

  if (recordingSamples.length === 0) {
    captureAlignedSample();
  }

  const samples = recordingSamples;
  const durationSec = Math.max(0, Math.round(((Date.now() - recStartedAt) / 1000) * 10) / 10);
  const sampleCount = samples.length;

  const boardSamples = samples
    .map((s) => s.board)
    .filter((b) => b.connected && b.lastSampleAt > 0);

  let totalBleDrops = 0;
  let minDmaKb = 0;
  if (boardSamples.length > 0) {
    const startDrops = recFirstBoardDrops ?? boardSamples[0].bleDrops;
    const endDrops = boardSamples[boardSamples.length - 1].bleDrops;
    totalBleDrops = Math.max(0, endDrops - startDrops);

    let minDma = Infinity;
    for (let i = 0; i < boardSamples.length; i++) {
      const b = boardSamples[i];
      const candidate = b.minDmaKb > 0 ? b.minDmaKb : b.freeDmaKb;
      if (candidate > 0 && candidate < minDma) {
        minDma = candidate;
      }
    }
    minDmaKb = Number.isFinite(minDma) ? round2(minDma) : 0;
  }

  const summary: SessionSummary = {
    durationSec,
    sampleCount,
    totalBleDrops,
    totalBleCoalesced: Math.max(0, bleCoalescedTotal - recStartCoalesced),
    minDmaKb,
    canvasFps: computeMetricStats(samples.map((s) => s.pwa.canvasFps)),
    canvasDrawMs: computeMetricStats(samples.map((s) => s.pwa.canvasDrawMs)),
    spatialCalcMs: computeMetricStats(samples.map((s) => s.pwa.spatialCalcMs)),
    bleTxHz: computeMetricStats(samples.map((s) => s.pwa.bleTxHz)),
    bleWriteMs: computeMetricStats(samples.map((s) => s.pwa.bleWriteMs)),
    bleBytesPerSec: computeMetricStats(samples.map((s) => s.pwa.bleBytesPerSec)),
    gpsHz: computeMetricStats(samples.map((s) => s.pwa.gpsHz)),
    boardDrawFps: computeMetricStats(boardSamples.map((b) => b.drawFps)),
    boardBleRxHz: computeMetricStats(boardSamples.map((b) => b.bleRxHz)),
    boardDrawCbUs: computeMetricStats(boardSamples.map((b) => b.drawCbUs)),
    boardFlushUs: computeMetricStats(boardSamples.map((b) => b.flushUs)),
    boardCpu0: computeMetricStats(boardSamples.map((b) => b.cpu0)),
    boardCpu1: computeMetricStats(boardSamples.map((b) => b.cpu1)),
    boardFreeDmaKb: computeMetricStats(boardSamples.map((b) => b.freeDmaKb))
  };

  recordingSamples = [];
  recFirstBoardDrops = null;

  recordingState.set({
    active: false,
    startedAt: recStartedAt,
    sampleCount,
    summary
  });

  return summary;
}

// ==================== WEB SERIAL BOARD MONITOR ====================

let activePort: SerialPortLike | null = null;
let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
let readLoopPromise: Promise<void> | null = null;
let serialWriteChain: Promise<void> = Promise.resolve();
let isSerialDisconnecting = false;
let boundPortDisconnect: (() => void) | null = null;

function setBoardMetrics(updater: (prev: BoardMetrics) => BoardMetrics): void {
  currentBoardSnapshot = updater(currentBoardSnapshot);
  boardMetrics.set(currentBoardSnapshot);
}

function appendSerialLog(text: string, isMetric: boolean): void {
  serialLogs.update((logs) => {
    const next = [...logs, { ts: Date.now(), text, isMetric }];
    return next.length > MAX_SERIAL_LOGS ? next.slice(next.length - MAX_SERIAL_LOGS) : next;
  });
}

function readNum(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (let i = 0; i < keys.length; i++) {
    const val = obj[keys[i]];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
  }
  return undefined;
}

function parseMetricAckPayload(payload: string): boolean | null {
  const trimmed = payload.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === '1' || lower === 'true' || lower === 'on' || lower === 'enabled') return true;
  if (lower === '0' || lower === 'false' || lower === 'off' || lower === 'disabled') return false;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed.enabled === 'boolean') return parsed.enabled;
    if (typeof parsed.metricsEnabled === 'boolean') return parsed.metricsEnabled;
    if (typeof parsed.enabled === 'number') return parsed.enabled !== 0;
  } catch {
    // Ignore invalid ACK JSON
  }
  return null;
}

export function processSerialLine(rawLine: string): void {
  const line = rawLine.replace(/\r$/, '');
  if (!line.trim()) return;

  const isMetricPrefix = line.startsWith('@METRIC ');
  const isAckPrefix = line.startsWith('@METRIC_ACK ');
  const perfMatch = line.match(/\bPERF:\s*(.+)/i);
  appendSerialLog(line, isMetricPrefix || isAckPrefix || perfMatch !== null);

  if (isMetricPrefix) {
    const jsonText = line.slice(8).trim();
    if (!jsonText) return;
    try {
      const parsed = JSON.parse(jsonText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      const obj = parsed as Record<string, unknown>;
      const now = Date.now();
      setBoardMetrics((prev) => ({
        ...prev,
        metricsEnabled: true,
        lastSampleAt: now,
        drawFps: readNum(obj, 'drawFps', 'draw_fps', 'fps') ?? prev.drawFps,
        bleRxHz: readNum(obj, 'bleRxHz', 'ble_rx_hz', 'rxHz') ?? prev.bleRxHz,
        drawCbUs: readNum(obj, 'drawCbUs', 'draw_cb_us') ?? prev.drawCbUs,
        flushUs: readNum(obj, 'flushUs', 'flush_us') ?? prev.flushUs,
        bleDrops: readNum(obj, 'bleDrops', 'ble_drops', 'drops') ?? prev.bleDrops,
        freeDmaKb: readNum(obj, 'freeDmaKb', 'free_dma_kb', 'dmaKb') ?? prev.freeDmaKb,
        minDmaKb: readNum(obj, 'minDmaKb', 'min_dma_kb') ?? prev.minDmaKb,
        freeHeapKb: readNum(obj, 'freeHeapKb', 'free_heap_kb', 'heapKb') ?? prev.freeHeapKb,
        cpu0: readNum(obj, 'cpu0', 'cpu0Pct', 'cpu_0') ?? prev.cpu0,
        cpu1: readNum(obj, 'cpu1', 'cpu1Pct', 'cpu_1') ?? prev.cpu1,
        stkMain: readNum(obj, 'stkMain', 'stk_main') ?? prev.stkMain,
        stkLvgl: readNum(obj, 'stkLvgl', 'stk_lvgl') ?? prev.stkLvgl,
        stkBle: readNum(obj, 'stkBle', 'stk_ble') ?? prev.stkBle
      }));
    } catch {
      // Ignore invalid @METRIC JSON safely
    }
    return;
  }

  if (isAckPrefix) {
    const ackState = parseMetricAckPayload(line.slice(12));
    if (ackState !== null) {
      setBoardMetrics((prev) => ({
        ...prev,
        metricsEnabled: ackState
      }));
    }
    return;
  }

  if (perfMatch) {
    const payload = perfMatch[1];
    const bleM = payload.match(/\bble=([0-9.]+)\s*Hz/i);
    const drawM = payload.match(/\bdraw=([0-9.]+)\s*Hz/i);
    const routeCbM = payload.match(/\broute_cb=([0-9.]+)\s*us/i);
    if (bleM || drawM || routeCbM) {
      const bleVal = bleM ? Number(bleM[1]) : undefined;
      const drawVal = drawM ? Number(drawM[1]) : undefined;
      const routeCbVal = routeCbM ? Number(routeCbM[1]) : undefined;
      const now = Date.now();
      setBoardMetrics((prev) => ({
        ...prev,
        lastPerfAt: now,
        bleRxHz: bleVal !== undefined && Number.isFinite(bleVal) ? bleVal : prev.bleRxHz,
        drawFps: drawVal !== undefined && Number.isFinite(drawVal) ? drawVal : prev.drawFps,
        routeCbUs: routeCbVal !== undefined && Number.isFinite(routeCbVal) ? routeCbVal : prev.routeCbUs
      }));
    }
  }
}

function formatSerialPortLabel(port: SerialPortLike): string {
  const info = port.getInfo?.();
  if (!info || typeof info.usbVendorId !== 'number') {
    return 'ESP32 USB Serial';
  }
  const vid = info.usbVendorId.toString(16).toUpperCase().padStart(4, '0');
  const pid =
    typeof info.usbProductId === 'number'
      ? info.usbProductId.toString(16).toUpperCase().padStart(4, '0')
      : '0000';
  const vendorName =
    info.usbVendorId === 0x303a
      ? 'Espressif USB'
      : info.usbVendorId === 0x10c4
        ? 'CP210x UART'
        : info.usbVendorId === 0x1a86
          ? 'CH340 UART'
          : info.usbVendorId === 0x0403
            ? 'FTDI UART'
            : 'USB Serial';
  return `${vendorName} (${vid}:${pid})`;
}

async function writeSerialCommand(command: string): Promise<boolean> {
  const port = activePort;
  if (!port || !port.writable) return false;

  const task = serialWriteChain.then(async () => {
    if (!activePort || !activePort.writable) return false;
    const writer = activePort.writable.getWriter();
    try {
      const bytes = new TextEncoder().encode(command);
      await writer.write(bytes);
      return true;
    } finally {
      try {
        writer.releaseLock();
      } catch {
        // Ignore release error if stream closed
      }
    }
  });

  serialWriteChain = task.then(
    () => undefined,
    () => undefined
  );
  return task;
}

async function startSerialReadLoop(port: SerialPortLike): Promise<void> {
  if (!port.readable) return;
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let lineBuffer = '';

  const reader = port.readable.getReader();
  activeReader = reader;

  try {
    while (!isSerialDisconnecting) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      lineBuffer += decoder.decode(value, { stream: true });
      let newlineIdx = lineBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = lineBuffer.slice(0, newlineIdx);
        lineBuffer = lineBuffer.slice(newlineIdx + 1);
        processSerialLine(line);
        newlineIdx = lineBuffer.indexOf('\n');
      }
    }
    const tail = decoder.decode();
    if (tail) lineBuffer += tail;
    if (lineBuffer.trim()) {
      processSerialLine(lineBuffer);
    }
  } catch (err) {
    if (!isSerialDisconnecting) {
      console.warn('[LabSerial] Read loop ended:', err);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors
    }
    if (activeReader === reader) {
      activeReader = null;
    }
  }
}

export function isBoardSerialSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'serial' in navigator &&
    typeof (navigator as unknown as { serial?: NavigatorSerialLike }).serial?.requestPort === 'function'
  );
}

export async function connectBoardSerial(): Promise<boolean> {
  if (!isBoardSerialSupported()) {
    return false;
  }

  if (activePort) {
    await disconnectBoardSerial();
  }

  const serialApi = (navigator as unknown as { serial: NavigatorSerialLike }).serial;
  try {
    const port = await serialApi.requestPort({
      filters: [
        { usbVendorId: 0x303a },
        { usbVendorId: 0x10c4 },
        { usbVendorId: 0x1a86 },
        { usbVendorId: 0x0403 }
      ]
    });

    await port.open({ baudRate: 115200 });
    isSerialDisconnecting = false;
    activePort = port;

    const portLabel = formatSerialPortLabel(port);
    setBoardMetrics(() => ({
      ...initialBoardMetrics,
      connected: true,
      metricsEnabled: false,
      portLabel
    }));

    boundPortDisconnect = () => {
      if (!isSerialDisconnecting) {
        void disconnectBoardSerial(true);
      }
    };
    port.addEventListener?.('disconnect', boundPortDisconnect);

    readLoopPromise = startSerialReadLoop(port);
    return true;
  } catch (err) {
    console.warn('[LabSerial] Connect aborted or failed:', err);
    activePort = null;
    setBoardMetrics(() => ({ ...initialBoardMetrics }));
    return false;
  }
}

export async function setBoardMetricsEnabled(enabled: boolean): Promise<boolean> {
  if (!activePort) return false;
  const ok = await writeSerialCommand(enabled ? 'METRIC 1\n' : 'METRIC 0\n');
  if (ok) {
    setBoardMetrics((prev) => ({ ...prev, metricsEnabled: enabled }));
  }
  return ok;
}

export async function disconnectBoardSerial(skipDisableCommand = false): Promise<void> {
  const port = activePort;
  if (!port) {
    setBoardMetrics(() => ({ ...initialBoardMetrics }));
    return;
  }

  if (!skipDisableCommand) {
    try {
      await writeSerialCommand('METRIC 0\n');
    } catch {
      // Ignore write error on teardown
    }
  }

  isSerialDisconnecting = true;

  if (boundPortDisconnect) {
    port.removeEventListener?.('disconnect', boundPortDisconnect);
    boundPortDisconnect = null;
  }

  if (activeReader) {
    try {
      await activeReader.cancel();
    } catch {
      // Ignore cancel error
    }
  }

  if (readLoopPromise) {
    try {
      await readLoopPromise;
    } catch {
      // Ignore read loop exit error
    }
    readLoopPromise = null;
  }

  try {
    await port.close();
  } catch {
    // Ignore close error if port already unplugged
  }

  activePort = null;
  activeReader = null;
  isSerialDisconnecting = false;

  setBoardMetrics(() => ({ ...initialBoardMetrics }));
}

export function clearSerialLogs(): void {
  serialLogs.set([]);
}
