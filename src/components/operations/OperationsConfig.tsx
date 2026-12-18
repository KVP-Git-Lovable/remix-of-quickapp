import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent, CardHeader, CardTitle, CardFooter } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';
import { ArrowRight, Loader2, Info, Check, ChevronsUpDown } from 'lucide-react';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { clearAllCachedPermissions } from '@/utils/cachedAuthIntegrity';


type OpsConfig = {
  id: number;
  backdate_enabled: boolean;
  backdate_mode: 'direct' | 'approval';
  backdate_max_days: number;
  backdate_require_reason: boolean;
  on_behalf_enabled: boolean;
  oob_enabled: boolean;
  oob_visibility: 'today_beat' | 'assigned_retailers' | 'assigned_territory' | 'all_retailers';
  oob_require_reason: boolean;
  oob_require_gps: boolean;
  oob_notify_manager: boolean;
  oob_allow_offline: boolean;
  oob_credit_rule: 'collector' | 'owner';
  edit_enabled: boolean;
  edit_lock_point: 'until_invoiced' | 'until_dispatched' | 'same_day' | 'hours';
  edit_lock_hours: number;
  edit_who: 'own' | 'own_team' | 'anyone';
  edit_require_reason: boolean;
  edit_require_approval: boolean;
  edit_approval_threshold: number;
  edit_lock_price: boolean;
  edit_max_edits: number;
  edit_visible_in_visit_card: boolean;
  entry_price_edit_enabled: boolean;
  entry_price_edit_direction: 'higher_only' | 'both';
  entry_price_edit_basis: 'incl_gst' | 'excl_gst';
  cancel_enabled: boolean;
  auto_cancel_enabled: boolean;
  eod_cutoff_time: string;
  carry_forward_enabled: boolean;
  order_limit_enabled: boolean;
  order_limit_mode: 'block' | 'review';
  order_limit_max_line_kg: number;
  order_limit_max_line_units: number;
  order_limit_max_order_kg: number;
  order_limit_max_order_value: number;
  order_limit_avg_multiple: number;
  order_limit_avg_min_orders: number;
  order_limit_notify_manager: boolean;
  collection_limit_enabled: boolean;
  collection_limit_mode: 'block' | 'review';
  collection_limit_max_amount: number;
  collection_limit_max_vs_outstanding_pct: number;
  transfer_enabled: boolean;
  transfer_approval_required: boolean;
  transfer_allow_direct: boolean;
  transfer_separation_of_duties: boolean;
  transfer_require_dispatch_reference: boolean;
  transfer_require_vehicle: boolean;
  transfer_max_qty_base: number;
};

/**
 * Pick which security profiles hold one permission, straight from this page.
 * It reads and writes the very same `profile_object_permissions` row that
 * Security & Access Control edits, so the two screens always agree — this is
 * only a shortcut, not a second source of truth.
 */
