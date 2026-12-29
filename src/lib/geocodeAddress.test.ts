import { describe, it, expect } from 'vitest';
import { partsFromNominatim } from './geocodeAddress';

describe('partsFromNominatim', () => {
  // The exact reverse-geocode shape for 12.8858712, 74.8408504 -- the Mangaluru
  // pin from the Add Retailer screen, where the address line read
  // "Bejai Kavoor Road, Ladyhill, Mangaluru, Dakshina Kannada, Karnataka, 575001"
  // while Pincode, City, State and Country all stayed empty.
  it('fills the whole block from a Mangaluru pin', () => {
    expect(partsFromNominatim({
      road: 'Bejai Kavoor Road', suburb: 'Ladyhill', city: 'Mangaluru',
      state_district: 'Dakshina Kannada', state: 'Karnataka',
      postcode: '575001', country: 'India',
    })).toEqual({
      pincode: '575001', city: 'Mangaluru', district: 'Dakshina Kannada',
      state: 'Karnataka', country: 'India',
    });
  });

  it('prefers the town over the locality for City', () => {
    // Ladyhill is a locality inside Mangaluru; the City box wants the town.
    expect(partsFromNominatim({ suburb: 'Ladyhill', city: 'Mangaluru' }).city).toBe('Mangaluru');
    // suburb is only a fallback when no settlement name came back at all.
    expect(partsFromNominatim({ suburb: 'Ladyhill' }).city).toBe('Ladyhill');
  });

  it('resolves a state spelling the picker would not accept', () => {
    expect(partsFromNominatim({ state: 'Orissa' }).state).toBe('Odisha');
  });

  it('drops a state it cannot resolve rather than writing junk', () => {
    expect(partsFromNominatim({ state: 'Somewhere Else' }).state).toBeUndefined();
  });

  it('ignores a non-Indian postcode format', () => {
    expect(partsFromNominatim({ postcode: 'SW1A 1AA' }).pincode).toBeUndefined();
    expect(partsFromNominatim({ postcode: '575 001' }).pincode).toBe('575001');
  });

  it('survives a geocoder that returns nothing useful', () => {
    expect(partsFromNominatim(null)).toEqual({});
    expect(partsFromNominatim({})).toEqual({});
  });
});
