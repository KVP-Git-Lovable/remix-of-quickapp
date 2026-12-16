import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { AlertTriangle, Loader2, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { durationText, incidentReasons, reasonHelp, reasonLabel, type TallyIncident } from '@/lib/tallyConnection';

const HISTORY_ROWS = 50;

interface Person { id: string; name: string; role: string; active: boolean }

const time = (value: string) => format(new Date(value), 'd MMM yyyy, h:mm a');

/** Interruptions of this company's Tally connection, newest first. Only system administrators get rows (RLS). */
function useIncidents(tenantId: string) {
  return useQuery({
    queryKey: ['tally-connection-incidents', tenantId],
    enabled: !!tenantId,
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('tally_connection_incidents')
        .select('id, agent_name, reason, causes, started_at, ended_at')
        .eq('tenant_id', tenantId)
        .order('started_at', { ascending: false })
        .limit(HISTORY_ROWS);
      if (error) throw error;
      return (data ?? []) as TallyIncident[];
    },
  });
}

/** The current interruption, above the tabs. Nothing while the connection works. */
export function TallyConnectionBanner({ tenantId }: { tenantId: string }) {
  const { data: incidents, dataUpdatedAt } = useIncidents(tenantId);
  const open = incidents?.find((incident) => !incident.ended_at);
  if (!open) return null;
  return (
    <div role="status" className="flex items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-4">
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden />
      <div className="min-w-0 text-sm">
        <p className="font-semibold">{reasonLabel(open.reason)}</p>
        <p className="mt-1 text-muted-foreground">
          Sync has been interrupted since {time(open.started_at)} ({durationText(dataUpdatedAt - new Date(open.started_at).getTime())}). {reasonHelp(open.reason)}
        </p>
      </div>
    </div>
  );
}

export function TallyConnectionMonitor({ tenantId }: { tenantId: string }) {
  const { user } = useAuth();
  const { data: isSystemAdmin, isLoading } = useQuery({
    queryKey: ['is-system-admin', user?.id],
    enabled: !!user?.id,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('is_system_admin', { _user_id: user!.id });
      if (error) throw error;
      return data === true;
    },
  });

  if (isLoading) return <Loading />;
  if (!isSystemAdmin || !tenantId) {
    return (
      <Card className="rounded-2xl"><CardContent className="p-6 text-sm text-muted-foreground">
        Connection alerts can't be shown. Sign in again with a system administrator account.
      </CardContent></Card>
    );
  }
  return (
    <div className="grid items-start gap-4 lg:grid-cols-3">
      <History tenantId={tenantId} />
      <Recipients tenantId={tenantId} />
    </div>
  );
}

