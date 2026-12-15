import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { format, formatDistanceToNow } from 'date-fns';
import {
  ArrowDownUp, Building2, CheckCircle2, Copy, Database, Eye, Info, KeyRound,
  Loader2, Play, PlugZap, RefreshCw, RotateCcw, Settings2, Wifi, WifiOff,
} from 'lucide-react';
import { toast } from 'sonner';
import { Layout } from '@/components/Layout';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { supabase } from '@/integrations/supabase/client';
import { useAdminAccess } from '@/hooks/useAdminAccess';

interface Tenant { id: string; name: string }
interface SyncConfig {
  sync_interval_seconds: number;
  conflict_resolution: 'APP_WINS' | 'TALLY_WINS' | 'LATEST_TIMESTAMP';
  rules: Record<string, boolean>;
}
interface TallyAgent {
  id: string;
  tenant_id: string;
  agent_name: string;
  company_name: string | null;
  tally_port: number;
  status: 'pending_pair' | 'online' | 'offline';
  last_heartbeat_at: string | null;
  pairing_expires_at: string | null;
  revoked_at: string | null;
  paired_at: string | null;
  tally_company_guid: string | null;
  tally_status: 'unknown' | 'connected' | 'disconnected' | 'no_company' | 'company_mismatch' | 'error';
  tally_version: string | null;
  agent_version: string | null;
  last_error: string | null;
  sync_config: SyncConfig;
}
interface MasterRow {
  id: string;
  master_type: 'LEDGER' | 'STOCK_ITEM' | 'TAX_LEDGER' | 'UNIT' | 'GODOWN';
  name: string;
  parent_group: string | null;
}
interface MappingRow {
  id: string;
  source_product: string;
  mapping_type: string;
  app_key: string;
  tally_ledger_name: string;
}
interface QueueRow {
  id: string;
  source_product: string;
  direction: 'APP_TO_TALLY' | 'TALLY_TO_APP';
  record_type: string;
  external_id: string | null;
  idempotency_key: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'processing' | 'synced' | 'failed';
  retry_count: number;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string | null;
  records_received: number;
  tally_guid: string | null;
  tally_alter_id: string | null;
  tally_response: Record<string, unknown> | null;
  error_message: string | null;
  created_at: string;
  synced_at: string | null;
}
interface PairingCredentials { agent_id: string; pairing_code: string; pairing_expires_at?: string | null; replaces_connected_agent?: boolean }

const DEFAULT_CONFIG: SyncConfig = {
  sync_interval_seconds: 30,
  conflict_resolution: 'LATEST_TIMESTAMP',
  rules: {
    invoices_app_to_tally: true,
    retailers_app_to_tally: true,
    receipts_app_to_tally: true,
    ledgers_tally_to_app: true,
    stock_tally_to_app: true,
    outstandings_tally_to_app: true,
    receipts_tally_to_app: true,
  },
};

const RULE_ROWS = [
  { key: 'invoices_app_to_tally', label: 'Sales invoices / orders', direction: 'App → Tally' },
  { key: 'retailers_app_to_tally', label: 'Retailer / customer ledgers', direction: 'App → Tally' },
  { key: 'receipts_app_to_tally', label: 'Payment receipts / collections', direction: 'App → Tally' },
  { key: 'ledgers_tally_to_app', label: 'Party ledgers', direction: 'Tally → App' },
  { key: 'stock_tally_to_app', label: 'Stock items & closing quantities', direction: 'Tally → App' },
  { key: 'outstandings_tally_to_app', label: 'Customer outstandings', direction: 'Tally → App' },
  { key: 'receipts_tally_to_app', label: 'Tally-entered receipts', direction: 'Tally → App' },
];
const LEDGER_ROWS = [
  { type: 'SALES_LEDGER', key: 'default', label: 'QuickApp sales ledger' },
  { type: 'DISCOUNT_LEDGER', key: 'default', label: 'Discount ledger' },
  { type: 'ROUND_OFF_LEDGER', key: 'default', label: 'Round-off ledger' },
  { type: 'CASH_BANK_LEDGER', key: 'default', label: 'Cash / bank ledger' },
];
const TAX_RATES = [0, 5, 12, 18, 28];

function normalizedConfig(value: unknown): SyncConfig {
  const input = (value ?? {}) as Partial<SyncConfig>;
  return {
    sync_interval_seconds: Number(input.sync_interval_seconds ?? 30),
    conflict_resolution: input.conflict_resolution ?? 'LATEST_TIMESTAMP',
    rules: { ...DEFAULT_CONFIG.rules, ...(input.rules ?? {}) },
  };
}

const TALLY_STATUS_LABELS: Record<TallyAgent['tally_status'], string> = {
  unknown: 'Not reported yet',
  connected: 'Connected',
  disconnected: 'TallyPrime not reachable',
  no_company: 'No company open in TallyPrime',
  company_mismatch: 'A different company is open in TallyPrime',
  error: 'TallyPrime error',
};

