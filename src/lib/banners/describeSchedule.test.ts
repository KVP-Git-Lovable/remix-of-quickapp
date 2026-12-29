import { describe, it, expect } from 'vitest';
import { describeSchedule, EMPTY_SCHEDULE } from '@/components/admin/notifications/SchedulePicker';

const s = (over: Partial<typeof EMPTY_SCHEDULE>) => ({ ...EMPTY_SCHEDULE, ...over });

describe('describeSchedule', () => {
  it('describes a continuous banner', () => {
    expect(describeSchedule(EMPTY_SCHEDULE)).toMatch(/continuously/i);
  });
  it('describes daily hours', () => {
    expect(describeSchedule(s({ recurrence: 'daily', time_from: '09:00', time_to: '18:00' })))
      .toBe('Every day, 09:00 to 18:00.');
  });
  it('says when a window runs through midnight rather than showing it backwards', () => {
    expect(describeSchedule(s({ recurrence: 'daily', time_from: '22:00', time_to: '02:00' })))
      .toBe('Every day, 22:00 until 02:00 the next morning.');
  });
  it('names the weekdays in week order, not the order they were clicked', () => {
    expect(describeSchedule(s({ recurrence: 'weekly', days_of_week: [5, 1] })))
      .toBe('Mon, Fri, all day.');
  });
  it('warns when a weekly banner names no day', () => {
    expect(describeSchedule(s({ recurrence: 'weekly' }))).toMatch(/never appear/);
  });
  it('warns when a monthly banner names no date', () => {
    expect(describeSchedule(s({ recurrence: 'monthly' }))).toMatch(/never appear/);
  });
  it('sorts the dates of the month', () => {
    expect(describeSchedule(s({ recurrence: 'monthly', days_of_month: [15, 1] })))
      .toBe('Day 1, 15 of each month, all day.');
  });
  it('handles one-sided hours', () => {
    expect(describeSchedule(s({ recurrence: 'daily', time_from: '09:00' })))
      .toBe('Every day, from 09:00 onwards.');
    expect(describeSchedule(s({ recurrence: 'daily', time_to: '18:00' })))
      .toBe('Every day, until 18:00.');
  });
  it('describes set times a day rather than a window', () => {
    expect(describeSchedule(s({ recurrence: 'daily', daily_times: ['19:00', '09:00'], slot_minutes: 90 })))
      .toBe('Every day, 2 times a day (09:00, 19:00), each showing for 90 minutes.');
  });
  it('sorts the times, so the order they were typed does not show', () => {
    expect(describeSchedule(s({ recurrence: 'daily', daily_times: ['18:00', '08:00'], slot_minutes: 60 })))
      .toMatch(/\(08:00, 18:00\)/);
  });
  it('asks for the times when the count is set but they are blank', () => {
    expect(describeSchedule(s({ recurrence: 'daily', daily_times: ['', ''] })))
      .toBe('Pick the times it should appear.');
  });
  it('set times still respect the chosen weekdays', () => {
    expect(describeSchedule(s({ recurrence: 'weekly', days_of_week: [1, 5], daily_times: ['09:00'], slot_minutes: 90 })))
      .toBe('Mon, Fri, 1 time a day (09:00), each showing for 90 minutes.');
  });
  it('still warns about a weekly banner with no day, even with times set', () => {
    expect(describeSchedule(s({ recurrence: 'weekly', daily_times: ['09:00'] }))).toMatch(/never appear/);
  });
});
