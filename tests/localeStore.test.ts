import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { translations, type SupportedLocale } from '../src/lib/stores/localeStore';

describe('LocaleStore & i18n Tests', () => {
  test('should have identical top-level and nested key structures for all supported languages', () => {
    const idKeys = Object.keys(translations.id).sort();
    const enKeys = Object.keys(translations.en).sort();
    assert.deepEqual(idKeys, enKeys, 'Top level translation keys must match');

    for (const section of idKeys) {
      const idSection = (translations.id as any)[section];
      const enSection = (translations.en as any)[section];

      const idSubkeys = Object.keys(idSection).sort();
      const enSubkeys = Object.keys(enSection).sort();

      assert.deepEqual(
        idSubkeys,
        enSubkeys,
        `Subkeys for section "${section}" must be identical between Indonesian and English`
      );

      // Verify no empty translation values
      for (const key of idSubkeys) {
        assert.ok(idSection[key].length > 0, `id.${section}.${key} must not be empty`);
        assert.ok(enSection[key].length > 0, `en.${section}.${key} must not be empty`);
      }
    }
  });

  test('should provide proper Indonesian translations for key HUD and BLE navigation terms', () => {
    assert.equal(translations.id.app.title, 'Arahin');
    assert.equal(translations.id.ble.kilas, 'KILAS');
    assert.equal(translations.id.ble.scanConnect, 'Pindai & Sambungkan Kilas');
    assert.equal(translations.id.settings.colorPalette, 'Palet Warna HUD');
    assert.equal(translations.id.tbt.turnLeft, '↰ Belok Kiri');
    assert.equal(translations.id.tbt.turnRight, '↱ Belok Kanan');
    assert.equal(translations.id.tbt.uTurn, '⮌ Putar Balik');
  });

  test('should provide proper English translations for key HUD and BLE navigation terms', () => {
    assert.equal(translations.en.app.title, 'Arahin');
    assert.equal(translations.en.ble.kilas, 'KILAS');
    assert.equal(translations.en.ble.scanConnect, 'Scan & Connect Kilas');
    assert.equal(translations.en.settings.colorPalette, 'HUD Color Palette');
    assert.equal(translations.en.tbt.turnLeft, '↰ Turn Left');
    assert.equal(translations.en.tbt.turnRight, '↱ Turn Right');
    assert.equal(translations.en.tbt.uTurn, '⮌ U-Turn');
  });
});
