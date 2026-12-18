import { describe, expect, it } from 'vitest';
import {
  configFromRow, configToRow, DEFAULT_RETAILER_FORM_CONFIG as D, matchOption, missingRequired, optionsWith,
} from './retailerFormConfig';

const full = {
  phone: '9', latitude: '1', longitude: '2', retailType: 'Hotel', category: 'Category A', parentType: 'Company',
};

describe('retailer form config', () => {
  it('falls back to the defaults when nothing usable is saved', () => {
    expect(configFromRow(null)).toEqual(D);
    expect(configFromRow({ retail_types: [], categories: 'x' }).retailTypes).toEqual(D.retailTypes);
  });
  it('survives a save and read, dropping blanks, repeats and unknown fields', () => {
    expect(configFromRow(configToRow(D))).toEqual(D);
    const c = configFromRow({ ...configToRow(D), retail_types: [' Mobile shop ', '', 'mobile SHOP', 'TV'], required_fields: ['gps', 'nonsense'] });
    expect(c.retailTypes).toEqual(['Mobile shop', 'TV']);
    expect(c.required).toEqual(['gps']);
  });
  it('lets nothing be mandatory', () => {
    const c = configFromRow({ ...configToRow(D), required_fields: [] });
    expect(missingRequired(c, {})).toEqual({});
  });
  it('asks for exactly what the old form asked for', () => {
    expect(Object.keys(missingRequired(D, {})).sort()).toEqual(['category', 'location', 'parentType', 'phone', 'retailType']);
    expect(missingRequired(D, full)).toEqual({});
  });
  it('counts spaces as empty', () => {
    expect(missingRequired(D, { ...full, phone: '  ' })).toHaveProperty('phone');
  });
  it('skips fields the form does not show, and photos without a network', () => {
    const c = { ...D, required: ['photo' as const, 'parent_type' as const] };
    expect(missingRequired(c, {}, { offline: true })).toEqual({ parentType: 'Parent type is required' });
    expect(missingRequired(c, {}, { shown: ['photo'] })).toEqual({ photo_url: 'Retailer photo is required' });
  });
  it('keeps a shop value that left the list, without doubling a known one', () => {
    expect(optionsWith(['A'], 'Old')).toEqual(['Old', 'A']);
    expect(optionsWith(['A'], 'a')).toEqual(['A']);
    expect(matchOption(['Hotel'], ' hotel ')).toBe('Hotel');
  });
});
