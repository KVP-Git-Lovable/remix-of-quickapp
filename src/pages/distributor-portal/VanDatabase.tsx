import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  Truck, Plus, Pencil, AlertTriangle, ShieldCheck, Calendar, Phone, User, Package,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Link } from 'react-router-dom';

/**
 * The distributor's own van fleet.
 *
 * The fleet used to exist only in the company admin panel, so a distributor
 * running three vans could not see its own registration numbers, let alone
 * notice that an insurance certificate had expired. This is the same data,
 * scoped to one distributor by RLS (vans.distributor_id), with onboarding.
 *
 * The distributor_id is never a form field: it is stamped from the session on
 * insert and the RLS WITH CHECK refuses anything else, so a van cannot be
 * filed onto another distributor's fleet even by a hand-made request.
 */

interface Van {
  id: string;
  registration_number: string;
  make_model: string;
  purchase_date: string | null;
  rc_expiry_date: string | null;
  insurance_expiry_date: string | null;
  pollution_expiry_date: string | null;
  driver_name: string | null;
  driver_phone: string | null;
  driver_address: string | null;
  driver_licence_number: string | null;
  driver_licence_expiry: string | null;
  ownership_type: string;
  is_active: boolean;
  assigned_user_id: string | null;
}

/** The documents a van cannot legally run without, in the order they're asked for. */
const DOCS = [
  { key: 'rc_expiry_date', label: 'RC' },
  { key: 'insurance_expiry_date', label: 'Insurance' },
  { key: 'pollution_expiry_date', label: 'Pollution' },
  { key: 'driver_licence_expiry', label: 'Driver licence' },
] as const;

const BLANK = {
  registration_number: '',
  make_model: '',
  ownership_type: 'owned',
  purchase_date: '',
  rc_expiry_date: '',
  insurance_expiry_date: '',
  pollution_expiry_date: '',
  driver_name: '',
  driver_phone: '',
  driver_address: '',
  driver_licence_number: '',
  driver_licence_expiry: '',
};

const today = () => new Date().toISOString().slice(0, 10);

/** Days until a date; negative means already past. Null when there is no date. */
const daysUntil = (d: string | null): number | null => {
  if (!d) return null;
  return Math.round((new Date(d).getTime() - new Date(today()).getTime()) / 86400000);
};

/**
 * The worst document state on a van, which is what the fleet list should lead
 * with. A missing date is not the same as a valid one -- it is unknown, and
 * unknown is what lets a van run uninsured -- so it gets its own state.
 */
const docState = (v: Van) => {
  let worst: { kind: 'expired' | 'soon' | 'missing' | 'ok'; label: string; days: number | null } =
    { kind: 'ok', label: '', days: null };
  const rank = { expired: 3, missing: 2, soon: 1, ok: 0 };
  for (const d of DOCS) {
    const raw = v[d.key] as string | null;
    const n = daysUntil(raw);
    let kind: 'expired' | 'soon' | 'missing' | 'ok';
    if (!raw) kind = 'missing';
    else if (n! < 0) kind = 'expired';
    else if (n! <= 30) kind = 'soon';
    else kind = 'ok';
    if (rank[kind] > rank[worst.kind]) worst = { kind, label: d.label, days: n };
  }
  return worst;
};

