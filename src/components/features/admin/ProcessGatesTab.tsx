import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from 'sonner';
import { X, Plus, ShieldAlert, Info } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Process Gates -- the prerequisite rules, and who they apply to.
 *
 * Sits beside the feature tabs on purpose. A gate is scoped exactly the way a
 * feature is (a profile, a person, the whole company), so keeping the two in
 * one place is what stops this becoming yet another configuration system to
 * search when a rule cannot be found.
 */

type Enforcement = 'block' | 'warn';
type ScopeType = 'user' | 'role' | 'company' | 'distributor' | 'portal_role';

interface Gate {
  id: string;
  gate_key: string;
  gate_name: string;
  description: string | null;
  requirement: string;
  blocks_action: string;
  enforcement: Enforcement;
  audience: 'app' | 'portal' | 'both';
  message: string;
  is_active: boolean;
  sort_order: number;
}

interface Override {
  id: string;
  gate_id: string;
  scope_type: ScopeType;
  scope_id: string | null;
  scope_key: string | null;
  is_active: boolean | null;
  enforcement: Enforcement | null;
}

interface Option { id: string; label: string }

/** Plain words for the closed sets, so the screen never shows a raw enum. */
const REQUIREMENT_TEXT: Record<string, string> = {
  attendance_marked: 'attendance is marked for today',
  visit_check_in: 'the rep has checked in at the retailer',
  gps_fix: 'a GPS location is available',
};

const ACTION_TEXT: Record<string, string> = {
  order_create: 'placing an order',
  collection_create: 'recording a collection',
  visit_start: 'starting a visit',
  return_create: 'raising a return',
};

/** Which scopes each audience can be narrowed by. */
const SCOPES_FOR: Record<Gate['audience'], ScopeType[]> = {
  app: ['role', 'user', 'company'],
  portal: ['distributor', 'portal_role', 'user'],
  both: ['role', 'user', 'company', 'distributor', 'portal_role'],
};

const SCOPE_LABEL: Record<ScopeType, string> = {
  role: 'Profile',
  user: 'Person',
  company: 'Whole company',
  distributor: 'Distributor',
  portal_role: 'Portal role',
};

const PORTAL_ROLES: Option[] = [
  { id: 'owner', label: 'Owner' },
  { id: 'manager', label: 'Manager' },
  { id: 'sales', label: 'Sales' },
];

/**
 * `requirements` narrows the list to the rules built on one kind of
 * prerequisite. Attendance Management shows only its own rules that way,
 * without a second copy of the editor or a second place the setting could be
 * changed -- same table, same resolver, just the slice a reader came for.
 */
