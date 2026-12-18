import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Search, Gift, Tag, Percent, Clock, Sparkles, Package } from 'lucide-react';
import { format } from 'date-fns';
import { useNavigate } from 'react-router-dom';
import { offerText, schemeTypeLabel, minOrderValue } from '@/lib/schemes/schemeText';

interface Scheme {
  id: string;
  name: string;
  description: string | null;
  scheme_type: string;
  discount_percentage: number | null;
  discount_amount: number | null;
  min_order_value: number | null;
  buy_quantity: number | null;
  free_quantity: number | null;
  start_date: string | null;
  end_date: string | null;
  is_active: boolean | null;
  applies_to?: string | null;
  product_name?: string;
  category_name?: string;
}

const PrimarySchemesView = () => {
  const navigate = useNavigate();
  const [schemes, setSchemes] = useState<Scheme[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  /** Which side of the trade is being looked at. */
  const [level, setLevel] = useState<'primary' | 'secondary'>('primary');

  useEffect(() => {
    loadSchemes();
  }, []);

  const loadSchemes = async () => {
    try {
      const today = new Date().toISOString().split('T')[0];
      const distributorId = localStorage.getItem('distributor_id');

      const { data: all } = await supabase
        .from('product_schemes')
        .select('*')
        .eq('is_active', true)
        .order('priority', { ascending: true });

      /* The date window is applied here rather than in the query, because
         `.gte('end_date', today)` drops every NULL and a scheme with no end
         date never expires -- an evergreen offer was invisible. A missing
         date means "open at that end" in both directions. */
      const inWindow = (x: any) =>
        (!x.end_date || x.end_date >= today) &&
        (!x.start_date || x.start_date <= today);

      /* A targeted scheme is only this distributor's if it names them.
         The page used to list every active scheme in the company, so a
         distributor saw -- and could quote -- offers meant for someone
         else's territory. */
      let data = (all ?? []).filter(inWindow);
      if (data.length > 0) {
        const targeted = data.filter((x: any) => x.applicability_type === 'targeted');
        if (targeted.length > 0 && distributorId) {
          const { data: rules } = await supabase
            .from('scheme_applicability')
            .select('scheme_id, applicability_level, entity_id')
            .in('scheme_id', targeted.map((x: any) => x.id));
          const mine = new Set(
            ((rules as any[]) || [])
              .filter((r) => r.applicability_level === 'distributor'
                          && r.entity_id === distributorId)
              .map((r) => r.scheme_id));
          data = data.filter((x: any) =>
            x.applicability_type !== 'targeted' || mine.has(x.id));
        } else if (targeted.length > 0) {
          // No distributor in context: show only the open ones rather than
          // leaking the targeted list.
          data = data.filter((x: any) => x.applicability_type !== 'targeted');
        }
      }

      if (data?.length) {
        // Get product names
        const productIds = data.filter(s => s.product_id).map(s => s.product_id!);
        const { data: products } = productIds.length > 0
          ? await supabase.from('products').select('id, name').in('id', productIds)
          : { data: [] };
        const productMap = new Map((products || []).map(p => [p.id, p.name] as [string, string]));

        // Get category names
        const catIds = data.filter(s => s.category_id).map(s => s.category_id!);
        const { data: cats } = catIds.length > 0
          ? await supabase.from('product_categories').select('id, name').in('id', catIds)
          : { data: [] };
        const catMap = new Map((cats || []).map(c => [c.id, c.name] as [string, string]));

        setSchemes(data.map(s => ({
          ...s,
          product_name: s.product_id ? productMap.get(s.product_id) : undefined,
          category_name: s.category_id ? catMap.get(s.category_id) : undefined,
        })));
      }
    } catch (error) {
      console.error('Error loading schemes:', error);
    } finally {
      setLoading(false);
    }
  };

  const getSchemeIcon = (type: string) => {
    switch (type) {
      case 'discount': return <Percent className="w-5 h-5" />;
      case 'buy_get': return <Gift className="w-5 h-5" />;
      default: return <Tag className="w-5 h-5" />;
    }
  };

  const getSchemeColor = (type: string) => {
    switch (type) {
      case 'discount': return 'bg-emerald-500/10 text-emerald-600 border-emerald-200';
      case 'buy_get': return 'bg-purple-500/10 text-purple-600 border-purple-200';
      case 'bundle': return 'bg-blue-500/10 text-blue-600 border-blue-200';
      default: return 'bg-orange-500/10 text-orange-600 border-orange-200';
    }
  };

  const getDaysLeft = (endDate: string | null) => {
    if (!endDate) return 999;
    return Math.ceil((new Date(endDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24));
  };

  /* Wording comes from the shared module so this screen says exactly what
     Scheme Management says. The local version handled only 'discount' and
     'buy_get' -- neither is a real scheme_type -- so every scheme fell through
     to `.replace('_', ' ')`, which swaps only the FIRST underscore and printed
     "buy x_get_y_free" to distributors. */
  const getSchemeDetails = (s: Scheme) => offerText(s);

  const filtered = schemes.filter(s =>
    s.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    s.description?.toLowerCase().includes(searchQuery.toLowerCase())
  ).filter((s) => {
    const a = s.applies_to ?? 'both';
    return a === 'both' || a === level;
  });

  const countFor = (lv: 'primary' | 'secondary') =>
    schemes.filter((s) => {
      const a = s.applies_to ?? 'both';
      return a === 'both' || a === lv;
    }).length;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="dms-page-header">
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
          <Sparkles className="w-6 h-6 text-purple-600" />
          Active Schemes
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          {level === 'primary'
            ? 'What you earn when you buy from the company'
            : 'What your retailers earn when they buy from you'}
        </p>
      </div>

      {/* The two sides of the trade. A scheme set to "both" appears under
          each, because it genuinely applies to each. */}
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 max-w-md">
        {([
          { v: 'primary' as const, t: 'Primary' },
          { v: 'secondary' as const, t: 'Secondary' },
        ]).map((o) => (
          <button
            key={o.v}
            type="button"
            onClick={() => setLevel(o.v)}
            className={
              'rounded-md py-1.5 text-sm font-medium transition-colors ' +
              (level === o.v
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground')
            }
          >
            {o.t}
            <span className="ml-1.5 text-xs text-muted-foreground tabular-nums">
              {countFor(o.v)}
            </span>
          </button>
        ))}
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <Input
          placeholder="Search schemes..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pl-10"
        />
      </div>

      {filtered.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center">
            <Tag className="w-12 h-12 text-muted-foreground mx-auto mb-3" />
            <h3 className="font-medium mb-1">
              No {level} schemes running
            </h3>
            <p className="text-sm text-muted-foreground">
              {level === 'primary'
                ? 'Nothing is listed on what you buy from the company right now.'
                : 'Nothing is listed on what your retailers buy from you right now.'}
            </p>
            {/* This list is now everything that applies to this
                distributor, so an empty list really does mean none are
                running — either nothing is active, or what is active is
                targeted at other distributors. */}
            <p className="mt-2 text-xs text-muted-foreground max-w-md mx-auto">
              This list shows every scheme that applies to you, so nothing is being
              hidden. An offer you are expecting may have ended, or may be targeted at
              other distributors — ask your company contact.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {filtered.map(scheme => {
            const daysLeft = getDaysLeft(scheme.end_date);
            const isUrgent = daysLeft <= 3;

            return (
              <Card key={scheme.id}
                onClick={() => navigate(`/distributor-portal/schemes/${scheme.id}`)}
                className="overflow-hidden cursor-pointer transition-colors hover:border-primary/50 hover:bg-muted/30">
                <CardContent className="p-4">
                  <div className="flex gap-3">
                    <div className={`p-3 rounded-xl ${getSchemeColor(scheme.scheme_type)} flex-shrink-0`}>
                      {getSchemeIcon(scheme.scheme_type)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-semibold text-foreground hover:text-primary">
                          {scheme.name}
                        </h3>
                        {scheme.end_date && (
                          <Badge variant={isUrgent ? "destructive" : "outline"} className="text-xs flex-shrink-0">
                            <Clock className="w-3 h-3 mr-1" />
                            {daysLeft}d left
                          </Badge>
                        )}
                      </div>
                      
                      {scheme.description && (
                        <p className="text-sm text-muted-foreground mt-1">{scheme.description}</p>
                      )}

                      <div className="flex flex-wrap gap-2 mt-2">
                        <Badge className={getSchemeColor(scheme.scheme_type)}>
                          {getSchemeDetails(scheme)}
                        </Badge>
                        <Badge variant="secondary" className="text-xs">
                          {schemeTypeLabel(scheme.scheme_type)}
                        </Badge>
                        {minOrderValue(scheme) !== null && (
                          <Badge variant="outline" className="text-xs">
                            Min ₹{minOrderValue(scheme)!.toLocaleString('en-IN')}
                          </Badge>
                        )}
                        {scheme.product_name && (
                          <Badge variant="secondary" className="text-xs">
                            <Package className="w-3 h-3 mr-1" />
                            {scheme.product_name}
                          </Badge>
                        )}
                        {scheme.category_name && (
                          <Badge variant="secondary" className="text-xs">{scheme.category_name}</Badge>
                        )}
                      </div>

                      {scheme.start_date && scheme.end_date && (
                        <p className="text-xs text-muted-foreground mt-2">
                          Valid: {format(new Date(scheme.start_date), 'dd MMM')} — {format(new Date(scheme.end_date), 'dd MMM yyyy')}
                        </p>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default PrimarySchemesView;
