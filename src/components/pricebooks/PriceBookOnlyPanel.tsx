import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, ChevronDown, ListChecks, Lock } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useAdminAccess } from '@/hooks/useAdminAccess';
import { formatCurrency } from '@/lib/money';
import { readinessProblems, type PriceBookReadiness } from '@/lib/priceBookReadiness';

const STRICT = 'price_book_only_ordering';
const AUTO = 'auto_standard_price_book';

/** A row of findings that opens to show the names behind the number. */
function Finding({ bad, title, items }: { bad: boolean; title: string; items: string[] }) {
  const Icon = bad ? AlertTriangle : CheckCircle2;
  const head = (
    <span className="flex min-w-0 items-start gap-2">
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${bad ? 'text-amber-600' : 'text-emerald-600'}`} />
      <span>{title}</span>
    </span>
  );
  if (items.length === 0) return <div className="px-3 py-2 text-sm">{head}</div>;
  return (
    <details className="group px-3 py-2 text-sm">
      <summary className="flex cursor-pointer list-none items-start justify-between gap-2">
        {head}
        <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto pl-6 text-muted-foreground">
        {items.map((t, i) => <li key={i}>{t}</li>)}
      </ul>
    </details>
  );
}

/**
 * The switch that makes the price book the only source of products and prices,
 * with what it would change for customers shown before it is turned on.
 */
export function PriceBookOnlyPanel() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { hasAdminAccess } = useAdminAccess();
  const [confirming, setConfirming] = useState(false);

  const { data: flags } = useQuery({
    queryKey: ['feature-flag', STRICT, AUTO],
    queryFn: async () => {
      const { data, error } = await supabase.from('feature_flags')
        .select('feature_key, is_enabled').in('feature_key', [STRICT, AUTO]);
      if (error) throw error;
      return Object.fromEntries((data ?? []).map((f) => [f.feature_key, !!f.is_enabled]));
    },
  });

  const { data: check, isLoading, error } = useQuery({
    queryKey: ['price-book-readiness'],
    queryFn: async () => {
      const { data, error: e } = await (supabase as any).rpc('price_book_readiness');
      if (e) throw e;
      return data as PriceBookReadiness;
    },
  });

  const setFlag = useMutation({
    mutationFn: async ({ key, on }: { key: string; on: boolean }) => {
      // Rows this login may not change come back empty rather than as an error.
      const { data, error: e } = await supabase.from('feature_flags')
        .update({ is_enabled: on }).eq('feature_key', key).select('id');
      if (e) throw e;
      if (!data?.length) throw new Error('You do not have permission to change this setting');
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['feature-flag'] });
      qc.invalidateQueries({ queryKey: ['feature-flags'] });
      qc.invalidateQueries({ queryKey: ['price-book-readiness'] });
      qc.invalidateQueries({ queryKey: ['order-catalogue'] });
      toast.success('Setting saved');
    },
    onError: (e: any) => toast.error(e?.message ?? 'Could not change this setting'),
  });

  if (!flags || !(STRICT in flags)) return null;
  const strict = flags[STRICT];
  const problems = check ? readinessProblems(check) : null;

  return (
    <Card className="mb-6 border-primary/30">
      <CardContent className="space-y-4 p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <ListChecks className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Label htmlFor="price-book-only" className="text-base font-semibold">
                  Sell only from price books
                </Label>
                <Badge variant={strict ? 'default' : 'secondary'}>{strict ? 'On' : 'Off'}</Badge>
                {!hasAdminAccess && (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Lock className="h-3 w-3" /> Read-only
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                When on, customers see and order only the products in their price book, at the price in
                that book. The product master is never used for a price. Old orders do not change.
              </p>
            </div>
          </div>
          <Switch
            id="price-book-only"
            checked={strict}
            disabled={!hasAdminAccess || setFlag.isPending || (!strict && !check)}
            onCheckedChange={(on) => (on ? setConfirming(true) : setFlag.mutate({ key: STRICT, on }))}
          />
        </div>

        <div className="flex items-start justify-between gap-4 border-t pt-4">
          <div className="min-w-0 pl-8">
            <Label htmlFor="auto-standard-book" className="text-sm font-medium">
              Add complete products to the Standard Price Book
            </Label>
            <p className="mt-0.5 text-xs text-muted-foreground">
              A product is added once it has a name, SKU, category, unit, GST and price. Prices you edit
              in the book are never overwritten.
            </p>
            {check?.standard_book && (
              <Button variant="link" className="h-auto p-0 text-xs"
                onClick={() => navigate(`/admin/price-books/${check.standard_book!.id}`)}>
                Open {check.standard_book.name} ({check.standard_book.products} products)
              </Button>
            )}
          </div>
          <Switch
            id="auto-standard-book"
            checked={!!flags[AUTO]}
            disabled={!hasAdminAccess || setFlag.isPending}
            onCheckedChange={(on) => setFlag.mutate({ key: AUTO, on })}
          />
        </div>

        <div className="border-t pt-4">
          <p className="mb-2 text-sm font-medium">
            {strict ? 'What customers get now' : 'What customers would get if this were on'}
          </p>
          {isLoading && <p className="text-sm text-muted-foreground">Checking every customer…</p>}
          {error && <p className="text-sm text-destructive">{(error as any)?.message ?? 'The check could not run'}</p>}
          {check && problems && (
            <div className="divide-y rounded-lg border">
              <Finding bad={problems.shopsBlocked > 0}
                title={problems.shopsBlocked > 0
                  ? `${problems.shopsBlocked} of ${check.shops_total} shops ${strict ? 'have' : 'would have'} nothing to order`
                  : `All ${check.shops_total} shops have products to order`}
                items={check.shops_by_book.map((g) =>
                  `${g.customers} shops: ${g.book ?? 'no price book'}${g.book ? ` (${g.products} products)` : ''}`)} />
              <Finding bad={problems.distributorsBlocked.length > 0}
                title={problems.distributorsBlocked.length > 0
                  ? `${problems.distributorsBlocked.length} of ${check.distributors.length} distributors ${strict ? 'have' : 'would have'} nothing to order`
                  : `All ${check.distributors.length} distributors have products to order`}
                items={check.distributors.map((d) =>
                  `${d.name}: ${d.book ?? 'no price book'}${d.book ? ` (${d.products} products${d.inactive ? `, ${d.inactive} inactive` : ''})` : ''}`)} />
              <Finding bad={check.incomplete.length > 0}
                title={check.incomplete.length > 0
                  ? `${check.incomplete.length} active products have missing details`
                  : 'Every active product has complete details'}
                items={check.incomplete.map((p) => `${p.name}: no ${p.missing.join(', ')}`)} />
              <Finding bad={check.not_in_any_book.length > 0}
                title={check.not_in_any_book.length > 0
                  ? `${check.not_in_any_book.length} complete products are in no active price book`
                  : 'Every complete product is in a price book'}
                items={check.not_in_any_book.map((p) => p.name)} />
              <Finding bad={check.price_difference_count > 0}
                title={check.price_difference_count > 0
                  ? `${check.price_difference_count} book prices differ from the product master`
                  : 'Book prices match the product master'}
                items={check.price_differences.map((d) =>
                  `${d.product} in ${d.book}: book ${formatCurrency(d.book_price)}, master ${formatCurrency(d.master_price)}`)} />
            </div>
          )}
        </div>
      </CardContent>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sell only from price books?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  This applies at once to the sales app, shop portal, distributor portal, WhatsApp and
                  voice orders. You can switch it off again at any time.
                </p>
                {problems && (problems.shopsBlocked > 0 || problems.distributorsBlocked.length > 0) && (
                  <p className="font-medium text-destructive">
                    {[
                      problems.shopsBlocked > 0 && `${problems.shopsBlocked} shops`,
                      problems.distributorsBlocked.length > 0 && `${problems.distributorsBlocked.length} distributors`,
                    ].filter(Boolean).join(' and ')} will not be able to order anything
                    {problems.distributorsBlocked.length > 0
                      ? `: ${problems.distributorsBlocked.slice(0, 5).join(', ')}${problems.distributorsBlocked.length > 5 ? '…' : ''}`
                      : ''}.
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep off</AlertDialogCancel>
            <AlertDialogAction onClick={() => setFlag.mutate({ key: STRICT, on: true })}>Turn on</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
