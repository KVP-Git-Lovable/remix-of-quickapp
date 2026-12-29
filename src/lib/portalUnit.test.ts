import { describe, expect, it } from 'vitest';
import { portalLineUnit, portalUnit } from './portalUnit';

describe('portal units', () => {
  it('sells weight products by the kilogram, also when their base unit is the gram', () => {
    for (const u of ['kg', 'KG', ' Kilogram ', 'gram', 'Grams']) expect(portalUnit(u)).toBe('KG');
  });
  it('keeps the unit of other products', () => {
    expect(portalUnit('Nos')).toBe('NOS');
    expect(portalUnit(null)).toBe('PC');
  });
  it('reads every line of a weight product as KG, except grams', () => {
    for (const u of ['PC', 'Pieces', 'units', 'kg', '', null]) expect(portalLineUnit(u, 'kg')).toBe('KG');
    expect(portalLineUnit('Grams', 'kg')).toBe('Grams');
  });
  it('leaves lines of other products alone', () => {
    expect(portalLineUnit('PC', 'Nos')).toBe('PC');
    expect(portalLineUnit(null, 'Nos')).toBe('NOS');
  });
});
