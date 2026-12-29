import { describe, it, expect } from 'vitest';
import { kindOf, kindLabel, kindTone, KNOWN_TYPES, KINDS } from '@/lib/notifications/kinds';

/* The grouping is the whole point: `type` is the engine's own word and says
   nothing about which feature sent the notification. */
describe('kindOf', () => {
  it('maps the real type values seen in the database', () => {
    expect(kindOf('leaderboard_banner')).toBe('podium');
    expect(kindOf('report_delivery')).toBe('report');
    expect(kindOf('broadcast')).toBe('announcement');
    expect(kindOf('beat_coverage_alert')).toBe('alert');
    expect(kindOf('RECORD_CREATED')).toBe('record');
    expect(kindOf('spotlight')).toBe('spotlight');
  });
  it('puts anything unrecognised in Other rather than dropping it', () => {
    expect(kindOf('something_new')).toBe('other');
    expect(kindOf(null)).toBe('other');
    expect(kindOf(undefined)).toBe('other');
  });
});

/* The three that were wrong at first: a point award is not a banner, a
   redemption is not a record change, and `info` is the app talking about
   itself rather than an announcement anybody wrote. */
describe('kinds that are easy to confuse', () => {
  it('keeps point awards and rewards out of Spotlight', () => {
    expect(kindOf('gamification')).toBe('points');
    expect(kindOf('success')).toBe('points');
    expect(kindOf('spotlight')).toBe('spotlight');
  });
  it('keeps the app talking about itself out of Announcement', () => {
    expect(kindOf('info')).toBe('system');
    expect(kindOf('broadcast')).toBe('announcement');
  });
});

describe('kindLabel', () => {
  it('reads as a person would say it', () => {
    expect(kindLabel('podium')).toBe('Leaderboard');
    expect(kindLabel('record')).toBe('Record change');
  });
  it('falls back to Other', () => {
    expect(kindLabel('nonsense')).toBe('Other');
  });
});

describe('kindTone', () => {
  it('gives every known type a colour', () => {
    for (const t of KNOWN_TYPES) expect(kindTone(kindOf(t))).toBeTruthy();
  });
  it('gives Other a neutral one', () => {
    expect(kindTone('other')).toContain('muted');
  });
});

describe('KNOWN_TYPES', () => {
  it('lists no type twice, or a row would match two kinds', () => {
    expect(new Set(KNOWN_TYPES).size).toBe(KNOWN_TYPES.length);
  });
  it('covers every kind', () => {
    expect(KINDS.every(k => k.types.length > 0)).toBe(true);
  });
});
