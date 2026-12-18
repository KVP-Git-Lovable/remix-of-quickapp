import { describe, it, expect } from 'vitest';
import { resolveState } from './indianStates';

/**
 * Every statename that pincode_master actually holds, taken from
 * `select distinct statename from pincode_master` (37 values, both envs).
 *
 * lookup_pincode() returns these through initcap(lower(...)), so that is the
 * spelling the address form feeds to the state picker. If one of them fails to
 * resolve, the pincode lookup silently leaves the State box empty for every
 * address in that state -- which is exactly the kind of gap that only shows up
 * in the field, so it is pinned here.
 */
const MASTER_STATES = [
  'ANDAMAN AND NICOBAR ISLANDS', 'ANDHRA PRADESH', 'ARUNACHAL PRADESH', 'ASSAM',
  'BIHAR', 'CHANDIGARH', 'CHHATTISGARH', 'DELHI', 'GOA', 'GUJARAT', 'HARYANA',
  'HIMACHAL PRADESH', 'JAMMU AND KASHMIR', 'JHARKHAND', 'KARNATAKA', 'KERALA',
  'LADAKH', 'LAKSHADWEEP', 'MADHYA PRADESH', 'MAHARASHTRA', 'MANIPUR',
  'MEGHALAYA', 'MIZORAM', 'NAGALAND', 'ODISHA', 'PUDUCHERRY', 'PUNJAB',
  'RAJASTHAN', 'SIKKIM', 'TAMIL NADU', 'TELANGANA',
  'THE DADRA AND NAGAR HAVELI AND DAMAN AND DIU', 'TRIPURA', 'UTTAR PRADESH',
  'UTTARAKHAND', 'WEST BENGAL',
];

// initcap(lower(x)) in Postgres, which is what the RPC returns.
const initcap = (s: string) =>
  s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

describe('pincode_master statenames resolve to a GST state', () => {
  it.each(MASTER_STATES)('resolves %s', (raw) => {
    expect(resolveState(initcap(raw))?.name).toBeTruthy();
  });

  it('resolves the raw upper-case spelling too', () => {
    const unresolved = MASTER_STATES.filter((s) => !resolveState(s));
    expect(unresolved).toEqual([]);
  });

  it("ignores the master's junk 'NA' value", () => {
    expect(resolveState('NA')).toBeNull();
  });
});
