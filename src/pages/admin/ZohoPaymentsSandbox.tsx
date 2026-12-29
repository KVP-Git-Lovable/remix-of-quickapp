import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { FlaskConical, Loader2, Search, Trash2, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { Layout } from '@/components/Layout';
import { AdminPageHeader } from '@/components/admin/AdminPageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { formatCurrency } from '@/lib/money';
import { RefundHistory, RefundPayment } from '@/components/admin/ZohoPaymentRefunds';
import { STATUS_LABEL, type OnlinePaymentStatus } from '@/lib/zohoPayments';
import type { PaymentRefund } from '@/lib/zohoRefunds';

interface RetailerRow { id: string; name: string | null; phone: string | null }
interface TestRetailer { retailer_id: string; created_at: string; retailer: RetailerRow | null }
interface Attempt {
  id: string; retailer_id: string; reference_number: string; status: OnlinePaymentStatus;
  amount: number; currency: string; payment_method: string | null; session_expires_at: string | null; created_at: string;
}

const db = supabase as any;

async function retailersById(ids: string[]): Promise<Map<string, RetailerRow>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await db.from('retailers').select('id, name, phone').in('id', ids);
  if (error) throw error;
  return new Map((data as RetailerRow[]).map((r) => [r.id, r]));
}

/**
 * Who may see Pay Now in the retailer portal while Zoho Payments runs in its
 * Sandbox. System administrators only: the database refuses everyone else.
 */