export const ProcessGatesTab: React.FC<{ requirements?: string[] }> = ({ requirements }) => {
  const [gates, setGates] = useState<Gate[]>([]);
  const [overrides, setOverrides] = useState<Override[]>([]);
  const [loading, setLoading] = useState(true);
  const [roles, setRoles] = useState<Option[]>([]);
  const [users, setUsers] = useState<Option[]>([]);
  const [distributors, setDistributors] = useState<Option[]>([]);
  const [companies, setCompanies] = useState<Option[]>([]);

  const db = supabase as any;
  /* Keyed on contents, not identity: <ProcessGatesTab requirements={['x']} />
     hands over a new array every render, which as a dependency would reload
     forever. */
  const reqKey = requirements ? requirements.join(',') : '';

  const load = useCallback(async () => {
    setLoading(true);
    const [g, o, r, u, d, c] = await Promise.all([
      db.from('process_gates').select('*').order('sort_order'),
      db.from('process_gate_overrides').select('*'),
      db.from('security_profiles').select('id, name').order('name'),
      db.from('profiles').select('id, full_name')
        .eq('user_status', 'active').order('full_name'),
      db.from('distributors').select('id, name').order('name'),
      db.from('companies').select('id, name'),
    ]);
    const allGates = (g.data ?? []) as Gate[];
    setGates(requirements
      ? allGates.filter((x) => requirements.includes(x.requirement))
      : allGates);
    setOverrides((o.data ?? []) as Override[]);
    setRoles((r.data ?? []).map((x: any) => ({ id: x.id, label: x.name })));
    setUsers((u.data ?? []).map((x: any) => ({ id: x.id, label: x.full_name ?? '(no name)' })));
    setDistributors((d.data ?? []).map((x: any) => ({ id: x.id, label: x.name })));
    setCompanies((c.data ?? []).map((x: any) => ({ id: x.id, label: x.name ?? 'Company' })));
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reqKey]);

  useEffect(() => { load(); }, [load]);

  const optionsFor = (scope: ScopeType): Option[] =>
    scope === 'role' ? roles
    : scope === 'user' ? users
    : scope === 'distributor' ? distributors
    : scope === 'company' ? companies
    : PORTAL_ROLES;

  const saveGate = async (gate: Gate, patch: Partial<Gate>) => {
    const { error } = await db.from('process_gates').update(patch).eq('id', gate.id);
    if (error) { toast.error(error.message); return; }
    setGates((prev) => prev.map((x) => (x.id === gate.id ? { ...x, ...patch } : x)));
    toast.success('Rule updated');
  };

  const removeOverride = async (id: string) => {
    const { error } = await db.from('process_gate_overrides').delete().eq('id', id);
    if (error) { toast.error(error.message); return; }
    setOverrides((prev) => prev.filter((o) => o.id !== id));
  };

  if (loading) {
    return <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-40 w-full" />)}</div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
        <Info className="h-4 w-4 mt-0.5 shrink-0 text-muted-foreground" />
        <p className="text-muted-foreground">
          A rule can be softened to a warning, or switched off, for one profile, one
          person, one distributor or one portal role. The narrowest rule that applies
          to someone wins. <strong>Block</strong> stops the action;{' '}
          <strong>Warn</strong> lets it through and says so — use it to relax a rule
          and watch for a week before switching it off.
        </p>
      </div>

      {gates.map((gate) => (
        <GateCard
          key={gate.id}
          gate={gate}
          overrides={overrides.filter((o) => o.gate_id === gate.id)}
          optionsFor={optionsFor}
          onSave={saveGate}
          onRemoveOverride={removeOverride}
          onAdded={(row) => setOverrides((prev) => [...prev, row])}
        />
      ))}

      {gates.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {requirements
            ? 'No rules are built on attendance yet.'
            : 'No rules defined.'}
        </p>
      )}
    </div>
  );
};

