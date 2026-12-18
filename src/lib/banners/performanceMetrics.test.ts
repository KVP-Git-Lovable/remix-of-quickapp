import { describe, it, expect } from 'vitest';
import { formatValue, boardSizeLabel, metricLabel, periodLabel } from './performanceMetrics';

describe('formatValue', () => {
  it('writes money in whole rupees', () => {
    expect(formatValue('order_value', 53540.38)).toBe('₹53,540');
  });
  it('keeps one decimal on achievement, where the gap matters', () => {
    expect(formatValue('target_achievement', 99.44)).toBe('99.4%');
    expect(formatValue('target_achievement', 0)).toBe('0.0%');
  });
  it('labels points', () => {
    expect(formatValue('gamification_points', 2480)).toBe('2,480 pts');
  });
  it('leaves plain counts plain', () => {
    expect(formatValue('new_retailers', 12)).toBe('12');
  });
  it('survives null and nonsense rather than printing NaN', () => {
    expect(formatValue('orders_placed', null)).toBe('0');
    expect(formatValue('order_value', 'abc')).toBe('0');
  });
});

describe('boardSizeLabel', () => {
  it('says everyone when the board is not cut', () => {
    expect(boardSizeLabel(0)).toBe('Everyone, scrolling');
  });
  it('names the cut otherwise', () => {
    expect(boardSizeLabel(5)).toBe('Top 5');
  });
});

describe('labels', () => {
  it('reads known ids', () => {
    expect(metricLabel('new_retailers')).toBe('New retailers added');
    expect(periodLabel('last_month')).toBe('Last month');
  });
  it('falls back to the raw id rather than blank', () => {
    expect(metricLabel('something_new')).toBe('something_new');
  });
});