const ZohoPaymentsSandbox = () => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    db.rpc('is_system_admin', { _user_id: user.id }).then(({ data, error }: any) => {
      if (!cancelled) setIsAdmin(!error && data === true);
    });
    return () => { cancelled = true; };
  }, [user?.id]);

  const testRetailers = useQuery({
    queryKey: ['zoho-payment-test-retailers'],
    enabled: isAdmin === true,
    queryFn: async (): Promise<TestRetailer[]> => {
      const { data, error } = await db
        .from('zoho_payment_test_retailers').select('retailer_id, created_at').order('created_at', { ascending: false });
      if (error) throw error;
      const names = await retailersById(data.map((r: any) => r.retailer_id));
      return data.map((r: any) => ({ ...r, retailer: names.get(r.retailer_id) ?? null }));
    },
  });

  const attempts = useQuery({
    queryKey: ['zoho-payment-attempts'],
    enabled: isAdmin === true,
    queryFn: async () => {
      const { data, error } = await db
        .from('zoho_payment_attempts')
        .select('id, retailer_id, reference_number, status, amount, currency, payment_method, session_expires_at, created_at')
        .order('created_at', { ascending: false }).limit(50);
      if (error) throw error;
      const names = await retailersById([...new Set((data as Attempt[]).map((a) => a.retailer_id))]);
      return (data as Attempt[]).map((a) => ({ ...a, retailer: names.get(a.retailer_id) ?? null }));
    },
  });

  // The refund history of the payments shown. Read only: a refund is made by the server function.
  const attemptIds = (attempts.data ?? []).map((a) => a.id);
  const refunds = useQuery({
    queryKey: ['zoho-payment-refunds', attemptIds],
    enabled: isAdmin === true && attemptIds.length > 0,
    queryFn: async (): Promise<Map<string, PaymentRefund[]>> => {
      const { data, error } = await db
        .from('zoho_payment_refunds')
        .select('id, attempt_id, reference_number, status, amount, currency, reason, note, source, zoho_refund_id, failure_reason, created_at')
        .in('attempt_id', attemptIds).order('created_at', { ascending: false }).limit(500);
      if (error) throw error;
      const byAttempt = new Map<string, PaymentRefund[]>();
      for (const r of data as PaymentRefund[]) byAttempt.set(r.attempt_id, [...(byAttempt.get(r.attempt_id) ?? []), r]);
      return byAttempt;
    },
  });
  const refundsChanged = () => queryClient.invalidateQueries({ queryKey: ['zoho-payment-refunds'] });

  const results = useQuery({
    queryKey: ['zoho-payment-retailer-search', term],
    enabled: isAdmin === true && term.length >= 3,
    queryFn: async (): Promise<RetailerRow[]> => {
      const { data, error } = await db
        .from('retailers').select('id, name, phone')
        .or(`name.ilike.%${term}%,phone.ilike.%${term}%`).order('name').limit(10);
      if (error) throw error;
      return data;
    },
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['zoho-payment-test-retailers'] });
  const add = useMutation({
    mutationFn: async (retailerId: string) => {
      const { error } = await db.from('zoho_payment_test_retailers').insert({ retailer_id: retailerId });
      if (error && error.code !== '23505') throw error;
    },
    onSuccess: () => { toast.success('Added to the test list'); refresh(); },
    onError: () => toast.error('Could not add this retailer'),
  });
  const remove = useMutation({
    mutationFn: async (retailerId: string) => {
      const { error } = await db.from('zoho_payment_test_retailers').delete().eq('retailer_id', retailerId);
      if (error) throw error;
    },
    onSuccess: () => { toast.success('Removed from the test list'); refresh(); },
    onError: () => toast.error('Could not remove this retailer'),
  });

  const onList = new Set((testRetailers.data ?? []).map((r) => r.retailer_id));
  const shown = (a: Attempt): OnlinePaymentStatus =>
    (a.status === 'created' || a.status === 'pending') && a.session_expires_at && new Date(a.session_expires_at) <= new Date()
      ? 'expired' : a.status;

  return (
    <Layout>
      <div className="mx-auto max-w-4xl space-y-4 p-4">
        <AdminPageHeader
          title="Zoho Payments (Sandbox)"
          subtitle="Test payments in the retailer portal. No real money, orders, invoices or Tally entries."
        />

        {isAdmin === null ? (
          <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        ) : !isAdmin ? (
          <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">
            Only system administrators can manage test payments.
          </CardContent></Card>
        ) : (
          <>
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base"><FlaskConical size={16} /> Test retailers</CardTitle>
                <CardDescription>Every retailer now sees Pay Now in the cart. This list no longer decides who does.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <form
                  className="flex gap-2"
                  onSubmit={(e) => { e.preventDefault(); setTerm(search.replace(/[^\p{L}\p{N} +]/gu, '').trim()); }}
                >
                  <Input
                    value={search} onChange={(e) => setSearch(e.target.value)}
                    placeholder="Retailer name or phone number" aria-label="Find a retailer" className="h-9"
                  />
                  <Button type="submit" variant="outline" className="h-9 gap-1.5" disabled={search.trim().length < 3}>
                    <Search size={14} /> Find
                  </Button>
                </form>

                {term.length >= 3 && (
                  <div className="rounded-xl border border-border/60">
                    {results.isLoading ? (
                      <p className="p-3 text-xs text-muted-foreground">Searching…</p>
                    ) : results.isError ? (
                      <p className="p-3 text-xs text-destructive">The search failed. Please try again.</p>
                    ) : (results.data ?? []).length === 0 ? (
                      <p className="p-3 text-xs text-muted-foreground">No retailer found for "{term}".</p>
                    ) : (
                      (results.data ?? []).map((r) => (
                        <div key={r.id} className="flex items-center justify-between gap-2 border-b border-border/40 px-3 py-2 last:border-b-0">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium">{r.name || 'Unnamed retailer'}</p>
                            <p className="text-xs text-muted-foreground">{r.phone || 'No phone number'}</p>
                          </div>
                          {onList.has(r.id) ? (
                            <Badge variant="secondary">On the list</Badge>
                          ) : (
                            <Button size="sm" className="h-8 gap-1.5" disabled={add.isPending || !r.phone} onClick={() => add.mutate(r.id)}>
                              <UserPlus size={14} /> Add
                            </Button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}

                {testRetailers.isLoading ? (
                  <p className="text-xs text-muted-foreground">Loading…</p>
                ) : testRetailers.isError ? (
                  <p className="text-xs text-destructive">The test list could not be loaded.</p>
                ) : (testRetailers.data ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No test retailers listed. Every retailer sees Pay Now regardless.</p>
                ) : (
                  <ul className="divide-y divide-border/50 rounded-xl border border-border/60">
                    {(testRetailers.data ?? []).map((r) => (
                      <li key={r.retailer_id} className="flex items-center justify-between gap-2 px-3 py-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{r.retailer?.name || 'Retailer not found'}</p>
                          <p className="text-xs text-muted-foreground">
                            {r.retailer?.phone || '—'} · added {format(new Date(r.created_at), 'd MMM yyyy')}
                          </p>
                        </div>
                        <Button
                          variant="ghost" size="icon" className="h-8 w-8 text-destructive"
                          aria-label={`Remove ${r.retailer?.name || 'retailer'} from the test list`}
                          disabled={remove.isPending} onClick={() => remove.mutate(r.retailer_id)}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Test payments</CardTitle>
                <CardDescription>
                  The last 50 Pay Now attempts. They are kept apart from orders and collections. A paid one can be refunded
                  through Zoho's Sandbox, in full or in part.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {attempts.isLoading ? (
                  <p className="text-xs text-muted-foreground">Loading…</p>
                ) : attempts.isError ? (
                  <p className="text-xs text-destructive">The payments could not be loaded.</p>
                ) : refunds.isError ? (
                  <p className="text-xs text-destructive">The refunds could not be loaded, so no refund is offered. Please reload this page.</p>
                ) : (attempts.data ?? []).length === 0 ? (
                  <p className="text-sm text-muted-foreground">No test payments yet.</p>
                ) : (
                  <ul className="divide-y divide-border/50 rounded-xl border border-border/60">
                    {(attempts.data ?? []).map((a) => {
                      const ofPayment = refunds.data?.get(a.id) ?? [];
                      return (
                        <li key={a.id} className="px-3 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium">
                                {formatCurrency(Number(a.amount), a.currency)} · {a.retailer?.name || 'Retailer not found'}
                              </p>
                              <p className="truncate text-xs text-muted-foreground">
                                {format(new Date(a.created_at), 'd MMM yyyy, h:mm a')} · {a.reference_number}
                                {a.payment_method ? ` · ${a.payment_method}` : ''}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {/* Offered once the refunds of this payment are known, so the amount left is right. */}
                              {a.status === 'succeeded' && refunds.isSuccess && (
                                <RefundPayment
                                  payment={{
                                    id: a.id, amount: Number(a.amount), currency: a.currency, reference_number: a.reference_number,
                                    retailerName: a.retailer?.name || 'Retailer not found',
                                  }}
                                  refunds={ofPayment} onChanged={refundsChanged}
                                />
                              )}
                              <Badge variant={shown(a) === 'succeeded' ? 'default' : 'secondary'}>{STATUS_LABEL[shown(a)]}</Badge>
                            </div>
                          </div>
                          <RefundHistory refunds={ofPayment} onChanged={refundsChanged} />
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </Layout>
  );
};

export default ZohoPaymentsSandbox;