export const ProfileAccessPicker: React.FC<{
  objectName: string;
  permissionType: 'action' | 'feature';
  parentModule: string | null;
  /** The flag the feature actually checks (the Cancel Order button checks can_edit). */
  flag: 'can_edit' | 'can_create' | 'can_read';
  label: string;
  onCountChange?: (n: number) => void;
}> = ({ objectName, permissionType, parentModule, flag, label, onCountChange }) => {
  const [profiles, setProfiles] = useState<{ id: string; name: string }[]>([]);
  const [granted, setGranted] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [{ data: profs }, { data: rows }] = await Promise.all([
        supabase.from('security_profiles').select('id, name, is_active').order('name'),
        supabase
          .from('profile_object_permissions')
          .select('profile_id, can_read, can_create, can_edit')
          .eq('object_name', objectName)
          .eq('permission_type', permissionType),
      ]);
      if (cancelled) return;
      setProfiles(((profs as any[]) || []).filter((p) => p.is_active !== false).map((p) => ({ id: p.id, name: p.name })));
      const next = new Set<string>(((rows as any[]) || []).filter((r) => r[flag]).map((r) => r.profile_id));
      setGranted(next);
      onCountChange?.(next.size);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [objectName, permissionType, flag]);

  const toggle = async (profileId: string, on: boolean) => {
    setBusy(profileId);
    const { error } = await supabase
      .from('profile_object_permissions')
      .upsert(
        {
          profile_id: profileId,
          object_name: objectName,
          permission_type: permissionType,
          parent_module: parentModule,
          // Read rides along with the grant so the entry shows as allowed in
          // Security & Access Control; other flags on the row are left alone.
          can_read: on,
          [flag]: on,
        } as any,
        { onConflict: 'profile_id,object_name,permission_type' },
      );
    setBusy(null);
    if (error) {
      toast.error('Could not update access');
      return;
    }
    setGranted((prev) => {
      const next = new Set(prev);
      if (on) next.add(profileId);
      else next.delete(profileId);
      onCountChange?.(next.size);
      return next;
    });
    clearAllCachedPermissions();
    toast.success('Access updated');
  };

  if (!loaded) {
    return (
      <div className="flex items-center text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading profiles…
      </div>
    );
  }

  const selected = profiles.filter((p) => granted.has(p.id));
  const summary =
    selected.length === 0
      ? 'No profile selected'
      : selected.length <= 2
        ? selected.map((p) => p.name).join(', ')
        : `${selected.length} profiles selected`;

  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      {/* Searchable multi-select: stays usable with a long profile list. */}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            className="w-full justify-between font-normal"
          >
            <span className={selected.length === 0 ? 'text-muted-foreground truncate' : 'truncate'}>{summary}</span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[--radix-popover-trigger-width] min-w-[260px] p-0">
          <Command>
            <CommandInput placeholder="Search profiles…" />
            <CommandList>
              <CommandEmpty>No profile found.</CommandEmpty>
              <CommandGroup>
                {profiles.map((p) => {
                  const isOn = granted.has(p.id);
                  return (
                    <CommandItem
                      key={p.id}
                      value={p.name}
                      disabled={busy === p.id}
                      onSelect={() => toggle(p.id, !isOn)}
                      className="cursor-pointer"
                    >
                      <span
                        className={`mr-2 flex h-4 w-4 items-center justify-center rounded-sm border ${isOn ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40'}`}
                      >
                        {isOn && <Check className="h-3 w-3" />}
                      </span>
                      {p.name}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((p) => (
            <Badge key={p.id} variant="secondary" className="font-normal">
              {p.name}
            </Badge>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Selecting a profile here changes the same setting in Security &amp; Access Control. Users pick it up the next time they open the app.
      </p>
    </div>
  );
};

const OBJECTS = ['order_backdate', 'order_on_behalf', 'order_out_of_beat', 'order_edit'] as const;

const OperationsConfig: React.FC = () => {
  const navigate = useNavigate();
  const [config, setConfig] = useState<OpsConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  const [cancelAccessCount, setCancelAccessCount] = useState<number | null>(null);

  useEffect(() => {
    (async () => {
      const { data, error } = await supabase
        .from('operations_config')
        .select('*')
        .eq('id', 1)
        .maybeSingle();
      if (error) {
        toast.error('Failed to load configuration');
      } else if (data) {
        setConfig(data as any);
      }
      setLoading(false);
    })();

    (async () => {
      const { data, error } = await supabase
        .from('profile_object_permissions')
        .select('object_name, profile_id')
        .in('object_name', OBJECTS as unknown as string[]);
      if (error || !data) {
        setCounts({});
        return;
      }
      const map: Record<string, Set<string>> = {};
      for (const row of data as any[]) {
        (map[row.object_name] ||= new Set()).add(row.profile_id);
      }
      const out: Record<string, number> = {};
      for (const k of OBJECTS) out[k] = map[k]?.size || 0;
      setCounts(out);
    })();
  }, []);

  const save = async <K extends keyof OpsConfig>(field: K, value: OpsConfig[K]) => {
    if (!config) return;
    const prev = config[field];
    setConfig({ ...config, [field]: value });
    const { data: authData } = await supabase.auth.getUser();
    const { error } = await supabase
      .from('operations_config')
      .update({ [field]: value, updated_at: new Date().toISOString(), updated_by: authData.user?.id ?? null } as any)
      .eq('id', 1);
    if (error) {
      setConfig((c) => (c ? { ...c, [field]: prev } : c));
      toast.error('Save failed');
    } else {
      toast.success('Saved');
    }
  };

  const FooterAccess: React.FC<{ object: (typeof OBJECTS)[number] }> = ({ object }) => {
    const n = counts[object];
    return (
      <CardFooter className="flex items-center justify-between border-t pt-4">
        {typeof n === 'number' ? (
          <Badge variant="secondary">{n} {n === 1 ? 'profile has' : 'profiles have'} access</Badge>
        ) : <span />}
        <Button variant="link" className="px-0" onClick={() => navigate('/security-management')}>
          Manage who can use this <ArrowRight className="ml-1 h-4 w-4" />
        </Button>
      </CardFooter>
    );
  };
  const InfoPopover: React.FC<{
    what: string;
    enable: string;
    happens: string;
    pros: string;
    cons: string;
  }> = ({ what, enable, happens, pros, cons }) => (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="More info"
          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <Info className="h-4 w-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-80 text-sm space-y-2">
        <div><span className="font-semibold">What it does: </span>{what}</div>
        <div><span className="font-semibold">How to enable: </span>{enable}</div>
        <div><span className="font-semibold">What happens: </span>{happens}</div>
        <div><span className="font-semibold text-green-600">Pros: </span>{pros}</div>
        <div><span className="font-semibold text-amber-600">Cons: </span>{cons}</div>
      </PopoverContent>
    </Popover>
  );


  if (loading || !config) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading configuration…
      </div>
    );
  }

  const c = config;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Backdated orders */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-lg flex items-center gap-1.5">
              Backdated orders
              <InfoPopover
                what="Place an order dated to a past day within the allowed window."
                enable="Toggle on, set max backdate days, and grant the order_backdate permission."
                happens="Order flagged is_backdated, GPS skipped, reason required, may need manager approval."
                pros="Capture genuinely missed orders."
                cons="Can distort daily/attendance reports if abused — keep the day-limit tight and always require a reason."
              />
            </CardTitle>

            <p className="text-sm text-muted-foreground mt-1">Backdated orders skip GPS.</p>
          </div>
          <Switch checked={c.backdate_enabled} onCheckedChange={(v) => save('backdate_enabled', v)} />
        </CardHeader>
        {c.backdate_enabled && (
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Mode</Label>
                <Select value={c.backdate_mode} onValueChange={(v) => save('backdate_mode', v as any)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="direct">Direct</SelectItem>
                    <SelectItem value="approval">Approval</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Max days back</Label>
                <Input
                  type="number"
                  min={0}
                  value={c.backdate_max_days}
                  onChange={(e) => setConfig({ ...c, backdate_max_days: Math.max(0, Number(e.target.value) || 0) })}
                  onBlur={(e) => save('backdate_max_days', Math.max(0, Number(e.target.value) || 0))}
                />
              </div>
            </div>
            <div className="flex items-center justify-between">
              <Label>Require reason</Label>
              <Switch checked={c.backdate_require_reason} onCheckedChange={(v) => save('backdate_require_reason', v)} />
            </div>
          </CardContent>
        )}
        <FooterAccess object="order_backdate" />
      </Card>

      {/* On behalf */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-lg flex items-center gap-1.5">
              Order on behalf
              <InfoPopover
                what="Place an order for another rep's retailer."
                enable="Toggle on and grant the order_on_behalf permission."
                happens="Order is credited to the target rep (owner); placed_by records you."
                pros="Cover for absent teammates."
                cons="Muddies credit attribution if misused; limited to your team/downline."
              />
            </CardTitle>

            <p className="text-sm text-muted-foreground mt-1">
              Credited to the selected user; recorded against whoever places it.
            </p>
          </div>
          <Switch checked={c.on_behalf_enabled} onCheckedChange={(v) => save('on_behalf_enabled', v)} />
        </CardHeader>
        <FooterAccess object="order_on_behalf" />
      </Card>

      {/* Out of beat */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-lg flex items-center gap-1.5">
              Out-of-beat orders
              <InfoPopover
                what="Order for a retailer outside your assigned beat."
                enable="Toggle on, set the visibility level + credit rule, and grant the permission."
                happens="Warning shown, reason + GPS captured, credit assigned per the rule, manager notified."
                pros="Capture opportunistic sales."
                cons="Erodes beat discipline — needs manager visibility."
              />
            </CardTitle>

            <p className="text-sm text-muted-foreground mt-1">Allow reps to place orders outside today's beat.</p>
          </div>
          <Switch checked={c.oob_enabled} onCheckedChange={(v) => save('oob_enabled', v)} />
        </CardHeader>
        {c.oob_enabled && (
          <CardContent className="space-y-5">
            <div className="space-y-2">
              <Label>Retailer visibility</Label>
              <RadioGroup
                value={c.oob_visibility}
                onValueChange={(v) => save('oob_visibility', v as any)}
                className="gap-2"
              >
                {[
                  { v: 'today_beat', l: "Today's beat" },
                  { v: 'assigned_retailers', l: 'Assigned retailers' },
                  { v: 'assigned_territory', l: 'Assigned territory' },
                  { v: 'all_retailers', l: 'All retailers (managers only)' },
                ].map((o) => (
                  <div key={o.v} className="flex items-center gap-2">
                    <RadioGroupItem id={`oob-${o.v}`} value={o.v} />
                    <Label htmlFor={`oob-${o.v}`} className="font-normal">{o.l}</Label>
                  </div>
                ))}
              </RadioGroup>
            </div>

            {([
              ['oob_require_reason', 'Require reason'],
              ['oob_require_gps', 'Require GPS'],
              ['oob_notify_manager', 'Notify manager'],
            ] as const).map(([k, l]) => (
              <div key={k} className="flex items-center justify-between">
                <Label>{l}</Label>
                <Switch checked={c[k] as boolean} onCheckedChange={(v) => save(k, v as any)} />
              </div>
            ))}

            <div className="flex items-center justify-between">
              <div>
                <Label>Allow offline</Label>
                <p className="text-xs text-muted-foreground mt-1">All-retailers search is online only.</p>
              </div>
              <Switch checked={c.oob_allow_offline} onCheckedChange={(v) => save('oob_allow_offline', v)} />
            </div>

            <div className="space-y-2">
              <Label>Credit rule</Label>
              <Select value={c.oob_credit_rule} onValueChange={(v) => save('oob_credit_rule', v as any)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="collector">Collector</SelectItem>
                  <SelectItem value="owner">Owner</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        )}
        <FooterAccess object="order_out_of_beat" />
      </Card>

      {/* Edit policy */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-lg flex items-center gap-1.5">
              Order edit policy
              <InfoPopover
                what="Edit a confirmed order."
                enable="Toggle on, set the lock point (invoiced/dispatched), who can edit (own/team), price-lock, and grant order_edit."
                happens="Creates a linked replacement order (original cancelled, replaces/replaced_by), collects/refunds the delta, requires approval over limits."
                pros="Fix mistakes without cancel-and-re-enter."
                cons="Adds audit complexity; lock rules intentionally block edits after fulfillment."
              />
            </CardTitle>

            <p className="text-sm text-muted-foreground mt-1">Control if and when placed orders can be edited.</p>
          </div>
          <Switch checked={c.edit_enabled} onCheckedChange={(v) => save('edit_enabled', v)} />
        </CardHeader>
        {c.edit_enabled && (
          <CardContent className="space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <Label>Show in Visit Card</Label>
                <p className="text-xs text-muted-foreground">Show the "Edit Order" button on My Visit's visit cards. Turning this off only hides that one entry point — editing stays available wherever else it's exposed (e.g. the admin Operations table).</p>
              </div>
              <Switch checked={c.edit_visible_in_visit_card} onCheckedChange={(v) => save('edit_visible_in_visit_card', v)} />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Lock point</Label>
                <Select value={c.edit_lock_point} onValueChange={(v) => save('edit_lock_point', v as any)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="until_invoiced">Until invoiced</SelectItem>
                    <SelectItem value="until_dispatched">Until dispatched</SelectItem>
                    <SelectItem value="same_day">Same day</SelectItem>
                    <SelectItem value="hours">Within X hours</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {c.edit_lock_point === 'hours' && (
                <div className="space-y-2">
                  <Label>Lock hours</Label>
                  <Input
                    type="number"
                    min={0}
                    value={c.edit_lock_hours}
                    onChange={(e) => setConfig({ ...c, edit_lock_hours: Math.max(0, Number(e.target.value) || 0) })}
                    onBlur={(e) => save('edit_lock_hours', Math.max(0, Number(e.target.value) || 0))}
                  />
                </div>
              )}
              <div className="space-y-2">
                <Label>Who can edit</Label>
                <Select value={c.edit_who} onValueChange={(v) => save('edit_who', v as any)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="own">Own</SelectItem>
                    <SelectItem value="own_team">Own + team</SelectItem>
                    <SelectItem value="anyone">Anyone with permission</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <Label>Require reason</Label>
              <Switch checked={c.edit_require_reason} onCheckedChange={(v) => save('edit_require_reason', v)} />
            </div>

            <div className="flex items-center justify-between">
              <Label>Require approval</Label>
              <Switch checked={c.edit_require_approval} onCheckedChange={(v) => save('edit_require_approval', v)} />
            </div>
            {c.edit_require_approval && (
              <div className="space-y-2">
                <Label>Approval threshold (amount)</Label>
                <Input
                  type="number"
                  min={0}
                  value={c.edit_approval_threshold}
                  onChange={(e) => setConfig({ ...c, edit_approval_threshold: Math.max(0, Number(e.target.value) || 0) })}
                  onBlur={(e) => save('edit_approval_threshold', Math.max(0, Number(e.target.value) || 0))}
                />
              </div>
            )}

            <div className="flex items-center justify-between">
              <Label>Lock price changes</Label>
              <Switch checked={c.edit_lock_price} onCheckedChange={(v) => save('edit_lock_price', v)} />
            </div>

            <div className="flex items-center justify-between">
              <div>
                <Label>Allow price edit in Order Entry</Label>
                <p className="text-xs text-muted-foreground">Lets reps edit a line's price while placing a NEW order, before it's submitted — separate from editing an already-placed order above.</p>
              </div>
              <Switch checked={c.entry_price_edit_enabled} onCheckedChange={(v) => save('entry_price_edit_enabled', v)} />
            </div>

            {c.entry_price_edit_enabled && (
              <div className="space-y-2 pl-3 border-l-2 border-border">
                <Label>Direction</Label>
                <RadioGroup
                  value={c.entry_price_edit_direction}
                  onValueChange={(v) => save('entry_price_edit_direction', v as any)}
                  className="space-y-2"
                >
                  <div className="flex items-start space-x-2">
                    <RadioGroupItem id="entry-price-higher" value="higher_only" className="mt-1" />
                    <Label htmlFor="entry-price-higher" className="font-normal cursor-pointer">
                      Higher only — reps can raise the price above catalog, not lower it
                    </Label>
                  </div>
                  <div className="flex items-start space-x-2">
                    <RadioGroupItem id="entry-price-both" value="both" className="mt-1" />
                    <Label htmlFor="entry-price-both" className="font-normal cursor-pointer">
                      Both — reps can raise or lower the price
                    </Label>
                  </div>
                </RadioGroup>

                <Label className="block pt-2">Price shown for editing</Label>
                <RadioGroup
                  value={c.entry_price_edit_basis ?? 'incl_gst'}
                  onValueChange={(v) => save('entry_price_edit_basis', v as any)}
                  className="space-y-2"
                >
                  <div className="flex items-start space-x-2">
                    <RadioGroupItem id="entry-price-incl-gst" value="incl_gst" className="mt-1" />
                    <Label htmlFor="entry-price-incl-gst" className="font-normal cursor-pointer">
                      Including GST — the rep sees and types the price with GST added
                    </Label>
                  </div>
                  <div className="flex items-start space-x-2">
                    <RadioGroupItem id="entry-price-excl-gst" value="excl_gst" className="mt-1" />
                    <Label htmlFor="entry-price-excl-gst" className="font-normal cursor-pointer">
                      Excluding GST — the rep sees and types the base price; GST is added on top
                    </Label>
                  </div>
                </RadioGroup>
              </div>
            )}

            <div className="space-y-2">
              <Label>Max edits per order</Label>
              <Input
                type="number"
                min={0}
                value={c.edit_max_edits}
                onChange={(e) => setConfig({ ...c, edit_max_edits: Math.max(0, Number(e.target.value) || 0) })}
                onBlur={(e) => save('edit_max_edits', Math.max(0, Number(e.target.value) || 0))}
              />
              <p className="text-xs text-muted-foreground">0 = unlimited</p>
            </div>
          </CardContent>
        )}
        <FooterAccess object="order_edit" />
      </Card>

      {/* Order cancel policy — master switch here; who may cancel is the
          action_order_cancel permission, shared with Security & Access Control */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-lg flex items-center gap-1.5">
              Order cancel policy
              <InfoPopover
                what="Cancel a placed order from the visit card and the Operations table."
                enable="Toggle on, then pick the profiles that may cancel orders."
                happens="The Cancel Order button appears for those profiles; cancelling reverses the order, its stock and its payment through the usual cancel flow."
                pros="Reps can undo a wrong order without waiting for an admin."
                cons="Cancelled orders drop out of sales totals, so limit it to profiles you trust with that."
              />
            </CardTitle>
            <p className="text-sm text-muted-foreground mt-1">Control if placed orders can be cancelled, and by whom.</p>
          </div>
          <Switch checked={c.cancel_enabled !== false} onCheckedChange={(v) => save('cancel_enabled', v)} />
        </CardHeader>
        {c.cancel_enabled !== false && (
          <CardContent>
            <ProfileAccessPicker
              objectName="action_order_cancel"
              permissionType="action"
              parentModule="primary_orders"
              flag="can_edit"
              label="Profiles that can cancel orders"
              onCountChange={setCancelAccessCount}
            />
          </CardContent>
        )}
        <CardFooter className="flex items-center justify-between border-t pt-4">
          {c.cancel_enabled === false ? (
            <Badge variant="outline">Cancelling is off for everyone</Badge>
          ) : typeof cancelAccessCount === 'number' ? (
            <Badge variant="secondary">
              {cancelAccessCount} {cancelAccessCount === 1 ? 'profile has' : 'profiles have'} access
            </Badge>
          ) : <span />}
          <Button variant="link" className="px-0" onClick={() => navigate('/security-management')}>
            Manage who can use this <ArrowRight className="ml-1 h-4 w-4" />
          </Button>
        </CardFooter>
      </Card>

      {/* Beat journey */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-1.5">
            Beat journey
            <InfoPopover
              what="Automatically cancels a rep's un-visited planned retailers at end-of-day, and lets those cancelled retailers be carried forward into the next day's plan."
              enable="Turn on Auto-cancel, set the EOD cutoff time, and turn on Carry-forward."
              happens="At the cutoff, planned-but-unvisited visits are marked cancelled (cancel_source='eod_auto'); carry-forward surfaces them as a banner to re-add the next day."
              pros="Keeps journey plans clean — no stale 'planned' visits, and missed retailers aren't forgotten."
              cons="If the cutoff is too early, genuine late visits get auto-cancelled — set it to match real field hours."
            />
          </CardTitle>
          <p className="text-sm text-muted-foreground mt-1">
            At the cutoff, retailers still planned (not visited) are marked cancelled, ready to carry forward.
          </p>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-center justify-between">
            <Label>Auto-cancel unvisited retailers at day end</Label>
            <Switch
              checked={c.auto_cancel_enabled}
              onCheckedChange={(v) => save('auto_cancel_enabled', v)}
            />
          </div>

          <div className="space-y-2">
            <Label>End-of-day cutoff</Label>
            <Input
              type="time"
              value={(c.eod_cutoff_time || '20:00:00').slice(0, 5)}
              onChange={(e) => setConfig({ ...c, eod_cutoff_time: `${e.target.value}:00` })}
              onBlur={(e) => save('eod_cutoff_time', `${e.target.value}:00`)}
              className="max-w-[180px]"
            />
          </div>

          <div className="flex items-center justify-between">
            <Label>Carry unvisited retailers to the next day</Label>
            <Switch
              checked={c.carry_forward_enabled}
              onCheckedChange={(v) => save('carry_forward_enabled', v)}
            />
          </div>
        </CardContent>
      </Card>

      {/* Order limits */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-lg flex items-center gap-1.5">
              Order limits
              <InfoPopover
                what="Caps how large a single order line, or a whole order, is allowed to be."
                enable="Toggle on, then set the ceilings you want. Leave any field at 0 to switch that rule off."
                happens="Block refuses the order and tells the rep why. Review lets it through, logs it under Exceptions and notifies the manager."
                pros="Stops a mistyped quantity before it reaches a tax invoice, a target or the points engine."
                cons="A genuine bulk order above the ceiling will be refused until someone raises the limit."
              />
            </CardTitle>
            <p className="text-sm text-muted-foreground mt-1">
              Checked on every order, however it is placed — the app, an order edit, or an offline sync.
            </p>
          </div>
          <Switch checked={c.order_limit_enabled} onCheckedChange={(v) => save('order_limit_enabled', v)} />
        </CardHeader>
        {c.order_limit_enabled && (
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label>When an order is over the limit</Label>
              <RadioGroup
                value={c.order_limit_mode}
                onValueChange={(v) => save('order_limit_mode', v as any)}
                className="space-y-2"
              >
                <div className="flex items-start gap-2">
                  <RadioGroupItem value="block" id="ol-block" className="mt-0.5" />
                  <Label htmlFor="ol-block" className="font-normal">
                    Block it — the rep is told the limit and has to correct the quantity
                  </Label>
                </div>
                <div className="flex items-start gap-2">
                  <RadioGroupItem value="review" id="ol-review" className="mt-0.5" />
                  <Label htmlFor="ol-review" className="font-normal">
                    Let it through and flag it for review — appears under Exceptions, manager notified
                  </Label>
                </div>
              </RadioGroup>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {([
                ['order_limit_max_line_kg', 'Max KG on one line', 'The 26 Nov mis-key was 80,999 KG on one line.'],
                ['order_limit_max_line_units', 'Max units on one line', 'Used for lines priced per piece, box or case.'],
                ['order_limit_max_order_kg', 'Max KG in one order', ''],
                ['order_limit_max_order_value', 'Max value of one order (Rs)', ''],
              ] as const).map(([field, label, hint]) => (
                <div className="space-y-2" key={field}>
                  <Label>{label}</Label>
                  <Input
                    type="number"
                    min={0}
                    value={c[field] as number}
                    onChange={(e) => setConfig({ ...c, [field]: Math.max(0, Number(e.target.value) || 0) })}
                    onBlur={(e) => save(field, Math.max(0, Number(e.target.value) || 0) as any)}
                  />
                  <p className="text-xs text-muted-foreground">{hint || '0 switches this rule off.'}</p>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 border-t pt-4">
              <div className="space-y-2">
                <Label>Also flag an order this many times the shop's own average</Label>
                <Input
                  type="number"
                  min={0}
                  step="0.5"
                  value={c.order_limit_avg_multiple}
                  onChange={(e) => setConfig({ ...c, order_limit_avg_multiple: Math.max(0, Number(e.target.value) || 0) })}
                  onBlur={(e) => save('order_limit_avg_multiple', Math.max(0, Number(e.target.value) || 0))}
                />
                <p className="text-xs text-muted-foreground">0 switches this rule off. 5 means five times its usual order.</p>
              </div>
              <div className="space-y-2">
                <Label>…once the shop has at least this many past orders</Label>
                <Input
                  type="number"
                  min={1}
                  value={c.order_limit_avg_min_orders}
                  onChange={(e) => setConfig({ ...c, order_limit_avg_min_orders: Math.max(1, Number(e.target.value) || 1) })}
                  onBlur={(e) => save('order_limit_avg_min_orders', Math.max(1, Number(e.target.value) || 1))}
                />
                <p className="text-xs text-muted-foreground">A new shop has no average to compare against.</p>
              </div>
            </div>

            <div className="flex items-center justify-between border-t pt-4">
              <Label>Notify the reporting manager</Label>
              <Switch
                checked={c.order_limit_notify_manager}
                onCheckedChange={(v) => save('order_limit_notify_manager', v)}
              />
            </div>
          </CardContent>
        )}
      </Card>

      {/* Collection limits */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle className="text-lg flex items-center gap-1.5">
              Payment collection limits
              <InfoPopover
                what="Caps how large a single payment collection is allowed to be."
                enable="Toggle on, then set a ceiling in rupees and, if you want, a ceiling relative to what the shop owes."
                happens="Block refuses the collection. Review records it and flags it for review."
                pros="Catches a mistyped amount, and the automatic 'edit delta' collection an order edit can invent."
                cons="A large genuine settlement will be refused until someone raises the limit."
              />
            </CardTitle>
            <p className="text-sm text-muted-foreground mt-1">
              Checked on every collection, including the ones an order edit creates by itself.
            </p>
          </div>
          <Switch
            checked={c.collection_limit_enabled}
            onCheckedChange={(v) => save('collection_limit_enabled', v)}
          />
        </CardHeader>
        {c.collection_limit_enabled && (
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label>When a collection is over the limit</Label>
              <RadioGroup
                value={c.collection_limit_mode}
                onValueChange={(v) => save('collection_limit_mode', v as any)}
                className="space-y-2"
              >
                <div className="flex items-start gap-2">
                  <RadioGroupItem value="block" id="cl-block" className="mt-0.5" />
                  <Label htmlFor="cl-block" className="font-normal">Block it</Label>
                </div>
                <div className="flex items-start gap-2">
                  <RadioGroupItem value="review" id="cl-review" className="mt-0.5" />
                  <Label htmlFor="cl-review" className="font-normal">Let it through and flag it for review</Label>
                </div>
              </RadioGroup>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Max value of one collection (Rs)</Label>
                <Input
                  type="number"
                  min={0}
                  value={c.collection_limit_max_amount}
                  onChange={(e) => setConfig({ ...c, collection_limit_max_amount: Math.max(0, Number(e.target.value) || 0) })}
                  onBlur={(e) => save('collection_limit_max_amount', Math.max(0, Number(e.target.value) || 0))}
                />
                <p className="text-xs text-muted-foreground">0 switches this rule off.</p>
              </div>
              <div className="space-y-2">
                <Label>Max % of what the shop owes</Label>
                <Input
                  type="number"
                  min={0}
                  value={c.collection_limit_max_vs_outstanding_pct}
                  onChange={(e) => setConfig({ ...c, collection_limit_max_vs_outstanding_pct: Math.max(0, Number(e.target.value) || 0) })}
                  onBlur={(e) => save('collection_limit_max_vs_outstanding_pct', Math.max(0, Number(e.target.value) || 0))}
                />
                <p className="text-xs text-muted-foreground">
                  200 allows twice the outstanding balance. Only applies once the shop owes something, so advances still work.
                </p>
              </div>
            </div>
          </CardContent>
        )}
      </Card>

      {/* ---------------- Inter-warehouse stock transfers ---------------- */}
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle className="text-lg flex items-center gap-1.5">
              Inter-warehouse stock transfers
              <InfoPopover
                what="Lets a distributor move stock between its own warehouses under a numbered indent, with an in-transit stage and a receipt."
                enable="Toggle on, then decide whether an indent needs approving before the goods go out."
                happens="The sending warehouse is debited at dispatch. The stock sits in transit until someone records what physically arrived, so nothing is counted in two places at once."
                pros="Every movement becomes one document with a from-to trail, and shortages in transit are recorded instead of vanishing."
                cons="A move now takes two steps - dispatch, then receive - rather than one adjustment."
              />
            </CardTitle>
            <p className="text-sm text-muted-foreground mt-1">
              Transfers never touch pricing, GST, invoices or receivables. Stock only.
            </p>
          </div>
          <Switch
            checked={c.transfer_enabled}
            onCheckedChange={(v) => save('transfer_enabled', v)}
          />
        </CardHeader>
        {c.transfer_enabled && (
          <CardContent className="space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <Label>Approval required before dispatch</Label>
                <p className="text-xs text-muted-foreground mt-1">
                  Off means an indent is approved the moment it is raised.
                </p>
              </div>
              <Switch
                checked={c.transfer_approval_required}
                onCheckedChange={(v) => save('transfer_approval_required', v)}
              />
            </div>

            <div className="flex items-start justify-between gap-4">
              <div>
                <Label>Allow a direct transfer with no indent</Label>
                <p className="text-xs text-muted-foreground mt-1">
                  A push from the sending warehouse, approved as it is raised. The audit
                  trail still records every step.
                </p>
              </div>
              <Switch
                checked={c.transfer_allow_direct}
                onCheckedChange={(v) => save('transfer_allow_direct', v)}
              />
            </div>

            <div className="flex items-start justify-between gap-4">
              <div>
                <Label>Separation of duties</Label>
                <p className="text-xs text-muted-foreground mt-1">
                  The person who raised an indent cannot approve it themselves.
                </p>
              </div>
              <Switch
                checked={c.transfer_separation_of_duties}
                onCheckedChange={(v) => save('transfer_separation_of_duties', v)}
              />
            </div>

            <div className="flex items-start justify-between gap-4">
              <div>
                <Label>Dispatch reference mandatory</Label>
                <p className="text-xs text-muted-foreground mt-1">
                  The delivery challan or LR number, captured at dispatch.
                </p>
              </div>
              <Switch
                checked={c.transfer_require_dispatch_reference}
                onCheckedChange={(v) => save('transfer_require_dispatch_reference', v)}
              />
            </div>

            <div className="flex items-start justify-between gap-4">
              <div>
                <Label>Vehicle number mandatory</Label>
                <p className="text-xs text-muted-foreground mt-1">
                  Leave off while the process is settling in; the field is always there.
                </p>
              </div>
              <Switch
                checked={c.transfer_require_vehicle}
                onCheckedChange={(v) => save('transfer_require_vehicle', v)}
              />
            </div>

            <div className="space-y-2">
              <Label>Max quantity in one transfer (grams, or pieces)</Label>
              <Input
                type="number"
                min={0}
                value={c.transfer_max_qty_base}
                onChange={(e) => setConfig({ ...c, transfer_max_qty_base: Math.max(0, Number(e.target.value) || 0) })}
                onBlur={(e) => save('transfer_max_qty_base', Math.max(0, Number(e.target.value) || 0))}
              />
              <p className="text-xs text-muted-foreground">
                In base units, the same way stock is held: 500 KG is 500000. 0 switches the cap off.
              </p>
            </div>
          </CardContent>
        )}
      </Card>
    </div>
  );
};

export default OperationsConfig;