function History({ tenantId }: { tenantId: string }) {
  const { data: incidents, dataUpdatedAt, isLoading, isError } = useIncidents(tenantId);
  return (
    <Card className="rounded-2xl lg:col-span-2">
      <CardHeader>
        <CardTitle>Disruption history</CardTitle>
        <CardDescription>Each time the Tally connection was interrupted, why, and for how long.</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? <Loading /> : isError ? <p className="text-sm text-destructive">The history could not be loaded.</p> : !incidents?.length ? (
          <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No disruptions recorded.</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <TableHeader><TableRow><TableHead>Reason</TableHead><TableHead>Interrupted</TableHead><TableHead>Restored</TableHead><TableHead>Lasted</TableHead></TableRow></TableHeader>
              <TableBody>
                {incidents.map((incident) => (
                  <TableRow key={incident.id}>
                    <TableCell className="min-w-[200px]">
                      <div className="text-sm font-medium">{incidentReasons(incident).map(reasonLabel).join(', then: ')}</div>
                      {incident.agent_name && <div className="text-xs text-muted-foreground">{incident.agent_name}</div>}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{time(incident.started_at)}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{incident.ended_at ? time(incident.ended_at) : <Badge variant="destructive">Ongoing</Badge>}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs">
                      {durationText((incident.ended_at ? new Date(incident.ended_at).getTime() : dataUpdatedAt) - new Date(incident.started_at).getTime())}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {incidents?.length === HISTORY_ROWS && <p className="mt-2 text-xs text-muted-foreground">Showing the latest {HISTORY_ROWS}.</p>}
      </CardContent>
    </Card>
  );
}

function Recipients({ tenantId }: { tenantId: string }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const recipientsKey = ['tally-alert-recipients', tenantId];

  const recipients = useQuery({
    queryKey: recipientsKey,
    queryFn: async () => {
      const { data, error } = await supabase.from('tally_alert_recipients').select('user_id').eq('tenant_id', tenantId);
      if (error) throw error;
      return (data ?? []).map((row: { user_id: string }) => row.user_id);
    },
  });
  const people = useQuery({
    queryKey: ['tally-alert-people'],
    queryFn: async () => {
      const { data: assigned, error } = await supabase.from('user_profiles').select('user_id, security_profiles:profile_id (name)');
      if (error) throw error;
      const roles = new Map<string, string>((assigned ?? []).map((row) => [row.user_id, (row.security_profiles as unknown as { name: string } | null)?.name ?? '']));
      const { data: profiles, error: profilesError } = await supabase.from('profiles').select('id, full_name, username, is_active').in('id', [...roles.keys()]);
      if (profilesError) throw profilesError;
      return (profiles ?? [])
        .map((row): Person => ({ id: row.id, name: row.full_name || row.username || 'Unnamed user', role: roles.get(row.id) ?? '', active: row.is_active !== false }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  });

  const change = useMutation({
    mutationFn: async ({ id, on }: { id: string; on: boolean }) => {
      const { error } = on
        ? await supabase.from('tally_alert_recipients').insert({ tenant_id: tenantId, user_id: id })
        : await supabase.from('tally_alert_recipients').delete().eq('tenant_id', tenantId).eq('user_id', id);
      // 23505: somebody else added this person a moment ago.
      if (error && error.code !== '23505') throw error;
    },
    onError: (error: Error) => toast.error(`The change was not saved: ${error.message}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: recipientsKey }),
  });

  const chosen = new Set<string>(recipients.data ?? []);
  const words = search.trim().toLowerCase();
  const listed = (people.data ?? []).filter((person) =>
    (person.active || chosen.has(person.id)) && (!words || `${person.name} ${person.role}`.toLowerCase().includes(words)));

  return (
    <Card className="rounded-2xl">
      <CardHeader>
        <CardTitle className="text-base">Who gets alerts</CardTitle>
        <CardDescription>These people are told when the connection is interrupted and when it is restored.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {recipients.isLoading || people.isLoading ? <Loading /> : recipients.isError || people.isError ? (
          <p className="text-sm text-destructive">The list of people could not be loaded.</p>
        ) : (
          <>
            <p className="text-sm">{chosen.size ? `${chosen.size} ${chosen.size === 1 ? 'person gets' : 'people get'} alerts.` : 'Nobody gets alerts yet. Switch on at least one person.'}</p>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search people" aria-label="Search people" className="pl-9" />
            </div>
            <div className="max-h-80 divide-y overflow-y-auto rounded-xl border">
              {!listed.length && <p className="p-4 text-center text-sm text-muted-foreground">Nobody matches.</p>}
              {listed.map((person) => (
                <label key={person.id} className="flex cursor-pointer items-center justify-between gap-3 p-3">
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{person.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{person.role}{person.active ? '' : ' (inactive)'}</span>
                  </span>
                  <Switch
                    checked={change.isPending && change.variables?.id === person.id ? change.variables.on : chosen.has(person.id)}
                    onCheckedChange={(on) => change.mutate({ id: person.id, on })}
                    disabled={change.isPending || recipients.isFetching}
                    aria-label={`Alerts for ${person.name}`}
                  />
                </label>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

const Loading = () => <div className="flex justify-center p-6"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>;
