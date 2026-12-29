import { expect, it } from 'vitest';
import { loginProblem, mobileDigits } from './portalLogin';

it('takes a mobile number however it is typed, and nothing else', () => {
  for (const typed of ['9876543210', '+91 98765 43210', '919876543210', '098765-43210']) expect(mobileDigits(typed)).toBe('9876543210');
  for (const typed of ['', '1234567890', '98765', '98765432101', '040 2345 6789']) expect(mobileDigits(typed)).toBeNull();
});

it('says what to do for every answer that is not a login', () => {
  expect(loginProblem({ status: 'ok' })).toBeNull();
  expect(loginProblem({ status: 'wrong', tries_left: 1 })).toContain('1 more time.');
  expect(loginProblem({ status: 'something new' } as never)).toContain('try again');
});
