import { test, expect } from '@playwright/test';
import { qaBaseUrl, qaEmail, qaPassword } from './env';

test('test', async ({ page }) => {
  await page.goto(qaBaseUrl());
  await page.getByRole('button', { name: 'Login' }).click();
  await page.getByRole('textbox', { name: 'Email Address' }).click();
  await page.getByRole('textbox', { name: 'Email Address' }).fill(qaEmail());
  await page.getByRole('textbox', { name: 'Email Address' }).press('Tab');
  await page.getByRole('textbox', { name: 'Enter your password' }).fill(qaPassword());
  await page.locator('form').getByRole('button').filter({ hasText: /^$/ }).click();
  await page.locator('form').getByRole('button').filter({ hasText: /^$/ }).click();
  await page.getByRole('button', { name: 'Sign In as User' }).click();
  await page.getByRole('button').filter({ hasText: /^$/ }).nth(4).click();
  await page.getByRole('link', { name: 'All Retailers' }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
});