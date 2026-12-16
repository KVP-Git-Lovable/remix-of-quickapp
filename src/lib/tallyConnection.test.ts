import { describe, expect, it } from 'vitest';
import { alertToShow, durationText, incidentReasons, reasonHelp, reasonLabel, tallyTone, type TallyNotification } from './tallyConnection';

const NOW = Date.parse('2026-12-16T05:00:00Z');
const alert = (over: Partial<TallyNotification> = {}): TallyNotification => ({
  id: 'n1', title: 'Tally sync interrupted', message: 'TallyPrime is closed.', is_read: false,
  created_at: '2026-12-16T04:59:00Z', metadata: { state: 'interrupted', reason: 'tally_unreachable' }, ...over,
});

describe('alertToShow', () => {
  it('shows an unread alert and nothing when there is none', () => {
    expect(alertToShow(alert(), null, NOW)?.id).toBe('n1');
    expect(alertToShow(null, null, NOW)).toBeNull();
  });
  it('does not show an alert that was read or dismissed', () => {
    expect(alertToShow(alert({ is_read: true }), null, NOW)).toBeNull();
    expect(alertToShow(alert(), 'n1', NOW)).toBeNull();
    expect(alertToShow(alert(), 'an-older-one', NOW)?.id).toBe('n1');
  });
  it('keeps showing an interruption from yesterday, but not a restored message from yesterday', () => {
    const created_at = '2026-12-15T04:00:00Z';
    expect(alertToShow(alert({ created_at }), null, NOW)).not.toBeNull();
    expect(alertToShow(alert({ created_at, metadata: { state: 'restored' } }), null, NOW)).toBeNull();
    expect(alertToShow(alert({ metadata: { state: 'restored' } }), null, NOW)).not.toBeNull();
  });
});

describe('words', () => {
  it('gives each kind of alert its tone', () => {
    expect(tallyTone('restored', 'tally_unreachable')).toBe('ok');
    expect(tallyTone('interrupted', 'no_company')).toBe('warn');
    expect(tallyTone('interrupted', 'connector_silent')).toBe('bad');
  });
  it('has words for a reason it does not know', () => {
    expect(reasonLabel('something_new')).toBe('The connection was interrupted');
    expect(reasonHelp('something_new')).toBe('Check the connector PC.');
  });
  it('writes durations like the database does', () => {
    const minute = 60_000;
    expect([0.2, 1, 2, 60, 61, 928, 1440, 1500, 2 * 1440 + 125].map((m) => durationText(m * minute))).toEqual([
      'less than a minute', '1 minute', '2 minutes', '1 hour', '1 hour 1 minute', '15 hours 28 minutes', '1 day', '1 day 1 hour', '2 days 2 hours']);
  });
});

describe('incidentReasons', () => {
  const at = '2026-12-16T04:00:00Z';
  it('lists every cause once', () => {
    expect(incidentReasons({ reason: 'tally_unreachable', causes: [{ reason: 'tally_unreachable', at }, { reason: 'no_company', at }, { reason: 'tally_unreachable', at }] }))
      .toEqual(['tally_unreachable', 'no_company']);
    expect(incidentReasons({ reason: 'stopped', causes: null })).toEqual(['stopped']);
  });
  it('replaces "not responding" by the reason that was learned afterwards', () => {
    expect(incidentReasons({ reason: 'quickapp_unreachable', causes: [{ reason: 'connector_silent', at }] })).toEqual(['quickapp_unreachable']);
    expect(incidentReasons({ reason: 'connector_silent', causes: [{ reason: 'tally_unreachable', at }, { reason: 'connector_silent', at }] }))
      .toEqual(['tally_unreachable', 'connector_silent']);
  });
});
