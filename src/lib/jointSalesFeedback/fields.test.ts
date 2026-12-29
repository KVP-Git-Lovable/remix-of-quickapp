import { describe, it, expect } from 'vitest';
import {
  matchDropdown,
  matchStars,
  matchAmount,
  sanitiseParsedFeedback,
  DROPDOWN_OPTIONS,
} from './fields';

describe('matchDropdown', () => {
  it('takes an exact option', () => {
    expect(matchDropdown('pricing_feedback', 'Very competitive')).toBe('Very competitive');
  });

  it('ignores case and punctuation, which the model varies', () => {
    expect(matchDropdown('pricing_feedback', 'very competitive')).toBe('Very competitive');
    expect(matchDropdown('placement_feedback', 'excellent prime shelf space'))
      .toBe('Excellent - Prime shelf space');
  });

  it('accepts the half a person actually says', () => {
    // Nobody says the whole "Excellent - Prime shelf space" out loud.
    expect(matchDropdown('placement_feedback', 'prime shelf space'))
      .toBe('Excellent - Prime shelf space');
    expect(matchDropdown('willingness_to_grow_range', 'Ready to expand'))
      .toBe('Highly willing - Ready to expand');
  });

  it('refuses a value that is not an option, rather than guessing', () => {
    // Guessing here would silently change the visit score.
    expect(matchDropdown('pricing_feedback', 'quite pricey I suppose')).toBeNull();
    expect(matchDropdown('pricing_feedback', '')).toBeNull();
    expect(matchDropdown('pricing_feedback', null)).toBeNull();
  });

  it('will not take an option that belongs to a different field', () => {
    expect(matchDropdown('pricing_feedback', 'Poor - Not visible')).toBeNull();
  });

  it('every declared option matches itself', () => {
    for (const [field, options] of Object.entries(DROPDOWN_OPTIONS)) {
      for (const option of options) {
        expect(matchDropdown(field, option)).toBe(option);
      }
    }
  });
});

describe('matchStars', () => {
  it('accepts 1 to 5', () => {
    expect(matchStars(4)).toBe('4');
    expect(matchStars('2')).toBe('2');
  });

  it('rounds a model that answers 4.6', () => {
    expect(matchStars(4.6)).toBe('5');
  });

  it('rejects out of range and nonsense', () => {
    expect(matchStars(0)).toBeNull();
    expect(matchStars(9)).toBeNull();
    expect(matchStars('good')).toBeNull();
    expect(matchStars(undefined)).toBeNull();
  });
});

describe('matchAmount', () => {
  it('reads plain numbers and rupee formatting', () => {
    expect(matchAmount('5000')).toBe('5000');
    expect(matchAmount('₹25,000')).toBe('25000');
    expect(matchAmount('Rs. 1200')).toBe('1200');
  });

  it('reads the scales reps actually speak', () => {
    expect(matchAmount('fifty thousand')).toBeNull(); // words without digits are not a number
    expect(matchAmount('50 thousand')).toBe('50000');
    expect(matchAmount('1.5 lakh')).toBe('150000');
    expect(matchAmount('2 lakhs')).toBe('200000');
    expect(matchAmount('25k')).toBe('25000');
    expect(matchAmount('1 crore')).toBe('10000000');
  });

  it('rejects zero, negatives and non-numbers', () => {
    expect(matchAmount('0')).toBeNull();
    expect(matchAmount('-5')).toBeNull();
    expect(matchAmount('a lot')).toBeNull();
    expect(matchAmount('')).toBeNull();
  });
});

describe('sanitiseParsedFeedback', () => {
  it('keeps the good and drops the bad', () => {
    const result = sanitiseParsedFeedback({
      product_quality_feedback: 5,
      pricing_feedback: 'very competitive',
      placement_feedback: 'somewhere near the back',  // not an option
      order_increase_amount: '1.5 lakh',
      joint_sales_impact: '  Helped close the order  ',
      monthly_potential_6months: 'no idea',
      not_a_field: 'ignored',
    });

    expect(result).toEqual({
      product_quality_feedback: '5',
      pricing_feedback: 'Very competitive',
      order_increase_amount: '150000',
      joint_sales_impact: 'Helped close the order',
    });
  });

  it('omits rather than blanks, so a hand-typed answer survives', () => {
    // The caller merges this over the current form. An empty string here would
    // erase what the rep had already filled in by hand.
    const result = sanitiseParsedFeedback({ pricing_feedback: '', service_feedback: null });
    expect(Object.keys(result)).toHaveLength(0);
    expect('pricing_feedback' in result).toBe(false);
  });

  it('survives junk input', () => {
    expect(sanitiseParsedFeedback(null)).toEqual({});
    expect(sanitiseParsedFeedback('nope')).toEqual({});
    expect(sanitiseParsedFeedback(undefined)).toEqual({});
  });
});
