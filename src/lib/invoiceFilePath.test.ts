import { afterEach, describe, expect, it, vi } from 'vitest';

const answer = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: () => ({ select: () => ({ limit: () => ({ maybeSingle: answer }) }) }) },
}));
import { invoiceFilePath } from './invoiceFilePath';

afterEach(() => answer.mockReset());

describe('invoiceFilePath', () => {
  it('keeps bills with the same number apart between organizations', async () => {
    answer.mockResolvedValueOnce({ data: { id: 'one' } }).mockResolvedValueOnce({ data: { id: 'two' } });
    expect(await invoiceFilePath('INV2026-001.pdf')).toBe('public/one/INV2026-001.pdf');
    expect(await invoiceFilePath('INV2026-001.pdf')).toBe('public/two/INV2026-001.pdf');
  });

  it('keeps the old place when the organization is not known', async () => {
    answer.mockResolvedValueOnce({ data: null });
    expect(await invoiceFilePath('INV1.pdf')).toBe('public/INV1.pdf');
  });
});
