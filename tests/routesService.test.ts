import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RoutesService } from '../src/lib/services/RoutesService';

function isValidLatLng(p: { lat: number; lng: number }): boolean {
  return (
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lng) &&
    p.lat >= -90 &&
    p.lat <= 90 &&
    p.lng >= -180 &&
    p.lng <= 180
  );
}

describe('RoutesService preset stress-test routes', () => {
  it('returns 6 unique presets with valid coordinates and waypoints', () => {
    const presets = RoutesService.getPresetRoutes();
    assert.equal(presets.length, 6);

    const ids = new Set(presets.map((p) => p.id));
    assert.equal(ids.size, 6);

    for (const preset of presets) {
      assert.ok(preset.id.length > 0);
      assert.ok(preset.flag.length > 0);
      assert.ok(preset.label.length > 0);
      assert.ok(preset.badge.length > 0);
      assert.ok(preset.description.length > 0);
      assert.ok(preset.originName.length > 0);
      assert.ok(preset.destinationName.length > 0);
      assert.ok(preset.name.length > 0);
      assert.ok(isValidLatLng(preset.origin), `Invalid origin for ${preset.id}`);
      assert.ok(isValidLatLng(preset.destination), `Invalid destination for ${preset.id}`);
      assert.ok(Array.isArray(preset.waypoints) && preset.waypoints.length > 0, `Missing waypoints for ${preset.id}`);
      for (const wp of preset.waypoints) {
        assert.ok(isValidLatLng(wp), `Invalid waypoint for ${preset.id}`);
      }
      assert.equal(RoutesService.getPresetRoute(preset.id).id, preset.id);
    }

    assert.equal(RoutesService.getPresetRoute('unknown-preset-id').id, presets[0].id);
  });
});
