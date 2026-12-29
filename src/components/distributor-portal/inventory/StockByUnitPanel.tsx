/**
 * Stock read three ways: by unit family, by brand, by SKU.
 *
 * A distributor holding powder in KG, juice in litres and pipe in metres has
 * no single stock figure, and inventing one by adding the numbers produces a
 * total that means nothing. So quantities are only ever summed inside a unit
 * family, and each family carries its own unit on the face of it.
 *
 * Everything here reads base units from the database and divides by the
 * family's display factor at the last moment. Nothing is converted in this
 * file, and no pack size is assumed: a box of one product is not a box of
 * another, so the factor is read per product from product_uom_mapping.
 */
import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import { AlertTriangle, Scale } from 'lucide-react';

type CategoryRow = {
  category: string; display_unit: string; decimals: number; skus: number;
  on_hand: number; reserved: number; available: number;
  damaged: number; expired: number; on_van: number; has_unknown_unit: boolean;
};
type BrandRow = {
  brand: string; category: string; display_unit: string; decimals: number;
  skus: number; on_hand: number; available: number; damaged: number; expired: number;
};
type UnknownRow = { unit: string; skus: number; products: string };

/** Trailing zeros make a stock figure harder to read, not more precise. */
const fmt = (n: number | null | undefined, dp = 2) => {
  const v = Number(n ?? 0);
  return v.toLocaleString('en-IN', { maximumFractionDigits: dp });
};

const CATEGORY_HINT: Record<string, string> = {
  Weight: 'Powders, grains, anything sold by mass',
  Volume: 'Juices, oils, anything sold by liquid measure',
  Length: 'Pipe, cable, anything sold by running length',
  Quantity: 'Counted goods: pieces, bottles, packets',
  Packaging: 'Rolls, sheets and wraps',
};

