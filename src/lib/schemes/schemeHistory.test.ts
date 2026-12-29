import { describe, it, expect } from 'vitest';
import { changesOf, summarise, type AuditRow } from '@/lib/schemes/schemeHistory';

const row = (over: Partial<AuditRow>): AuditRow => ({
  id: 'a', action: 'UPDATE', created_at: '2026-11-06T10:00:00Z',
  changed_fields: [], old_row: {}, new_row: {}, actor_user_id: null, ...over,
});

describe('scheme history', () => {
  it('names a creation and a deletion without diffing', () => {
    expect(summarise(row({ action: 'INSERT' }))).toBe('Scheme created');
    expect(summarise(row({ action: 'DELETE' }))).toBe('Scheme deleted');
  });

  it('calls a pause a pause, not "1 field changed"', () => {
    const r = row({ changed_fields: ['is_active'],
      old_row: { is_active: true }, new_row: { is_active: false } });
    expect(summarise(r)).toBe('Scheme paused');
    expect(changesOf(r)[0]).toMatchObject({ label: 'Status', from: 'Active', to: 'Inactive', worse: true });
  });

  it('flags a cut discount as less generous', () => {
    const c = changesOf(row({ changed_fields: ['discount_percentage'],
      old_row: { discount_percentage: 10 }, new_row: { discount_percentage: 5 } }))[0];
    expect(c).toMatchObject({ from: '10%', to: '5%', worse: true });
  });

  it('treats a RAISED threshold as worse, not better', () => {
    // A bigger buy requirement is harder to reach, even though the number grew.
    expect(changesOf(row({ changed_fields: ['buy_quantity'],
      old_row: { buy_quantity: 10 }, new_row: { buy_quantity: 20 } }))[0].worse).toBe(true);
    expect(changesOf(row({ changed_fields: ['buy_quantity'],
      old_row: { buy_quantity: 20 }, new_row: { buy_quantity: 10 } }))[0].worse).toBe(false);
  });

  it('treats an earlier end date as worse and a later one as fine', () => {
    expect(changesOf(row({ changed_fields: ['end_date'],
      old_row: { end_date: '2026-12-31' }, new_row: { end_date: '2026-11-30' } }))[0].worse).toBe(true);
    expect(changesOf(row({ changed_fields: ['end_date'],
      old_row: { end_date: '2026-11-30' }, new_row: { end_date: '2026-12-31' } }))[0].worse).toBe(false);
  });

  it('ignores housekeeping columns so a save is not reported as a change', () => {
    const r = row({ changed_fields: ['updated_at', 'updated_by'] });
    expect(changesOf(r)).toHaveLength(0);
    expect(summarise(r)).toBe('Saved with no visible change');
  });

  it('reads a missing value as "not set" rather than null', () => {
    expect(changesOf(row({ changed_fields: ['end_date'],
      old_row: { end_date: null }, new_row: { end_date: '2026-11-30' } }))[0].from).toBe('not set');
  });
});
