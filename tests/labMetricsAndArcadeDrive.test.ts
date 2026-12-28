import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import {
  pwaMetrics,
  boardMetrics,
  serialLogs,
  recordingState,
  recordCanvasDraw,
  recordSpatialCalc,
  recordGpsTick,
  recordBleWrite,
  recordBleCoalesced,
  publishPwaMetricsNow,
  resetLabMetrics,
  processSerialLine,
  clearSerialLogs,
  startRecording,
  stopRecording
} from '../src/lib/services/LabMetricsStore';
import {
  ArcadeDriveService,
  arcadeDriveState
} from '../src/lib/services/ArcadeDriveService';
import { telemetry } from '../src/lib/stores/spatialStore';

describe('LabMetricsStore Tests', () => {
  afterEach(() => {
    stopRecording();
    resetLabMetrics();
    clearSerialLogs();
  });

  test('records rolling 1s rates, EMA timings, and coalesced counter', () => {
    recordCanvasDraw(4.0);
    recordCanvasDraw(8.0);
    recordSpatialCalc(1.5);
    recordGpsTick();
    recordGpsTick();
    recordGpsTick();
    recordBleWrite(2.5, 64);
    recordBleWrite(5.0, 128);
    recordBleCoalesced();

    const snap = publishPwaMetricsNow();
    assert.equal(snap.canvasFps, 2);
    assert.equal(snap.canvasDrawMs, 4.8); // 4.0 * 0.8 + 8.0 * 0.2
    assert.equal(snap.spatialCalcMs, 1.5);
    assert.equal(snap.gpsHz, 3);
    assert.equal(snap.bleTxHz, 2);
    assert.equal(snap.bleWriteMs, 3); // 2.5 * 0.8 + 5.0 * 0.2
    assert.equal(snap.bleBytesPerSec, 192);
    assert.equal(snap.bleCoalesced, 1);
    assert.deepEqual(get(pwaMetrics), snap);
  });

  test('parses @METRIC and @METRIC_ACK lines safely and caps serialLogs at 200', () => {
    processSerialLine('Booting ESP32-S3 HUD...');
    processSerialLine('@METRIC {not-valid-json}');
    processSerialLine(
      '@METRIC {"drawFps":58,"bleRxHz":20,"drawCbUs":3200,"flushUs":1800,"bleDrops":2,"freeDmaKb":42.5,"minDmaKb":38.2,"freeHeapKb":190,"cpu0":35,"cpu1":18,"stkMain":2048,"stkLvgl":4096,"stkBle":1536}'
    );

    let b = get(boardMetrics);
    assert.equal(b.metricsEnabled, true);
    assert.equal(b.drawFps, 58);
    assert.equal(b.bleRxHz, 20);
    assert.equal(b.drawCbUs, 3200);
    assert.equal(b.flushUs, 1800);
    assert.equal(b.bleDrops, 2);
    assert.equal(b.freeDmaKb, 42.5);
    assert.equal(b.minDmaKb, 38.2);
    assert.equal(b.cpu0, 35);
    assert.equal(b.cpu1, 18);

    processSerialLine('@METRIC_ACK 0');
    b = get(boardMetrics);
    assert.equal(b.metricsEnabled, false);

    processSerialLine('@METRIC_ACK {"enabled":true}');
    b = get(boardMetrics);
    assert.equal(b.metricsEnabled, true);

    for (let i = 0; i < 250; i++) {
      processSerialLine(`log line ${i}`);
    }
    const logs = get(serialLogs);
    assert.equal(logs.length, 200);
    assert.equal(logs[0].text, 'log line 50');
    assert.equal(logs[199].text, 'log line 249');
  });

  test('computes SessionSummary stats on startRecording / stopRecording without downloads', async () => {
    recordCanvasDraw(5);
    recordSpatialCalc(2);
    recordBleWrite(3, 100);

    startRecording();
    assert.equal(get(recordingState).active, true);

    await new Promise((r) => setTimeout(r, 560));
    recordBleCoalesced();
    recordCanvasDraw(10);

    const summary = stopRecording();
    assert.ok(summary);
    assert.equal(get(recordingState).active, false);
    assert.ok(summary.sampleCount >= 1);
    assert.equal(summary.totalBleCoalesced, 1);
    assert.ok(summary.canvasFps.max >= 1);
    assert.ok(summary.canvasDrawMs.min > 0);
    assert.ok(summary.canvasDrawMs.p95 >= summary.canvasDrawMs.min);
  });
});

describe('ArcadeDriveService Tests', () => {
  test('starts at Jakarta fallback, accelerates smoothly, holds cruise, turns slower at high speed, and instantStops', () => {
    const drive = new ArcadeDriveService();
    try {
      drive.start();
      let state = get(arcadeDriveState);
      assert.equal(state.active, true);
      assert.equal(state.speedKmh, 0);

      const t0 = get(telemetry);
      assert.ok(t0.currentLocation);

      // Rotate in place at 0 km/h (~95 deg/s)
      drive.setKeyState({ right: true });
      drive.step(0.5);
      state = get(arcadeDriveState);
      assert.ok(state.heading >= 45 && state.heading <= 50);

      // Accelerate with W held for 2 seconds (+40 km/h/s => ~80 km/h)
      drive.setKeyState({ right: false, up: true });
      for (let i = 0; i < 50; i++) {
        drive.step(0.04);
      }
      state = get(arcadeDriveState);
      assert.ok(state.speedKmh >= 79 && state.speedKmh <= 81);

      // Release W -> coasts down naturally while moving forward
      const locBefore = get(telemetry).currentLocation!;
      const speedBeforeCoast = state.speedKmh;
      drive.setKeyState({ up: false });
      for (let i = 0; i < 25; i++) {
        drive.step(0.04);
      }
      const locAfter = get(telemetry).currentLocation!;
      const speedAfterCoast = get(arcadeDriveState).speedKmh;
      assert.notEqual(locAfter.lat, locBefore.lat);
      assert.notEqual(locAfter.lng, locBefore.lng);
      assert.ok(speedAfterCoast < speedBeforeCoast - 15 && speedAfterCoast > 50);

      // Hold S -> brakes faster than coasting
      drive.setKeyState({ down: true });
      for (let i = 0; i < 10; i++) {
        drive.step(0.04);
      }
      const speedAfterBrake = get(arcadeDriveState).speedKmh;
      assert.ok(speedAfterBrake < speedAfterCoast - 25);

      // Accelerate to 90 km/h cap and verify high-speed steering turns slower (~35 deg/s)
      drive.setKeyState({ down: false, up: true });
      for (let i = 0; i < 60; i++) {
        drive.step(0.04);
      }
      assert.equal(get(arcadeDriveState).speedKmh, 90);
      const headingBefore = get(arcadeDriveState).heading;
      drive.setKeyState({ right: true });
      drive.step(1.0);
      const headingAfter = get(arcadeDriveState).heading;
      const deltaHeading = (headingAfter - headingBefore + 360) % 360;
      assert.ok(deltaHeading >= 33 && deltaHeading <= 37);

      // Instant stop zeroes speed immediately
      drive.instantStop();
      state = get(arcadeDriveState);
      assert.equal(state.speedKmh, 0);
      assert.equal(state.targetSpeedKmh, 0);
      assert.equal(get(telemetry).speed, 0);
    } finally {
      drive.stop();
      assert.equal(get(arcadeDriveState).active, false);
    }
  });
});
