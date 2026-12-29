import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, from } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc, from } }));

import { fetchUserManagerId, fetchUserManagerIds } from '@/hooks/useResolvedExpenseConfig';

describe('who reports to whom', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rpc.mockResolvedValue({ data: [
      { user_id: 'rep', manager_id: 'manager' },
      { user_id: 'manager', manager_id: null },
      { user_id: 'not-asked', manager_id: 'manager' },
    ] });
  });

  it('comes from the team list, not from the table that holds salaries', async () => {
    const map = await fetchUserManagerIds(['rep', 'manager', 'outside-the-team']);
    expect([...map]).toEqual([['rep', 'manager'], ['manager', null]]);
    expect(rpc).toHaveBeenCalledWith('list_team_members');
    expect(from).not.toHaveBeenCalled();
  });

  it('answers for one person, and null when that person is not in the team', async () => {
    expect(await fetchUserManagerId('rep')).toBe('manager');
    expect(await fetchUserManagerId('outside-the-team')).toBeNull();
  });

  it('asks nothing for an empty list', async () => {
    expect((await fetchUserManagerIds([])).size).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
  });
});