const VanDatabase = () => {
  const distributorId = localStorage.getItem('distributor_id');
  const [vans, setVans] = useState<Van[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<Van | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ ...BLANK });
  const [saving, setSaving] = useState(false);
  /** Stock rows per van, so the list can say whether a van is actually working. */
  const [stockDays, setStockDays] = useState<Record<string, number>>({});

  const load = useCallback(async () => {
    if (!distributorId) { setLoading(false); return; }
    setLoading(true);
    setError(null);

    const { data, error: e } = await supabase
      .from('vans')
      // One literal, not a concatenation: supabase-js infers the row type from
      // the select string, and a built-up `string` collapses it to an error type.
      .select('id, registration_number, make_model, purchase_date, rc_expiry_date, insurance_expiry_date, pollution_expiry_date, driver_name, driver_phone, driver_address, driver_licence_number, driver_licence_expiry, ownership_type, is_active, assigned_user_id')
      .eq('distributor_id', distributorId)
      .order('registration_number');

    if (e) { setError(e.message); setVans([]); setLoading(false); return; }
    const list = (data ?? []) as Van[];
    setVans(list);

    /* How many van-days each van has on record. A van with none has been
       onboarded but never loaded, which is worth seeing in the fleet list
       rather than only in the stock screen. */
    if (list.length > 0) {
      const { data: vs } = await supabase
        .from('van_stock')
        .select('van_id')
        .in('van_id', list.map((v) => v.id));
      const counts: Record<string, number> = {};
      (vs ?? []).forEach((r: any) => { counts[r.van_id] = (counts[r.van_id] ?? 0) + 1; });
      setStockDays(counts);
    } else {
      setStockDays({});
    }
    setLoading(false);
  }, [distributorId]);

  useEffect(() => { load(); }, [load]);

  const visible = useMemo(
    () => vans.filter((v) => showInactive || v.is_active),
    [vans, showInactive]);

  const attention = useMemo(
    () => vans.filter((v) => v.is_active && docState(v).kind !== 'ok').length,
    [vans]);

  const startAdd = () => {
    setEditing(null);
    setForm({ ...BLANK });
    setOpen(true);
  };

  const startEdit = (v: Van) => {
    setEditing(v);
    setForm({
      registration_number: v.registration_number ?? '',
      make_model: v.make_model ?? '',
      ownership_type: v.ownership_type ?? 'owned',
      purchase_date: v.purchase_date ?? '',
      rc_expiry_date: v.rc_expiry_date ?? '',
      insurance_expiry_date: v.insurance_expiry_date ?? '',
      pollution_expiry_date: v.pollution_expiry_date ?? '',
      driver_name: v.driver_name ?? '',
      driver_phone: v.driver_phone ?? '',
      driver_address: v.driver_address ?? '',
      driver_licence_number: v.driver_licence_number ?? '',
      driver_licence_expiry: v.driver_licence_expiry ?? '',
    });
    setOpen(true);
  };

  const save = async () => {
    if (!form.registration_number.trim()) { toast.error('Registration number is required'); return; }
    if (!form.make_model.trim()) { toast.error('Make and model is required'); return; }
    if (!distributorId) { toast.error('No distributor in session — sign in again'); return; }

    setSaving(true);
    /* Empty strings are not dates. Sending '' to a date column errors, and
       sending it to a text column stores a blank that later reads as "set". */
    const payload: Record<string, any> = {
      registration_number: form.registration_number.trim(),
      make_model: form.make_model.trim(),
      ownership_type: form.ownership_type,
      purchase_date: form.purchase_date || null,
      rc_expiry_date: form.rc_expiry_date || null,
      insurance_expiry_date: form.insurance_expiry_date || null,
      pollution_expiry_date: form.pollution_expiry_date || null,
      driver_name: form.driver_name.trim() || null,
      driver_phone: form.driver_phone.trim() || null,
      driver_address: form.driver_address.trim() || null,
      driver_licence_number: form.driver_licence_number.trim() || null,
      driver_licence_expiry: form.driver_licence_expiry || null,
    };

    let e;
    if (editing) {
      ({ error: e } = await supabase.from('vans').update(payload).eq('id', editing.id));
    } else {
      // Stamped here, never chosen. RLS refuses any other distributor_id.
      ({ error: e } = await supabase.from('vans')
        .insert([{ ...payload, distributor_id: distributorId, is_active: true }]));
    }

    setSaving(false);
    if (e) {
      toast.error(editing ? 'Could not save the van' : 'Could not add the van', {
        description: e.message,
      });
      return;
    }
    toast.success(editing ? 'Van updated' : `${payload.registration_number} added to your fleet`);
    setOpen(false);
    setEditing(null);
    load();
  };

  const setActive = async (v: Van, active: boolean) => {
    const { error: e } = await supabase.from('vans').update({ is_active: active }).eq('id', v.id);
    if (e) { toast.error('Could not change the van status', { description: e.message }); return; }
    toast.success(active ? `${v.registration_number} is back in service`
                         : `${v.registration_number} taken out of service`);
    load();
  };

  if (!distributorId) {
    return (
      <Card><CardContent className="py-12 text-center">
        <Truck className="h-10 w-10 mx-auto text-muted-foreground mb-3" />
        <p className="font-medium">No distributor in this session</p>
        <p className="text-sm text-muted-foreground mt-1">Sign out and sign in again.</p>
      </CardContent></Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="dms-page-header flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Truck className="h-6 w-6 text-primary" /> Van Database
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Your own vans, their drivers and their paperwork.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <Switch checked={showInactive} onCheckedChange={setShowInactive} />
            Show out of service
          </label>
          <Button onClick={startAdd}><Plus className="h-4 w-4 mr-1.5" /> Add Van</Button>
        </div>
      </div>

      {/* Paperwork is the whole reason a fleet list is worth reading, so the
          count of vans needing attention sits above the table, not inside it. */}
      {attention > 0 && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
          <p className="text-sm">
            <b>{attention}</b> of your {vans.filter((v) => v.is_active).length} vans in service
            {attention === 1 ? ' has' : ' have'} a document that is expired, expiring within 30 days,
            or missing a date altogether.
          </p>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
          {error}
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-12 text-center text-sm text-muted-foreground">Loading your fleet…</div>
          ) : visible.length === 0 ? (
            <div className="py-12 text-center">
              <Truck className="h-10 w-10 mx-auto text-muted-foreground mb-3" />
              <p className="font-medium">
                {vans.length === 0 ? 'No vans on your fleet yet' : 'No vans in service'}
              </p>
              <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto">
                {vans.length === 0
                  ? 'Add your first van to start loading stock onto it and reconciling it at day end.'
                  : 'Every van is out of service. Turn on “Show out of service” to see them.'}
              </p>
              {vans.length === 0 && (
                <Button className="mt-4" onClick={startAdd}>
                  <Plus className="h-4 w-4 mr-1.5" /> Add Van
                </Button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Van</TableHead>
                    <TableHead>Driver</TableHead>
                    <TableHead>Paperwork</TableHead>
                    <TableHead className="text-right">Van-days</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Edit</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((v) => {
                    const st = docState(v);
                    const days = stockDays[v.id] ?? 0;
                    return (
                      <TableRow key={v.id} className={cn(!v.is_active && 'opacity-60')}>
                        <TableCell>
                          <div className="font-medium">{v.registration_number}</div>
                          <div className="text-xs text-muted-foreground">
                            {v.make_model}
                            {v.ownership_type && v.ownership_type !== 'owned'
                              && ` · ${v.ownership_type}`}
                          </div>
                        </TableCell>
                        <TableCell>
                          {v.driver_name ? (
                            <>
                              <div className="text-sm flex items-center gap-1.5">
                                <User className="h-3 w-3 text-muted-foreground" />{v.driver_name}
                              </div>
                              {v.driver_phone && (
                                <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                                  <Phone className="h-3 w-3" />{v.driver_phone}
                                </div>
                              )}
                            </>
                          ) : (
                            <span className="text-xs text-muted-foreground">Not recorded</span>
                          )}
                        </TableCell>
                        <TableCell>
                          {st.kind === 'ok' ? (
                            <Badge variant="outline"
                              className="border-emerald-500/40 text-emerald-700 dark:text-emerald-400">
                              <ShieldCheck className="h-3 w-3 mr-1" /> All valid
                            </Badge>
                          ) : (
                            <Badge variant="outline" className={cn(
                              st.kind === 'expired' && 'border-destructive/50 text-destructive',
                              st.kind === 'soon' && 'border-amber-500/50 text-amber-700 dark:text-amber-400',
                              st.kind === 'missing' && 'border-muted-foreground/40 text-muted-foreground',
                            )}>
                              <AlertTriangle className="h-3 w-3 mr-1" />
                              {st.kind === 'expired' && `${st.label} expired ${Math.abs(st.days!)}d ago`}
                              {st.kind === 'soon' && `${st.label} due in ${st.days}d`}
                              {st.kind === 'missing' && `${st.label} date missing`}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          {days > 0 ? (
                            <Link to="/distributor-portal/van-stock"
                              className="text-sm text-primary hover:underline">
                              {days}
                            </Link>
                          ) : (
                            <span className="text-xs text-muted-foreground">never loaded</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <button onClick={() => setActive(v, !v.is_active)}
                            className="text-xs hover:underline">
                            <span className={cn('inline-flex items-center gap-1.5',
                              v.is_active ? 'text-emerald-700 dark:text-emerald-400'
                                          : 'text-muted-foreground')}>
                              <span className={cn('w-1.5 h-1.5 rounded-full',
                                v.is_active ? 'bg-emerald-500' : 'bg-muted-foreground/50')} />
                              {v.is_active ? 'In service' : 'Out of service'}
                            </span>
                          </button>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button variant="ghost" size="sm" onClick={() => startEdit(v)}>
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? `Edit ${editing.registration_number}` : 'Add a van'}</DialogTitle>
            <DialogDescription>
              {editing
                ? 'Update the driver or the paperwork dates.'
                : 'This van joins your own fleet. Only you and the company can see it.'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                The van
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Registration number *</Label>
                  <Input value={form.registration_number} placeholder="KA19MK8090"
                    onChange={(e) => setForm({ ...form, registration_number: e.target.value.toUpperCase() })} />
                </div>
                <div className="space-y-1.5">
                  <Label>Make and model *</Label>
                  <Input value={form.make_model} placeholder="Tata Ace"
                    onChange={(e) => setForm({ ...form, make_model: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label>Ownership</Label>
                  <select value={form.ownership_type}
                    onChange={(e) => setForm({ ...form, ownership_type: e.target.value })}
                    className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm">
                    <option value="owned">Owned</option>
                    <option value="rented">Rented</option>
                    <option value="leased">Leased</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label>Purchase date</Label>
                  <Input type="date" value={form.purchase_date}
                    onChange={(e) => setForm({ ...form, purchase_date: e.target.value })} />
                </div>
              </div>
            </div>

            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                The driver
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Name</Label>
                  <Input value={form.driver_name}
                    onChange={(e) => setForm({ ...form, driver_name: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label>Phone</Label>
                  <Input value={form.driver_phone}
                    onChange={(e) => setForm({ ...form, driver_phone: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label>Licence number</Label>
                  <Input value={form.driver_licence_number}
                    onChange={(e) => setForm({ ...form, driver_licence_number: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label>Licence expiry</Label>
                  <Input type="date" value={form.driver_licence_expiry}
                    onChange={(e) => setForm({ ...form, driver_licence_expiry: e.target.value })} />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label>Address</Label>
                  <Input value={form.driver_address}
                    onChange={(e) => setForm({ ...form, driver_address: e.target.value })} />
                </div>
              </div>
            </div>

            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                Paperwork expiry
              </p>
              {/* Dates, not uploads. A date is what the fleet list can warn on;
                  a scanned copy with no date tells nobody anything. */}
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label>RC expiry</Label>
                  <Input type="date" value={form.rc_expiry_date}
                    onChange={(e) => setForm({ ...form, rc_expiry_date: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label>Insurance expiry</Label>
                  <Input type="date" value={form.insurance_expiry_date}
                    onChange={(e) => setForm({ ...form, insurance_expiry_date: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label>Pollution expiry</Label>
                  <Input type="date" value={form.pollution_expiry_date}
                    onChange={(e) => setForm({ ...form, pollution_expiry_date: e.target.value })} />
                </div>
              </div>
              <p className="text-xs text-muted-foreground mt-2 flex items-start gap-1.5">
                <Calendar className="h-3 w-3 mt-0.5 shrink-0" />
                A van with any of these expired or within 30 days is flagged on the fleet list.
              </p>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
            <Button onClick={save} disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save changes' : 'Add van'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default VanDatabase;
