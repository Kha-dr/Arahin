import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BlePacketProtocol, KilasSignal } from '../src/lib/engine/BlePacketProtocol';
import { computeAutoZoomScale } from '../src/lib/stores/spatialStore';

describe('Auto-Zoom & SET_ZOOM Protocol Tests', () => {
  it('computes expected scale and band across all 4 speed bands', () => {
    const slow = computeAutoZoomScale(2.0, 10, null, 'city');
    assert.equal(slow.band, 'slow');
    assert.equal(slow.scale, 2.4); // 2.0 * 1.20

    const city = computeAutoZoomScale(2.0, 40, null, 'city');
    assert.equal(city.band, 'city');
    assert.equal(city.scale, 2.0); // 2.0 * 1.00

    const fast = computeAutoZoomScale(2.0, 65, null, 'city');
    assert.equal(fast.band, 'fast');
    assert.equal(fast.scale, 1.5); // 2.0 * 0.75

    const highway = computeAutoZoomScale(2.0, 95, null, 'fast');
    assert.equal(highway.band, 'highway');
    assert.equal(highway.scale, 1.15); // 2.0 * 0.58 = 1.16 -> rounded nearest 0.05 = 1.15
  });

  it('holds band inside hysteresis dead zones when rising vs falling', () => {
    // 54 km/h is inside city<->fast dead zone (52..58)
    const rising54 = computeAutoZoomScale(2.0, 54, null, 'city');
    assert.equal(rising54.band, 'city');
    assert.equal(rising54.scale, 2.0);

    const falling54 = computeAutoZoomScale(2.0, 54, null, 'fast');
    assert.equal(falling54.band, 'fast');
    assert.equal(falling54.scale, 1.5);

    // 25 km/h is inside slow<->city dead zone (22..28)
    assert.equal(computeAutoZoomScale(2.0, 25, null, 'slow').band, 'slow');
    assert.equal(computeAutoZoomScale(2.0, 25, null, 'city').band, 'city');

    // 80 km/h is inside fast<->highway dead zone (77..83)
    assert.equal(computeAutoZoomScale(2.0, 80, null, 'fast').band, 'fast');
    assert.equal(computeAutoZoomScale(2.0, 80, null, 'highway').band, 'highway');

    // Exact transition thresholds
    assert.equal(computeAutoZoomScale(2.0, 28, null, 'slow').band, 'city');
    assert.equal(computeAutoZoomScale(2.0, 58, null, 'city').band, 'fast');
    assert.equal(computeAutoZoomScale(2.0, 83, null, 'fast').band, 'highway');
    assert.equal(computeAutoZoomScale(2.0, 77, null, 'highway').band, 'fast');
    assert.equal(computeAutoZoomScale(2.0, 52, null, 'fast').band, 'city');
    assert.equal(computeAutoZoomScale(2.0, 22, null, 'city').band, 'slow');
  });

  it('applies turn-proximity boost at 30m overriding highway zoom-out', () => {
    // At 100 km/h (highway = 0.58x) with turn at 30m, turnFactor = 1.0 -> mult blends to 1.20x
    const approachingTurn = computeAutoZoomScale(2.0, 100, 30, 'highway');
    assert.equal(approachingTurn.band, 'highway');
    assert.equal(approachingTurn.scale, 2.4);

    // At 75m, turnFactor = (120 - 75) / 90 = 0.5 -> mult = 0.58 + (1.20 - 0.58)*0.5 = 0.89 -> 2.0*0.89 = 1.78 -> 1.8
    const midTurn = computeAutoZoomScale(2.0, 100, 75, 'highway');
    assert.equal(midTurn.scale, 1.8);

    // Beyond 120m (e.g. 200m), no turn boost
    const farTurn = computeAutoZoomScale(2.0, 100, 200, 'highway');
    assert.equal(farTurn.scale, 1.15);
  });

  it('clamps computed scale to [0.6, 4.5]', () => {
    const minClamped = computeAutoZoomScale(0.7, 110, null, 'highway');
    assert.equal(minClamped.scale, 0.6);

    const maxClamped = computeAutoZoomScale(4.2, 10, null, 'slow');
    assert.equal(maxClamped.scale, 4.5);
  });

  it('decodes KilasSignal.SET_ZOOM (0x0E) packet with param1 scale_px_per_100m', () => {
    const pkt = BlePacketProtocol.decodeSignalPacket(
      new Uint8Array([0xBB, 0x0E, 0x00, 0xFA, 0x00, 0x00])
    );
    assert.ok(pkt);
    assert.equal(pkt.signal, KilasSignal.SET_ZOOM);
    assert.equal(pkt.param1, 250);
    assert.equal(pkt.param2, 0);
  });
});