const GateCard: React.FC<{
  gate: Gate;
  overrides: Override[];
  optionsFor: (s: ScopeType) => Option[];
  onSave: (g: Gate, patch: Partial<Gate>) => void;
  onRemoveOverride: (id: string) => void;
  onAdded: (row: Override) => void;
}> = ({ gate, overrides, optionsFor, onSave, onRemoveOverride, onAdded }) => {
  const [adding, setAdding] = useState(false);
  const [scope, setScope] = useState<ScopeType>(SCOPES_FOR[gate.audience][0]);
  const [target, setTarget] = useState('');
  const [effect, setEffect] = useState<'off' | 'warn' | 'block'>('off');
  const [saving, setSaving] = useState(false);

  const db = supabase as any;
  const targets = optionsFor(scope);

  /* Names, not ids: an override that reads "profile d66eb8ef…" tells an admin
     nothing about who it covers. */
  const nameOf = (o: Override) => {
    const list = optionsFor(o.scope_type);
    const key = o.scope_key ?? o.scope_id;
    return list.find((x) => x.id === key)?.label ?? key ?? '—';
  };

  const add = async () => {
    if (!target) { toast.error('Choose who this applies to'); return; }
    setSaving(true);
    const row: Record<string, unknown> = {
      gate_id: gate.id,
      scope_type: scope,
      scope_id: scope === 'portal_role' ? null : target,
      scope_key: scope === 'portal_role' ? target : null,
      is_active: effect === 'off' ? false : null,
      enforcement: effect === 'off' ? null : effect,
    };
    const { data, error } = await db.from('process_gate_overrides')
      .insert(row).select().single();
    setSaving(false);
    if (error) {
      toast.error(error.message.includes('duplicate')
        ? 'There is already an exception for that'
        : error.message);
      return;
    }
    onAdded(data as Override);
    setAdding(false); setTarget(''); setEffect('off');
    toast.success('Exception added');
  };

  return (
    <Card className={cn(!gate.is_active && 'opacity-70')}>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="text-base flex items-center gap-2 flex-wrap">
              {gate.gate_name}
              <Badge variant="outline" className="font-normal text-[11px]">
                {gate.audience === 'app' ? 'Sales app'
                  : gate.audience === 'portal' ? 'Distributor portal'
                  : 'Both'}
              </Badge>
              {!gate.is_active && <Badge variant="secondary" className="font-normal">Off</Badge>}
            </CardTitle>
            <p className="text-sm text-muted-foreground mt-1">
              Requires that {REQUIREMENT_TEXT[gate.requirement] ?? gate.requirement}
              {' '}before {ACTION_TEXT[gate.blocks_action] ?? gate.blocks_action}.
            </p>
          </div>
          <Switch
            checked={gate.is_active}
            onCheckedChange={(v) => onSave(gate, { is_active: v })}
            aria-label={`Turn ${gate.gate_name} ${gate.is_active ? 'off' : 'on'}`}
          />
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {gate.description && (
          <p className="text-xs text-muted-foreground">{gate.description}</p>
        )}

        <div className="flex items-center gap-3">
          <span className="text-sm text-muted-foreground">When unmet</span>
          <Select value={gate.enforcement}
            onValueChange={(v) => onSave(gate, { enforcement: v as Enforcement })}>
            <SelectTrigger className="w-40 h-8"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="block">Block the action</SelectItem>
              <SelectItem value="warn">Warn only</SelectItem>
            </SelectContent>
          </Select>
          {gate.enforcement === 'block' && (
            <ShieldAlert className="h-4 w-4 text-destructive" aria-hidden />
          )}
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium">
              Exceptions {overrides.length > 0 && (
                <span className="text-muted-foreground font-normal">({overrides.length})</span>
              )}
            </span>
            {!adding && (
              <Button size="sm" variant="outline" className="h-7"
                onClick={() => setAdding(true)}>
                <Plus className="h-3 w-3 mr-1" /> Add
              </Button>
            )}
          </div>

          {overrides.length === 0 && !adding && (
            <p className="text-xs text-muted-foreground">
              None — this rule applies to everyone in {gate.audience === 'portal'
                ? 'the distributor portal' : 'the sales app'}.
            </p>
          )}

          <div className="space-y-1.5">
            {overrides.map((o) => (
              <div key={o.id}
                className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                <Badge variant="secondary" className="font-normal text-[11px] shrink-0">
                  {SCOPE_LABEL[o.scope_type]}
                </Badge>
                <span className="truncate flex-1">{nameOf(o)}</span>
                <span className={cn('text-xs shrink-0',
                  o.is_active === false ? 'text-muted-foreground' : 'text-amber-600')}>
                  {o.is_active === false ? 'rule off'
                    : o.enforcement === 'warn' ? 'warn only' : 'blocked'}
                </span>
                <button onClick={() => onRemoveOverride(o.id)}
                  aria-label="Remove exception"
                  className="rounded p-0.5 hover:bg-muted shrink-0">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          {adding && (
            <div className="mt-2 rounded-md border p-2.5 space-y-2">
              <div className="flex flex-wrap gap-2">
                <Select value={scope} onValueChange={(v) => {
                  setScope(v as ScopeType); setTarget('');
                }}>
                  <SelectTrigger className="w-36 h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SCOPES_FOR[gate.audience].map((s) => (
                      <SelectItem key={s} value={s}>{SCOPE_LABEL[s]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select value={target} onValueChange={setTarget}>
                  <SelectTrigger className="w-56 h-8">
                    <SelectValue placeholder="Choose…" />
                  </SelectTrigger>
                  <SelectContent>
                    {targets.map((t) => (
                      <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Select value={effect} onValueChange={(v) => setEffect(v as typeof effect)}>
                  <SelectTrigger className="w-40 h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="off">Rule does not apply</SelectItem>
                    <SelectItem value="warn">Warn only</SelectItem>
                    <SelectItem value="block">Block</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex gap-2">
                <Button size="sm" className="h-7" onClick={add} disabled={saving}>Save</Button>
                <Button size="sm" variant="ghost" className="h-7"
                  onClick={() => { setAdding(false); setTarget(''); }}>Cancel</Button>
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
};

export default ProcessGatesTab;
