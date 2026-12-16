import { describe, expect, it } from 'vitest';
import {
  matchIndianState, mergeRegion, regionFromNominatim, stateForForm, suggestionFromPhoton,
} from './addressLookup';

const bharathMall = {
  properties: {
    osm_type: 'W', osm_id: 159454798, name: 'Bharath Mall', street: 'Bejai Kavoor Road',
    district: 'Ladyhill', city: 'Mangaluru', county: 'Mangaluru taluk', state: 'Karnataka',
    country: 'India', postcode: '575001', countrycode: 'IN',
  },
  geometry: { coordinates: [74.8409906, 12.8864571] },
};

describe('selecting a searched address', () => {
  it('fills PIN code, state and country from the selected address', () => {
    const s = suggestionFromPhoton(bharathMall)!;
    expect(s.pincode).toBe('575001');
    expect(s.state).toBe('Karnataka');
    expect(s.country).toBe('India');
    expect(s.address).toBe('Bharath Mall, Bejai Kavoor Road, Ladyhill, Mangaluru, Karnataka, 575001');
  });

  it('selects the state the way the State picker lists it', () => {
    expect(matchIndianState('KARNATAKA')).toBe('Karnataka');
    expect(matchIndianState('Orissa')).toBe('Odisha');
    expect(matchIndianState('NCT of Delhi')).toBe('Delhi');
    expect(matchIndianState('Jammu & Kashmir')).toBe('Jammu and Kashmir');
    expect(matchIndianState('Pondicherry')).toBe('Puducherry');
  });

  it('keeps a state outside India as written instead of dropping it', () => {
    expect(matchIndianState('Dubai')).toBe('');
    expect(stateForForm('Dubai', 'United Arab Emirates')).toBe('Dubai');
  });

  it('takes a missing PIN code from the second lookup without changing what was found', () => {
    const noPin = suggestionFromPhoton({
      ...bharathMall, properties: { ...bharathMall.properties, postcode: undefined },
    })!;
    expect(noPin.pincode).toBe('');
    const extra = regionFromNominatim({
      address: { state: 'Karnataka', postcode: '575003', country: 'India' },
    });
    const done = mergeRegion(noPin, extra);
    expect(done.pincode).toBe('575003');
    expect(done.state).toBe('Karnataka');
    expect(done.country).toBe('India');
    expect(mergeRegion(suggestionFromPhoton(bharathMall)!, extra).pincode).toBe('575001');
  });
});