/** supabase.functions.invoke hides the response body behind a generic message; surface the server's own text. */
async function functionErrorMessage(error: any, fallback: string): Promise<string> {
  try {
    const body = await error?.context?.json?.();
    if (body && typeof body.error === 'string') return body.error;
  } catch { /* fall through */ }
  return error?.message ?? fallback;
}

function safeDate(value: string | null, dateFormat = 'MMM d, HH:mm') {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : format(date, dateFormat);
}

const TallyConnector = () => {
  const { hasAdminAccess, loading: adminLoading, user } = useAdminAccess();
  // The backend (RLS + RPCs + Edge Functions) only serves system administrators.
  // null = still checking. This mirrors the server rule; it does not replace it.
  const [isSystemAdmin, setIsSystemAdmin] = useState<boolean | null>(null);
  const [adminCheckError, setAdminCheckError] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [tenantId, setTenantId] = useState('');
  const [agent, setAgent] = useState<TallyAgent | null>(null);
  const [masters, setMasters] = useState<MasterRow[]>([]);
  const [mappings, setMappings] = useState<MappingRow[]>([]);
  const [queue, setQueue] = useState<QueueRow[]>([]);
  const [config, setConfig] = useState<SyncConfig>(DEFAULT_CONFIG);
  const [agentName, setAgentName] = useState('TallyPrime Windows Agent');
  const [tallyPort, setTallyPort] = useState(9000);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [savingRules, setSavingRules] = useState(false);
  const [runningAction, setRunningAction] = useState('');
  const [credentials, setCredentials] = useState<PairingCredentials | null>(null);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [viewRow, setViewRow] = useState<QueueRow | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [filterProduct, setFilterProduct] = useState('');
  const [filterDirection, setFilterDirection] = useState('all');
  const [filterType, setFilterType] = useState('');
  const [filterStatus, setFilterStatus] = useState('all');

  const loadTenants = useCallback(async () => {
    const { data, error } = await supabase.from('companies').select('id, name').order('name');
    if (error) {
      toast.error(`Unable to load companies: ${error.message}`);
      setLoading(false);
      return;
    }
    const rows = (data ?? []) as Tenant[];
    setTenants(rows);
    if (rows.length && !tenantId) setTenantId(rows[0].id);
    if (!rows.length) setLoading(false);
  }, [tenantId]);

  const loadQueue = useCallback(async () => {
    if (!tenantId) return;
    let query = supabase.from('tally_sync_queue').select('*').eq('tenant_id', tenantId);
    if (filterProduct.trim()) query = query.eq('source_product', filterProduct.trim());
    if (filterDirection !== 'all') query = query.eq('direction', filterDirection);
    if (filterType.trim()) query = query.eq('record_type', filterType.trim().toUpperCase());
    if (filterStatus !== 'all') query = query.eq('status', filterStatus);
    const { data, error } = await query.order('created_at', { ascending: false }).limit(200);
    if (error) toast.error(`Unable to load sync queue: ${error.message}`);
    else setQueue((data ?? []) as QueueRow[]);
  }, [tenantId, filterProduct, filterDirection, filterType, filterStatus]);

  const loadConnector = useCallback(async () => {
    if (!tenantId) return;
    const [agentResult, mastersResult, mappingsResult] = await Promise.all([
      supabase.from('tally_agents')
        .select('id, tenant_id, agent_name, company_name, tally_port, status, last_heartbeat_at, pairing_expires_at, revoked_at, paired_at, tally_company_guid, tally_status, tally_version, agent_version, last_error, sync_config')
        // One active agent per tenant: show it, else the most recently revoked one.
        .eq('tenant_id', tenantId).order('revoked_at', { ascending: true, nullsFirst: true })
        .order('created_at', { ascending: false }).limit(1).maybeSingle(),
      supabase.from('tally_masters_cache').select('id, master_type, name, parent_group')
        .eq('tenant_id', tenantId).order('name').limit(1000),
      supabase.from('tally_entity_mappings').select('id, source_product, mapping_type, app_key, tally_ledger_name')
        .eq('tenant_id', tenantId).order('mapping_type').limit(1000),
    ]);
    const firstError = agentResult.error ?? mastersResult.error ?? mappingsResult.error;
    if (firstError) {
      toast.error(`Unable to load Tally connector: ${firstError.message}`);
      return;
    }
    const nextAgent = agentResult.data as TallyAgent | null;
    setAgent(nextAgent);
    setConfig(normalizedConfig(nextAgent?.sync_config));
    setAgentName(nextAgent?.agent_name ?? 'TallyPrime Windows Agent');
    setTallyPort(nextAgent?.tally_port ?? 9000);
    setMasters((mastersResult.data ?? []) as MasterRow[]);
    setMappings((mappingsResult.data ?? []) as MappingRow[]);
  }, [tenantId]);

  const refreshAll = useCallback(async () => {
    if (!tenantId) return;
    setRefreshing(true);
    await Promise.all([loadConnector(), loadQueue()]);
    setRefreshing(false);
    setLoading(false);
  }, [tenantId, loadConnector, loadQueue]);

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    supabase.rpc('is_system_admin', { _user_id: user.id }).then(({ data, error }) => {
      if (cancelled) return;
      if (error) { setAdminCheckError(error.message); return; }
      setIsSystemAdmin(data === true);
    });
    return () => { cancelled = true; };
  }, [user?.id]);
  useEffect(() => { if (hasAdminAccess && isSystemAdmin) loadTenants(); }, [hasAdminAccess, isSystemAdmin, loadTenants]);
  useEffect(() => {
    if (!tenantId) return;
    setLoading(true);
    refreshAll();
  }, [tenantId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadQueue(); }, [loadQueue]);

  const mappingMap = useMemo(
    () => new Map(mappings.map((row) => [`${row.mapping_type}:${row.app_key}`, row.tally_ledger_name])),
    [mappings],
  );
  const queueSummary = useMemo(() => ({
    pending: queue.filter((row) => row.status === 'pending' || row.status === 'processing').length,
    synced: queue.filter((row) => row.status === 'synced').length,
    failed: queue.filter((row) => row.status === 'failed').length,
  }), [queue]);
  const isRevoked = !!agent?.revoked_at;
  const isPaired = !!agent && !isRevoked && !!agent.paired_at;
  const isOnline = isPaired && agent!.status === 'online' && !!agent!.last_heartbeat_at &&
    Date.now() - new Date(agent!.last_heartbeat_at).getTime() < 90_000;
  const pairingPending = !!agent?.pairing_expires_at && new Date(agent.pairing_expires_at).getTime() > Date.now();
  const pairingExpired = !!agent?.pairing_expires_at && !pairingPending;
  const connectionLabel = isOnline ? 'Online' : isPaired ? 'Offline' : isRevoked ? 'Revoked' : agent ? 'Waiting for pairing' : 'Not paired';

  const revokeAgent = async () => {
    if (!agent) return;
    setConfirmRevoke(false);
    setRevoking(true);
    const { error } = await supabase.rpc('tally_revoke_agent_credentials', {
      p_agent_id: agent.id, p_revoke_device_token: true, p_revoke_pairing_code: true,
    });
    if (error) toast.error(error.message);
    else { toast.success('Agent credentials revoked'); await Promise.all([loadConnector(), loadQueue()]); }
    setRevoking(false);
  };

  const generatePairing = async () => {
    if (!tenantId) return;
    setPairingBusy(true);
    setConfirmRegenerate(false);
    try {
      const { data, error } = await supabase.rpc('tally_generate_agent_pairing', {
        p_tenant_id: tenantId,
        p_agent_name: agentName.trim() || 'TallyPrime Windows Agent',
        p_tally_port: tallyPort,
        p_agent_id: agent?.id ?? null,
      });
      if (error) throw error;
      const result = (Array.isArray(data) ? data[0] : data) as PairingCredentials | undefined;
      if (!result?.pairing_code) throw new Error('A pairing code was not returned');
      setCredentials(result);
      toast.success('Pairing code generated');
      await loadConnector();
    } catch (error: any) {
      toast.error(error.message ?? 'Unable to generate pairing credentials');
    } finally {
      setPairingBusy(false);
    }
  };

  const saveConnection = async () => {
    if (!agent) return;
    const { error } = await supabase.from('tally_agents').update({
      agent_name: agentName.trim() || 'TallyPrime Windows Agent', tally_port: tallyPort,
    }).eq('id', agent.id);
    if (error) toast.error(error.message);
    else { toast.success('Connection details saved'); await loadConnector(); }
  };

  const copyValue = async (value: string, label: string) => {
    await navigator.clipboard.writeText(value);
    toast.success(`${label} copied`);
  };

  const enqueueManual = async (recordType: 'PULL_MASTERS') => {
    if (!tenantId || !agent) return;
    setRunningAction(recordType);
    try {
      const { data, error } = await supabase.functions.invoke('tally-enqueue', {
        body: {
          tenant_id: tenantId,
          jobs: [{
            source_product: 'quickapp', direction: 'TALLY_TO_APP', record_type: recordType,
            external_id: agent.id,
            idempotency_key: `quickapp:${recordType.toLowerCase()}:${crypto.randomUUID()}`,
            payload: { requested_at: new Date().toISOString() },
          }],
        },
      });
      if (error) throw new Error(await functionErrorMessage(error, 'Unable to queue sync command'));
      toast.success(data?.jobs?.[0]?.duplicate ? 'A master pull is already queued' : 'Master pull queued');
      await loadQueue();
    } catch (error: any) {
      toast.error(error.message ?? 'Unable to queue sync command');
    } finally {
      setRunningAction('');
    }
  };

  const saveRules = async () => {
    if (!agent) return;
    setSavingRules(true);
    const { error } = await supabase.from('tally_agents').update({ sync_config: config }).eq('id', agent.id);
    if (error) toast.error(error.message);
    else { toast.success('Bidirectional sync rules saved'); await loadConnector(); }
    setSavingRules(false);
  };

  const saveMapping = async (mappingType: string, appKey: string, tallyName: string) => {
    if (!tenantId) return;
    const existing = mappingMap.get(`${mappingType}:${appKey}`);
    if (tallyName === '__none') {
      const { error } = await supabase.from('tally_entity_mappings').delete()
        .eq('tenant_id', tenantId).eq('source_product', 'quickapp')
        .eq('mapping_type', mappingType).eq('app_key', appKey);
      if (error) { toast.error(error.message); return; }
      setMappings((rows) => rows.filter((row) => !(row.mapping_type === mappingType && row.app_key === appKey)));
      return;
    }
    const { data, error } = await supabase.from('tally_entity_mappings').upsert({
      tenant_id: tenantId, source_product: 'quickapp', mapping_type: mappingType,
      app_key: appKey, tally_ledger_name: tallyName,
    }, { onConflict: 'tenant_id,source_product,mapping_type,app_key' })
      .select('id, source_product, mapping_type, app_key, tally_ledger_name').single();
    if (error) { toast.error(error.message); return; }
    if (!existing) toast.success('Mapping saved');
    setMappings((rows) => [
      ...rows.filter((row) => !(row.mapping_type === mappingType && row.app_key === appKey)),
      data as MappingRow,
    ]);
  };

  const retryFailed = async (id?: string) => {
    if (!tenantId) return;
    setRetrying(true);
    // The queue is read-only from the browser; retries go through an admin-checked RPC.
    const { error } = await supabase.rpc('tally_retry_failed_jobs', {
      p_tenant_id: tenantId, ...(id ? { p_job_id: id } : {}),
    });
    if (error) toast.error(error.message);
    else { toast.success(id ? 'Job queued for retry' : 'Failed jobs queued for retry'); await loadQueue(); }
    setRetrying(false);
  };

  const renderMappingSelect = (mappingType: string, appKey: string, taxOnly = false) => {
    const value = mappingMap.get(`${mappingType}:${appKey}`) ?? '__none';
    const options = masters.filter((master) => taxOnly ? master.master_type === 'TAX_LEDGER' : master.master_type !== 'STOCK_ITEM');
    return (
      <Select value={options.some((option) => option.name === value) || value === '__none' ? value : '__none'}
        onValueChange={(next) => saveMapping(mappingType, appKey, next)}>
        <SelectTrigger className="w-full md:w-[280px]"><SelectValue placeholder="Choose Tally ledger" /></SelectTrigger>
        <SelectContent>
          <SelectItem value="__none">Not mapped</SelectItem>
          {options.map((master) => (
            <SelectItem key={master.id} value={master.name}>
              {master.name}{master.parent_group ? ` · ${master.parent_group}` : ''}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  };

  if (adminLoading) {
    return <Layout><div className="min-h-screen flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div></Layout>;
  }
  if (!hasAdminAccess) return <Navigate to="/dashboard" replace />;
  if (adminCheckError && isSystemAdmin === null) {
    return (
      <Layout>
        <div className="min-h-screen bg-gradient-subtle p-4">
          <AdminPageHeader title="Tally Connector" subtitle="Pair TallyPrime, control two-way sync rules, and audit every queued change" />
          <Card className="rounded-2xl mt-6 max-w-2xl">
            <CardHeader>
              <CardTitle className="text-base">Unable to check your permissions</CardTitle>
              <CardDescription>{adminCheckError}. Reload the page to try again.</CardDescription>
            </CardHeader>
          </Card>
        </div>
      </Layout>
    );
  }
  if (isSystemAdmin === false) {
    return (
      <Layout>
        <div className="min-h-screen bg-gradient-subtle p-4">
          <AdminPageHeader title="Tally Connector" subtitle="Pair TallyPrime, control two-way sync rules, and audit every queued change" />
          <Card className="rounded-2xl mt-6 max-w-2xl">
            <CardHeader>
              <CardTitle className="text-base">System administrator access required</CardTitle>
              <CardDescription>
                The Tally Connector manages accounting credentials and sync jobs, so it is available only to users with a System Administrator profile. Ask a system administrator if you need access.
              </CardDescription>
            </CardHeader>
          </Card>
        </div>
      </Layout>
    );
  }
  if (loading || isSystemAdmin === null) {
    return <Layout><div className="min-h-screen flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div></Layout>;
  }

  return (
    <Layout>
      <div className="min-h-screen bg-gradient-subtle p-4">
        <div className="w-full space-y-6">
          <div className="flex items-start justify-between flex-wrap gap-4">
            <AdminPageHeader title="Tally Connector" subtitle="Pair TallyPrime, control two-way sync rules, and audit every queued change" />
            <Button variant="outline" onClick={refreshAll} disabled={refreshing || !tenantId}>
              <RefreshCw className={`h-4 w-4 mr-2 ${refreshing ? 'animate-spin' : ''}`} />Refresh
            </Button>
          </div>

          <Tabs defaultValue="connection" className="space-y-4">
            <TabsList className="h-auto flex-wrap justify-start">
              <TabsTrigger value="connection"><PlugZap className="h-4 w-4 mr-2" />Connection & Pairing</TabsTrigger>
              <TabsTrigger value="rules"><ArrowDownUp className="h-4 w-4 mr-2" />Bidirectional Sync Rules</TabsTrigger>
              <TabsTrigger value="mapping"><Settings2 className="h-4 w-4 mr-2" />Ledger & Tax Mapping</TabsTrigger>
              <TabsTrigger value="queue"><Database className="h-4 w-4 mr-2" />Sync Queue & Logs</TabsTrigger>
            </TabsList>

            <TabsContent value="connection" className="space-y-4">
              <div className="grid gap-4 lg:grid-cols-3">
                <Card className="rounded-2xl lg:col-span-2">
                  <CardHeader>
                    <div className="flex items-start justify-between gap-4">
                      <div><CardTitle>Local TallyPrime connection</CardTitle><CardDescription>One Windows agent per company. The agent receives its own credential when it pairs; only hashes are stored.</CardDescription></div>
                      <Badge variant={isOnline ? 'default' : 'secondary'} className="gap-1">
                        {isOnline ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
                        {connectionLabel}
                      </Badge>
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-5">
                    {tenants.length > 1 && (
                      <div className="space-y-2 max-w-sm"><Label>Company / tenant</Label>
                        <Select value={tenantId} onValueChange={setTenantId}><SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>{tenants.map((tenant) => <SelectItem key={tenant.id} value={tenant.id}>{tenant.name}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                    )}
                    <div className="grid gap-4 md:grid-cols-2">
                      <div className="space-y-2"><Label htmlFor="agent-name">Agent name</Label><Input id="agent-name" value={agentName} onChange={(event) => setAgentName(event.target.value)} /></div>
                      <div className="space-y-2"><Label htmlFor="tally-port">Tally HTTP port</Label><Input id="tally-port" type="number" min={1} max={65535} value={tallyPort} onChange={(event) => setTallyPort(Number(event.target.value))} /></div>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="rounded-xl border bg-muted/30 p-4"><div className="text-xs text-muted-foreground">Connected Tally company</div><div className="mt-1 font-medium flex items-center gap-2"><Building2 className="h-4 w-4 text-muted-foreground" />{agent?.company_name ?? 'Waiting for agent heartbeat'}</div>{agent?.tally_company_guid && <div className="mt-1 font-mono text-[11px] text-muted-foreground break-all">{agent.tally_company_guid}</div>}</div>
                      <div className="rounded-xl border bg-muted/30 p-4"><div className="text-xs text-muted-foreground">Last heartbeat</div><div className="mt-1 font-medium">{agent?.last_heartbeat_at ? `${formatDistanceToNow(new Date(agent.last_heartbeat_at), { addSuffix: true })}` : 'Never'}</div></div>
                      <div className="rounded-xl border bg-muted/30 p-4"><div className="text-xs text-muted-foreground">TallyPrime status</div><div className="mt-1 font-medium">{isPaired ? TALLY_STATUS_LABELS[agent!.tally_status] ?? agent!.tally_status : '—'}</div>{isPaired && agent!.last_error && <div className="mt-1 text-xs text-destructive break-words">{agent!.last_error}</div>}</div>
                      <div className="rounded-xl border bg-muted/30 p-4"><div className="text-xs text-muted-foreground">Versions</div><div className="mt-1 text-sm">{isPaired ? `Agent ${agent!.agent_version ?? '—'} · Tally ${agent!.tally_version ?? '—'}` : '—'}</div></div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {agent && <Button variant="outline" onClick={saveConnection}>Save details</Button>}
                      <Button onClick={() => isPaired ? setConfirmRegenerate(true) : generatePairing()} disabled={pairingBusy || !tenantId}>
                        {pairingBusy ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <KeyRound className="h-4 w-4 mr-2" />}
                        {isPaired ? 'Pair a replacement agent' : 'Generate pairing code'}
                      </Button>
                      {agent && !isRevoked && (
                        <Button variant="outline" className="text-destructive" onClick={() => setConfirmRevoke(true)} disabled={revoking}>
                          {revoking ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <WifiOff className="h-4 w-4 mr-2" />}Revoke credentials
                        </Button>
                      )}
                    </div>
                    {pairingPending && (
                      <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-xs text-muted-foreground">
                        A pairing code is waiting to be used. It expires {safeDate(agent?.pairing_expires_at ?? null, 'PPp')}.{isPaired ? ' The connected agent keeps working until the new one pairs.' : ''}
                      </div>
                    )}
                    {pairingExpired && !isPaired && (
                      <div className="rounded-xl border p-3 text-xs text-muted-foreground">The last pairing code expired unused. Generate a new one to pair the agent.</div>
                    )}
                    {isRevoked && (
                      <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                        This agent's credentials were revoked {safeDate(agent?.revoked_at ?? null, 'PPp')}. It cannot poll or acknowledge jobs until an agent is paired again.
                      </div>
                    )}
                  </CardContent>
                </Card>

                <Card className="rounded-2xl">
                  <CardHeader><CardTitle className="text-base">TallyPrime setup</CardTitle><CardDescription>Prepare the Windows machine before pairing.</CardDescription></CardHeader>
                  <CardContent className="space-y-3 text-sm">
                    {['Open the required company in TallyPrime.', 'Enable the HTTP/ODBC interface in TallyPrime connectivity settings.', `Keep the local Tally server listening on port ${tallyPort}.`, 'Generate a pairing code here and enter it in the Windows agent before it expires.'].map((line, index) => (
                      <div key={line} className="flex gap-3"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">{index + 1}</span><span>{line}</span></div>
                    ))}
                    <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-xs text-muted-foreground flex gap-2"><Info className="h-4 w-4 shrink-0 text-primary" />The Windows agent is a separate installation step; this screen manages its queue and credentials.</div>
                  </CardContent>
                </Card>
              </div>

              <Card className="rounded-2xl">
                <CardHeader><CardTitle className="text-base">Manual sync commands</CardTitle><CardDescription>Commands enter the same audited, idempotent queue as automatic jobs.</CardDescription></CardHeader>
                <CardContent className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => enqueueManual('PULL_MASTERS')} disabled={!isPaired || !!runningAction}>
                    {runningAction === 'PULL_MASTERS' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Play className="h-4 w-4 mr-2" />}Pull Masters Now
                  </Button>
                  {/* Not implemented yet: the server refuses these commands, so they are not offered. */}
                  <Button variant="outline" disabled title="Available in a later release">Pull Outstanding Now</Button>
                  <Button variant="outline" disabled title="Available in a later release">Run Sync Now</Button>
                  {!isPaired && <div className="w-full text-xs text-muted-foreground">Pair an agent to run commands.</div>}
                  {isPaired && <div className="w-full text-xs text-muted-foreground">{masters.length} Tally master{masters.length === 1 ? '' : 's'} cached for this company.</div>}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="rules">
              <Card className="rounded-2xl">
                <CardHeader><CardTitle>Bidirectional sync rules</CardTitle><CardDescription>Choose which records move in each direction and how conflicting edits resolve.</CardDescription></CardHeader>
                <CardContent className="space-y-6">
                  <div className="grid gap-3 md:grid-cols-2">
                    {RULE_ROWS.map((rule) => (
                      <div key={rule.key} className="flex items-center justify-between gap-4 rounded-xl border p-4">
                        <div><div className="font-medium text-sm">{rule.label}</div><div className="text-xs text-muted-foreground mt-1">{rule.direction}</div></div>
                        <Switch checked={config.rules[rule.key] ?? true} onCheckedChange={(checked) => setConfig((current) => ({ ...current, rules: { ...current.rules, [rule.key]: checked } }))} disabled={!agent} />
                      </div>
                    ))}
                  </div>
                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="space-y-2"><Label>Sync interval</Label>
                      <Select value={String(config.sync_interval_seconds)} onValueChange={(value) => setConfig((current) => ({ ...current, sync_interval_seconds: Number(value) }))} disabled={!agent}>
                        <SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="5">Every 5 seconds</SelectItem><SelectItem value="30">Every 30 seconds</SelectItem><SelectItem value="300">Every 5 minutes</SelectItem></SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2"><Label>Conflict resolution</Label>
                      <Select value={config.conflict_resolution} onValueChange={(value: SyncConfig['conflict_resolution']) => setConfig((current) => ({ ...current, conflict_resolution: value }))} disabled={!agent}>
                        <SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="APP_WINS">App wins</SelectItem><SelectItem value="TALLY_WINS">Tally wins</SelectItem><SelectItem value="LATEST_TIMESTAMP">Latest timestamp</SelectItem></SelectContent>
                      </Select>
                    </div>
                  </div>
                  <Button onClick={saveRules} disabled={!agent || savingRules}>{savingRules ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <CheckCircle2 className="h-4 w-4 mr-2" />}Save sync rules</Button>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="mapping" className="space-y-4">
              <Card className="rounded-2xl">
                <CardHeader><CardTitle>Ledger mapping</CardTitle><CardDescription>Map QuickApp posting roles to ledger names pulled from the connected Tally company.</CardDescription></CardHeader>
                <CardContent className="space-y-3">
                  {!masters.length && <div className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">No Tally masters cached yet. Pair an agent and run “Pull Masters Now” to populate these choices.</div>}
                  {LEDGER_ROWS.map((row) => (
                    <div key={row.type} className="flex flex-col md:flex-row md:items-center justify-between gap-3 rounded-xl border p-4">
                      <div><div className="font-medium text-sm">{row.label}</div><div className="text-xs text-muted-foreground mt-1">Mapping key: {row.type}</div></div>
                      {renderMappingSelect(row.type, row.key)}
                    </div>
                  ))}
                </CardContent>
              </Card>
              <Card className="rounded-2xl">
                <CardHeader><CardTitle>GST / IGST tax mapping</CardTitle><CardDescription>Map each standard rate to its corresponding Tally tax ledger.</CardDescription></CardHeader>
                <CardContent className="grid gap-3 lg:grid-cols-2">
                  {TAX_RATES.flatMap((rate) => (['GST', 'IGST'] as const).map((tax) => (
                    <div key={`${tax}-${rate}`} className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 rounded-xl border p-4">
                      <div className="font-medium text-sm whitespace-nowrap">{tax} {rate}%</div>
                      {renderMappingSelect('TAX_RATE', `${tax}:${rate}`, true)}
                    </div>
                  )))}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="queue" className="space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <Card className="rounded-2xl"><CardContent className="p-4"><div className="text-xs text-muted-foreground">Pending / processing</div><div className="text-2xl font-bold mt-1">{queueSummary.pending}</div></CardContent></Card>
                <Card className="rounded-2xl"><CardContent className="p-4"><div className="text-xs text-muted-foreground">Synced</div><div className="text-2xl font-bold mt-1">{queueSummary.synced}</div></CardContent></Card>
                <Card className="rounded-2xl"><CardContent className="p-4"><div className="text-xs text-muted-foreground">Failed</div><div className="text-2xl font-bold mt-1">{queueSummary.failed}</div></CardContent></Card>
              </div>
              <Card className="rounded-2xl">
                <CardHeader><div className="flex flex-wrap items-center justify-between gap-3"><div><CardTitle>Sync queue & logs</CardTitle><CardDescription>Showing up to 200 jobs matching the filters.</CardDescription></div><Button variant="outline" onClick={() => retryFailed()} disabled={!queueSummary.failed || retrying}>{retrying ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RotateCcw className="h-4 w-4 mr-2" />}Retry Failed</Button></div></CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <Input placeholder="Product (e.g. quickapp)" value={filterProduct} onChange={(event) => setFilterProduct(event.target.value)} />
                    <Select value={filterDirection} onValueChange={setFilterDirection}><SelectTrigger><SelectValue placeholder="Direction" /></SelectTrigger><SelectContent><SelectItem value="all">All directions</SelectItem><SelectItem value="APP_TO_TALLY">App → Tally</SelectItem><SelectItem value="TALLY_TO_APP">Tally → App</SelectItem></SelectContent></Select>
                    <Input placeholder="Entity type (e.g. INVOICE)" value={filterType} onChange={(event) => setFilterType(event.target.value)} />
                    <Select value={filterStatus} onValueChange={setFilterStatus}><SelectTrigger><SelectValue placeholder="Status" /></SelectTrigger><SelectContent><SelectItem value="all">All statuses</SelectItem><SelectItem value="pending">Pending</SelectItem><SelectItem value="processing">Processing</SelectItem><SelectItem value="synced">Synced</SelectItem><SelectItem value="failed">Failed</SelectItem></SelectContent></Select>
                  </div>
                  <div className="overflow-x-auto rounded-xl border">
                    <Table>
                      <TableHeader><TableRow><TableHead>Product</TableHead><TableHead>Direction</TableHead><TableHead>Entity</TableHead><TableHead>Status</TableHead><TableHead>Tally GUID</TableHead><TableHead>Error / response</TableHead><TableHead>Created</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
                      <TableBody>
                        {!queue.length && <TableRow><TableCell colSpan={8} className="py-10 text-center text-muted-foreground">No sync jobs match these filters.</TableCell></TableRow>}
                        {queue.map((row) => (
                          <TableRow key={row.id}>
                            <TableCell><Badge variant="outline">{row.source_product}</Badge></TableCell>
                            <TableCell className="text-xs whitespace-nowrap">{row.direction === 'APP_TO_TALLY' ? 'App → Tally' : 'Tally → App'}</TableCell>
                            <TableCell><div className="font-medium text-xs">{row.record_type}</div><div className="text-xs text-muted-foreground max-w-[140px] truncate" title={row.external_id ?? ''}>{row.external_id ?? '—'}</div></TableCell>
                            <TableCell><Badge variant={row.status === 'failed' ? 'destructive' : row.status === 'synced' ? 'default' : 'secondary'}>{row.status}{row.attempt_count > 1 ? ` · try ${row.attempt_count}/${row.max_attempts}` : ''}</Badge></TableCell>
                            <TableCell className="font-mono text-xs max-w-[130px] truncate" title={row.tally_guid ?? ''}>{row.tally_guid ?? '—'}</TableCell>
                            <TableCell className="max-w-[220px] truncate text-xs" title={row.error_message ?? JSON.stringify(row.tally_response ?? {})}>{row.error_message ?? (row.status === 'synced' && row.direction === 'TALLY_TO_APP' ? `${row.records_received} record${row.records_received === 1 ? '' : 's'} received` : row.tally_response ? 'Response available' : '—')}</TableCell>
                            <TableCell className="text-xs whitespace-nowrap">{safeDate(row.created_at)}</TableCell>
                            <TableCell><div className="flex justify-end gap-1"><Button size="sm" variant="ghost" onClick={() => setViewRow(row)} aria-label="View sync job"><Eye className="h-4 w-4" /></Button>{row.status === 'failed' && <Button size="sm" variant="outline" onClick={() => retryFailed(row.id)} disabled={retrying} aria-label="Retry sync job"><RotateCcw className="h-4 w-4" /></Button>}</div></TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </div>
      </div>

      <Dialog open={!!credentials} onOpenChange={(open) => { if (!open) setCredentials(null); }}>
        <DialogContent className="max-w-xl">
          <DialogHeader><DialogTitle>Pairing code</DialogTitle><DialogDescription>Enter this code in the Windows agent. It cannot be shown again after this dialog closes.</DialogDescription></DialogHeader>
          {credentials && <div className="space-y-4">
            {([['Pairing code', credentials.pairing_code]] as const).map(([label, value]) => (
              <div key={label} className="space-y-2"><Label>{label}</Label><div className="flex gap-2"><Input readOnly value={value} className="font-mono text-xs" /><Button variant="outline" size="icon" onClick={() => copyValue(value, label)} aria-label={`Copy ${label}`}><Copy className="h-4 w-4" /></Button></div></div>
            ))}
            <div className="rounded-xl bg-muted p-3 text-xs text-muted-foreground">
              {credentials.pairing_expires_at ? `The pairing code works once and expires ${safeDate(credentials.pairing_expires_at, 'PPp')}. ` : 'The pairing code works once. '}
              The agent receives its own credential when it pairs; nobody else ever sees it.
              {credentials.replaces_connected_agent ? ' The agent that is connected now keeps working until the new one pairs, then it is disconnected.' : ''}
            </div>
            <Button className="w-full" onClick={() => setCredentials(null)}>Done</Button>
          </div>}
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmRegenerate} onOpenChange={setConfirmRegenerate}>
        <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Pair a replacement agent?</AlertDialogTitle><AlertDialogDescription>A new pairing code is generated and any unused code stops working. The connected agent keeps working until the new code is used; it is then disconnected and the new agent binds to the Tally company it has open.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={generatePairing}>Generate code</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmRevoke} onOpenChange={setConfirmRevoke}>
        <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Revoke agent credentials?</AlertDialogTitle><AlertDialogDescription>The agent token and any unused pairing code stop working immediately. Jobs the agent was processing return to the queue. Generate a new pairing code to connect an agent again.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={revokeAgent}>Revoke</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
      </AlertDialog>

      <Dialog open={!!viewRow} onOpenChange={(open) => { if (!open) setViewRow(null); }}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Sync job details</DialogTitle><DialogDescription>{viewRow?.record_type} · {viewRow?.idempotency_key}</DialogDescription></DialogHeader>
          {viewRow && <div className="space-y-4 text-sm">
            <div className="grid gap-3 sm:grid-cols-2"><div><span className="text-muted-foreground">Tally GUID</span><div className="font-mono text-xs mt-1 break-all">{viewRow.tally_guid ?? '—'}</div></div><div><span className="text-muted-foreground">Tally Alter ID</span><div className="font-mono text-xs mt-1">{viewRow.tally_alter_id ?? '—'}</div></div><div><span className="text-muted-foreground">Attempts</span><div className="mt-1">{viewRow.attempt_count} of {viewRow.max_attempts}{viewRow.status === 'pending' && viewRow.next_attempt_at ? ` · next ${safeDate(viewRow.next_attempt_at, 'PPp')}` : ''}</div></div><div><span className="text-muted-foreground">Records received</span><div className="mt-1">{viewRow.records_received}</div></div><div><span className="text-muted-foreground">Synced at</span><div className="mt-1">{safeDate(viewRow.synced_at, 'PPpp')}</div></div></div>
            {viewRow.error_message && <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-destructive">{viewRow.error_message}</div>}
            <div><Label>Canonical payload</Label><pre className="mt-2 max-h-56 overflow-auto rounded-xl bg-muted p-3 text-xs">{JSON.stringify(viewRow.payload, null, 2)}</pre></div>
            <div><Label>Tally response</Label><pre className="mt-2 max-h-56 overflow-auto rounded-xl bg-muted p-3 text-xs">{JSON.stringify(viewRow.tally_response ?? {}, null, 2)}</pre></div>
          </div>}
        </DialogContent>
      </Dialog>
    </Layout>
  );
};

export default TallyConnector;
