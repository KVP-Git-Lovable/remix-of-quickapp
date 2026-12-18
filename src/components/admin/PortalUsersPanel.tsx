import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Building2, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from 'sonner';

/**
 * Portal logins — people who sign into a portal rather than the staff app.
 *
 * They hold an auth account, so handle_new_user() gives them a profiles row;
 * profiles.account_type keeps them out of staff User Management, and this is
 * where they are read instead.
 *
 * Only the distributor portal has logins today. The influencer portal is a
 * separate project with its own database, and the customer portal has no user
 * at all (its cart is keyed by retailer), so those sections stay empty until
 * they do — rather than pretending to be populated.
 */

interface PortalUser {
  portal: string;
  distributor_user_id: string;
  auth_user_id: string | null;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  distributor_id: string | null;
  distributor_name: string | null;
  portal_role: string | null;
  user_level: string | null;
  designation: string | null;
  portal_status: string | null;
  is_active: boolean | null;
  login_state: string;
  invited_at: string | null;
  password_set_at: string | null;
  last_login_at: string | null;
  created_at: string | null;
  has_staff_profile: boolean;
  staff_profile_name: string | null;
}

const PORTAL_LABELS: Record<string, string> = {
  distributor: 'Distributor Portal',
  influencer: 'Influencer Portal',
  customer: 'Customer Portal',
};

const LOGIN_STATE: Record<string, { label: string; className: string }> = {
  active: { label: 'Active', className: 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20' },
  password_set: { label: 'Password set', className: 'bg-sky-500/10 text-sky-700 border-sky-500/20' },
  invited: { label: 'Invited', className: 'bg-amber-500/10 text-amber-700 border-amber-500/20' },
  login_created: { label: 'Not signed in yet', className: 'bg-muted text-muted-foreground border-border' },
  no_login: { label: 'No login created', className: 'bg-destructive/10 text-destructive border-destructive/20' },
};

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export const PortalUsersPanel: React.FC = () => {
  const [rows, setRows] = useState<PortalUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [portalFilter, setPortalFilter] = useState<string>('all');
  const [distributorFilter, setDistributorFilter] = useState<string>('all');

  const load = async () => {
    setLoading(true);
    try {
      const { data, error } = await (supabase as any).rpc('admin_list_portal_users');
      if (error) throw error;
      setRows((data || []) as PortalUser[]);
    } catch (e: any) {
      console.error('Failed to load portal users', e);
      toast.error(e?.message || 'Could not load portal users');
      setRows([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const distributors = useMemo(
    () =>
      Array.from(new Set(rows.map((r) => r.distributor_name).filter(Boolean) as string[])).sort((a, b) =>
        a.localeCompare(b)
      ),
    [rows]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (portalFilter !== 'all' && r.portal !== portalFilter) return false;
      if (distributorFilter !== 'all' && r.distributor_name !== distributorFilter) return false;
      if (!q) return true;
      return [r.full_name, r.email, r.distributor_name, r.portal_role, r.user_level]
        .filter(Boolean)
        .some((v) => (v as string).toLowerCase().includes(q));
    });
  }, [rows, search, portalFilter, distributorFilter]);

  const withStaffAccess = rows.filter((r) => r.has_staff_profile);
  const noLogin = rows.filter((r) => r.login_state === 'no_login');

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Building2 className="h-5 w-5" />
          Portal Users
        </CardTitle>
        <CardDescription>
          People who sign into a portal rather than the staff app. They are deliberately kept out of
          Users &amp; Roles, which lists staff only.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {withStaffAccess.length > 0 && (
          <div className="flex items-start gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-3">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <div className="min-w-0 text-sm">
              <p className="font-medium text-destructive">
                {withStaffAccess.length} portal {withStaffAccess.length === 1 ? 'login holds' : 'logins hold'} a
                staff security profile
              </p>
              <p className="text-muted-foreground">
                Those accounts can sign into the main app with those rights, not just the portal:{' '}
                {withStaffAccess
                  .map((r) => `${r.full_name || r.email} (${r.staff_profile_name})`)
                  .join(', ')}
                .
              </p>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search name, email, distributor or role..."
              className="pl-8"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <Select value={portalFilter} onValueChange={setPortalFilter}>
            <SelectTrigger className="w-[180px]">
              <SelectValue placeholder="All portals" />
            </SelectTrigger>
            <SelectContent className="bg-background z-50">
              <SelectItem value="all">All portals</SelectItem>
              <SelectItem value="distributor">Distributor Portal</SelectItem>
              <SelectItem value="influencer">Influencer Portal</SelectItem>
              <SelectItem value="customer">Customer Portal</SelectItem>
            </SelectContent>
          </Select>

          <Select value={distributorFilter} onValueChange={setDistributorFilter}>
            <SelectTrigger className="w-[220px]">
              <SelectValue placeholder="All distributors" />
            </SelectTrigger>
            <SelectContent className="bg-background z-50 max-h-[300px]">
              <SelectItem value="all">All distributors</SelectItem>
              {distributors.map((d) => (
                <SelectItem key={d} value={d}>
                  {d}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>

        <div className="flex flex-wrap gap-4 text-sm text-muted-foreground">
          <span>
            <span className="font-semibold text-foreground">{rows.length}</span> portal{' '}
            {rows.length === 1 ? 'user' : 'users'}
          </span>
          <span>
            <span className="font-semibold text-foreground">{distributors.length}</span> distributors
          </span>
          {noLogin.length > 0 && (
            <span className="flex items-center gap-1">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
              {noLogin.length} invited but never activated
            </span>
          )}
        </div>

        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Portal</TableHead>
                <TableHead>Linked to</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Level</TableHead>
                <TableHead>Login</TableHead>
                <TableHead>Last login</TableHead>
                <TableHead>Staff access</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={8}>
                      <Skeleton className="h-5 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="py-10 text-center text-muted-foreground">
                    {rows.length === 0
                      ? 'No portal users yet. They appear here once a distributor portal user is invited.'
                      : 'No portal users match these filters.'}
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((r) => {
                  const state = LOGIN_STATE[r.login_state] ?? LOGIN_STATE.login_created;
                  return (
                    <TableRow key={r.distributor_user_id}>
                      <TableCell className="min-w-0">
                        <div className="font-medium">{r.full_name || '—'}</div>
                        <div className="text-xs text-muted-foreground">{r.email || '—'}</div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{PORTAL_LABELS[r.portal] ?? r.portal}</Badge>
                      </TableCell>
                      <TableCell className="min-w-0">{r.distributor_name || '—'}</TableCell>
                      <TableCell className="capitalize">{r.portal_role || '—'}</TableCell>
                      <TableCell className="capitalize">{r.user_level || '—'}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className={state.className}>
                          {state.label}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{fmtDate(r.last_login_at)}</TableCell>
                      <TableCell>
                        {r.has_staff_profile ? (
                          <Badge
                            variant="outline"
                            className="border-destructive/20 bg-destructive/10 text-destructive"
                          >
                            {r.staff_profile_name || 'Staff profile'}
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>

        <p className="text-xs text-muted-foreground">
          Influencer and customer portal users do not appear yet: the influencer portal is a separate
          project with its own database, and the customer portal has no per-person login.
        </p>
      </CardContent>
    </Card>
  );
};
