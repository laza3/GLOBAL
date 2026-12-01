import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeSessionPrice, validatePricingConfig, type PricingConfig } from '../../shared/pricing';

const MIN = 60_000;
/** Grille communiquée par TF POOL : 30 min = 5 000 Ar, 1 h = 8 000 Ar, la grille se répète au-delà. */
const tfpool: PricingConfig = {
  tiers: [{ upTo: 30, price: 5000 }, { upTo: 60, price: 8000 }],
  extraStepMinutes: null, extraStepPrice: null, repeatGrid: true,
  roundingMode: 'none', roundingStepMinutes: 1, graceMinutes: 0,
};
const price = (cfg: PricingConfig, minutes: number) => computeSessionPrice(cfg, minutes * MIN);

describe('Tarification — règle « répéter la grille » (TF POOL)', () => {
  it('exemples du gérant : 1 h 30 = 13 000, 2 h = 16 000, 2 h 30 = 21 000, 3 h = 24 000', () => {
    assert.equal(price(tfpool, 90).amount, 8000 + 5000);
    assert.equal(price(tfpool, 120).amount, 8000 * 2);
    assert.equal(price(tfpool, 150).amount, 8000 * 2 + 5000);
    assert.equal(price(tfpool, 180).amount, 8000 * 3);
    assert.equal(price(tfpool, 210).amount, 8000 * 3 + 5000);
  });

  it('bornes : chaque tranche entamée est due, jusqu’à la durée incluse', () => {
    const table: [number, number][] = [
      [1, 5000], [30, 5000], [31, 8000], [60, 8000], // grille d'origine inchangée
      [61, 13000], [90, 13000], [91, 16000], [120, 16000],
      [121, 21000], [150, 21000], [151, 24000], [180, 24000], [181, 29000],
    ];
    for (const [m, a] of table) assert.equal(price(tfpool, m).amount, a, `${m} min`);
    for (let m = 1; m <= 600; m++) assert.equal(price(tfpool, m).needsReview, false);
  });

  it('jamais de prix qui baisse quand le temps augmente (minute par minute, 10 h)', () => {
    let prev = 0;
    for (let m = 1; m <= 600; m++) {
      const a = price(tfpool, m).amount;
      assert.ok(a >= prev, `${m} min : ${a} < ${prev}`);
      prev = a;
    }
  });

  it('la grille d’origine n’est pas modifiée en dessous d’1 h, avec ou sans la règle', () => {
    const without = { ...tfpool, repeatGrid: false };
    for (let m = 1; m <= 60; m++) assert.equal(price(tfpool, m).amount, price(without, m).amount, `${m} min`);
  });

  it('sans la règle (ou ancienne session sans ce champ) : comportement d’origine, montant à valider au-delà de la grille', () => {
    const { repeatGrid: _omit, ...old } = tfpool;
    const r = price(old as PricingConfig, 90);
    assert.equal(r.needsReview, true);
    assert.equal(r.amount, 8000);
    assert.equal(price({ ...tfpool, repeatGrid: false }, 90).needsReview, true);
  });

  it('tolérance et arrondi s’appliquent avant la règle', () => {
    assert.equal(price({ ...tfpool, graceMinutes: 5 }, 95).amount, 13000); // 95 − 5 = 90 min
    assert.equal(price({ ...tfpool, graceMinutes: 5 }, 125).amount, 16000); // 125 − 5 = 120 min
    assert.equal(price({ ...tfpool, roundingMode: 'up', roundingStepMinutes: 15 }, 76).amount, 13000); // 76 → 90 min
  });

  it('grille d’une seule tranche : 1 h = 8 000, 1 h 30 = 16 000 (heure entamée), 2 h = 16 000', () => {
    const one: PricingConfig = { ...tfpool, tiers: [{ upTo: 60, price: 8000 }] };
    assert.equal(price(one, 60).amount, 8000);
    assert.equal(price(one, 90).amount, 16000);
    assert.equal(price(one, 120).amount, 16000);
    assert.equal(price(one, 121).amount, 24000);
  });

  it('exclusive avec « minutes supplémentaires » (une seule règle au-delà de la grille)', () => {
    assert.deepEqual(validatePricingConfig(tfpool), []);
    const both = validatePricingConfig({ ...tfpool, extraStepMinutes: 30, extraStepPrice: 3000 });
    assert.ok(both.some((e) => /UNE seule règle/.test(e)));
  });
});