export default function StockByUnitPanel({
  distributorId,
  warehouseId,
}: {
  distributorId: string;
  warehouseId?: string | null;
}) {
  const [loading, setLoading] = useState(true);
  const [cats, setCats] = useState<CategoryRow[]>([]);
  const [brands, setBrands] = useState<BrandRow[]>([]);
  const [unknown, setUnknown] = useState<UnknownRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!distributorId) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      const args = { p_distributor_id: distributorId, p_warehouse_id: warehouseId || null };
      const [c, b, u] = await Promise.all([
        supabase.rpc('distributor_stock_by_category', args),
        supabase.rpc('distributor_stock_by_brand', args),
        supabase.rpc('distributor_stock_unknown_units', args),
      ]);
      if (cancelled) return;
      const firstError = c.error || b.error || u.error;
      if (firstError) setError(firstError.message);
      setCats((c.data as CategoryRow[]) || []);
      setBrands((b.data as BrandRow[]) || []);
      setUnknown((u.data as UnknownRow[]) || []);
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [distributorId, warehouseId]);

  /* Brands grouped so one brand reads as one block even when it spans two
     unit families -- which happens: the same brand can have a 50 G piece pack
     and a 30 G weighed pack. */
  const brandGroups = useMemo(() => {
    const m = new Map<string, BrandRow[]>();
    brands.forEach(r => { (m.get(r.brand) ?? m.set(r.brand, []).get(r.brand)!).push(r); });
    return Array.from(m.entries());
  }, [brands]);


  const skuCount = useMemo(() => cats.reduce((n, c) => n + Number(c.skus || 0), 0), [cats]);

  const brandsAreEmpty = brandGroups.length === 1 && brandGroups[0][0] === '(no brand set)';

  if (loading) {
    return (
      <Card className="p-4 space-y-3">
        <Skeleton className="h-5 w-40" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-24" />)}
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-4 min-w-0 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Scale className="h-4 w-4 text-muted-foreground" />
            Stock by unit
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Totalled inside each unit family. Different units are never added
            together. Product-by-product figures are in the table below.
          </p>
        </div>
        <Badge variant="outline" className="text-xs">
          {skuCount} SKU{skuCount === 1 ? '' : 's'}
        </Badge>
      </div>

      {error && (
        <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700
                        dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          Could not load the unit breakdown: {error}
        </div>
      )}

      {unknown.length > 0 && (
        <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2
                        dark:border-amber-900 dark:bg-amber-950">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-800 dark:text-amber-200">
              <span className="font-medium">
                {unknown.reduce((s, r) => s + r.skus, 0)} item(s) carry a unit this system does not
                recognise
              </span>
              {' — '}
              {unknown.map(r => `"${r.unit}"`).join(', ')}. They are listed but deliberately left out
              of every total, because guessing what they convert to is how stock figures go wrong.
            </div>
          </div>
        </div>
      )}

      <Tabs defaultValue="category">
        <TabsList className="mb-3">
          <TabsTrigger value="category" className="text-xs">By unit</TabsTrigger>
          <TabsTrigger value="brand" className="text-xs">By brand</TabsTrigger>
        </TabsList>

        {/* ---------------------------------------------------------------- */}
        <TabsContent value="category" className="mt-0">
          {cats.length === 0 ? (
            <Empty>No stock held in this warehouse.</Empty>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {cats.map(c => (
                <div key={c.category}
                     className="rounded-lg border bg-card p-3 flex flex-col gap-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium">{c.category}</div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {CATEGORY_HINT[c.category] || 'Configured unit family'}
                      </div>
                    </div>
                    <Badge variant="secondary" className="text-[10px] shrink-0">
                      {c.skus} SKU{c.skus === 1 ? '' : 's'}
                    </Badge>
                  </div>

                  <div className="flex items-baseline gap-1.5">
                    <span className="text-2xl font-semibold tabular-nums">
                      {fmt(c.available, c.decimals)}
                    </span>
                    <span className="text-xs text-muted-foreground">{c.display_unit}</span>
                    <span className="text-[11px] text-muted-foreground ml-1">available</span>
                  </div>

                  {/* The states only mean something against the physical total,
                      so the total is shown beside them rather than implied. */}
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] pt-1 border-t">
                    <State label="On hand" value={fmt(c.on_hand, c.decimals)} />
                    <State label="Reserved" value={fmt(c.reserved, c.decimals)} />
                    <State label="Damaged" value={fmt(c.damaged, c.decimals)}
                           tone={c.damaged > 0 ? 'text-red-600' : undefined} />
                    <State label="Expired" value={fmt(c.expired, c.decimals)}
                           tone={c.expired > 0 ? 'text-orange-600' : undefined} />
                    {c.on_van > 0 && <State label="On vans" value={fmt(c.on_van, c.decimals)} />}
                  </div>
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        {/* ---------------------------------------------------------------- */}
        <TabsContent value="brand" className="mt-0 min-w-0">
          {brandsAreEmpty ? (
            <Empty>
              No brand is set on any product in stock, so there is nothing to group by yet.
              Fill in the Brand field on the product master and this view fills itself in.
            </Empty>
          ) : (
            <div className="overflow-x-auto max-w-full">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <Th className="text-left">Brand</Th>
                    <Th className="text-left">Unit family</Th>
                    <Th>SKUs</Th>
                    <Th>On hand</Th>
                    <Th>Available</Th>
                    <Th>Damaged</Th>
                    <Th>Expired</Th>
                  </tr>
                </thead>
                <tbody>
                  {brandGroups.map(([brand, rows]) =>
                    rows.map((r, i) => (
                      <tr key={`${brand}-${r.category}`} className="border-b last:border-0">
                        <td className="py-2 pr-3 font-medium">{i === 0 ? brand : ''}</td>
                        <td className="py-2 pr-3 text-muted-foreground">{r.category}</td>
                        <Td>{r.skus}</Td>
                        <Td>{fmt(r.on_hand, r.decimals)} <U>{r.display_unit}</U></Td>
                        <Td>{fmt(r.available, r.decimals)} <U>{r.display_unit}</U></Td>
                        <Td tone={r.damaged > 0 ? 'text-red-600' : undefined}>
                          {fmt(r.damaged, r.decimals)}
                        </Td>
                        <Td tone={r.expired > 0 ? 'text-orange-600' : undefined}>
                          {fmt(r.expired, r.decimals)}
                        </Td>
                      </tr>
                    )))}
                </tbody>
              </table>
            </div>
          )}
        </TabsContent>

        {/* ---------------------------------------------------------------- */}
      </Tabs>
    </Card>
  );
}

/* -- small presentational helpers -------------------------------------- */
const Th = ({ children, className = '' }: any) => (
  <th className={`py-1.5 pr-3 font-medium ${className || 'text-right'}`}>{children}</th>
);
const Td = ({ children, tone }: any) => (
  <td className={`py-2 pr-3 text-right tabular-nums whitespace-nowrap ${tone || ''}`}>{children}</td>
);
const U = ({ children }: any) => (
  <span className="text-[11px] text-muted-foreground">{children}</span>
);
const State = ({ label, value, tone }: any) => (
  <div className="flex justify-between gap-2">
    <span className="text-muted-foreground">{label}</span>
    <span className={`tabular-nums ${tone || ''}`}>{value}</span>
  </div>
);
const Empty = ({ children }: any) => (
  <div className="rounded-md border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
    {children}
  </div>
);
