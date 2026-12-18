import { describe, it, expect } from 'vitest';
import {
  typeInfo, normaliseUnit, formatQty, formatBalance, formatReference, humaniseNotes,
} from '@/lib/inventory/ledgerTypes';

/* Every value below is one that really appears in
   distributor_inventory_transactions today. */
const VAN = { 'e7ae24f3-02ee-41a4-82fa-d3d9a3d8cac3': 'KA19MK8090' };

describe('ledger type labels', () => {
  it('names all 13 real types instead of calling them Adjustment', () => {
    const real = ['OPENING_STOCK', 'VAN_LOADOUT', 'UOM_CORRECTION', 'DISPATCH', 'inward',
      'RECONCILIATION', 'GRN', 'primary_order', 'VAN_SETTLE', 'PRODUCT_MERGE',
      'MARK_DAMAGED', 'MARK_EXPIRED', 'RESERVE'];
    for (const t of real) {
      const i = typeInfo(t);
      expect(i.family, t).not.toBe('other');
      expect(i.label, t).not.toMatch(/_/);
    }
  });

  it('gives GRN and inward the same label, since they are the same event', () => {
    expect(typeInfo('GRN').label).toBe(typeInfo('inward').label);
  });

  it('says so when a row has no type, rather than guessing', () => {
    expect(typeInfo(null).label).toBe('Not recorded');
  });

  it('replaces every underscore in a type it has never seen', () => {
    expect(typeInfo('SOME_NEW_THING').label).toBe('Some new thing');
  });

  it('separates a van transfer from a real issue', () => {
    expect(typeInfo('VAN_LOADOUT').family).toBe('transfer');
    expect(typeInfo('DISPATCH').family).toBe('issue');
  });
});

describe('units', () => {
  it('folds the five real spellings into two units', () => {
    expect(['GRAM', 'grams'].map(normaliseUnit)).toEqual(['g', 'g']);
    expect(['pcs', 'piece', 'PIECE'].map(normaliseUnit)).toEqual(['pcs', 'pcs', 'pcs']);
  });
});

describe('quantities', () => {
  it('signs a movement and offers kg when it is in grams', () => {
    expect(formatQty(10000, 'GRAM')).toEqual({ main: '+10,000 g', aside: '10 kg' });
    expect(formatQty(-6000, 'grams')).toEqual({ main: '-6,000 g', aside: '6 kg' });
  });
  it('does not offer kg below a kilo, or for pieces', () => {
    expect(formatQty(200, 'GRAM').aside).toBeNull();
    expect(formatQty(5000, 'pcs').aside).toBeNull();
  });
  it('shows a missing quantity as a dash, not as zero', () => {
    expect(formatQty(null, 'GRAM').main).toBe('—');
  });
  it('never signs a balance, because it is a position not a movement', () => {
    expect(formatBalance(9120, 'GRAM')).toBe('9,120 g');
    expect(formatBalance(-2000, 'GRAM')).toBe('-2,000 g');
  });
});

describe('references and notes', () => {
  it('turns a van uuid reference into its registration', () => {
    expect(formatReference('van:e7ae24f3-02ee-41a4-82fa-d3d9a3d8cac3', VAN))
      .toBe('Van KA19MK8090');
  });
  it('still says what it is when the van is unknown', () => {
    expect(formatReference('van:c748da9f-a742-4b0a-9e11-2fcb7a653199', VAN)).toBe('Van day');
  });
  it('leaves a real document number alone', () => {
    expect(formatReference('GRN-2026-0012', VAN)).toBe('GRN-2026-0012');
  });
  it('swaps the uuid inside a note for the registration', () => {
    expect(humaniseNotes(
      'van e7ae24f3-02ee-41a4-82fa-d3d9a3d8cac3 2026-11-05: available 2000', VAN))
      .toBe('van KA19MK8090 2026-11-05: available 2000');
  });
});
