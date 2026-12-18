import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { ArrowLeft, Sparkles, Clock } from 'lucide-react';
import SchemeInsights from '@/components/schemes/SchemeInsights';
import { offerText, schemeTypeLabel, minOrderValue } from '@/lib/schemes/schemeText';

/**
 * One scheme, for the distributor earning it.
 *
 * The same <SchemeInsights> the company sees in Scheme Management, so any
 * analytics added there shows up here too. The RPCs are SECURITY INVOKER, so
 * the figures are computed through this distributor's own RLS -- their shops,
 * their orders -- without a distributor filter having to be passed in.
 */

interface Scheme {
  id: string;
  name: string;
  description: string | null;
  scheme_type: string;
  applies_to: string | null;
  is_active: boolean | null;
  start_date: string | null;
  end_date: string | null;
  buy_quantity: number | null;
  buy_quantity_unit: string | null;
  free_quantity: number | null;
  discount_percentage: number | null;
  discount_amount: number | null;
  min_order_value: number | null;
}

const SchemeDetail = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [scheme, setScheme] = useState<Scheme | null>(null);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    if (!id) return;
    (async () => {
      const { data } = await supabase
        .from('product_schemes')
        .select('id, name, description, scheme_type, applies_to, is_active, start_date, end_date, buy_quantity, buy_quantity_unit, free_quantity, discount_percentage, discount_amount, min_order_value')
        .eq('id', id)
        .maybeSingle();
      /* RLS decides this: a scheme targeted at another distributor simply is
         not here, and that is the correct answer rather than an error. */
      if (!data) { setNotFound(true); return; }
      setScheme(data as Scheme);
    })();
  }, [id]);

  const daysLeft = scheme?.end_date
    ? Math.ceil((new Date(scheme.end_date).getTime() - Date.now()) / 86400000)
    : null;

  if (notFound) {
    return (
      <Card><CardContent className="py-12 text-center">
        <p className="font-medium">This scheme is not available to you</p>
        <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto">
          It may have ended, or it may be targeted at other distributors.
        </p>
        <Button variant="outline" className="mt-4"
          onClick={() => navigate('/distributor-portal/schemes')}>
          Back to schemes
        </Button>
      </CardContent></Card>
    );
  }

  if (!id) return null;

  const min = scheme ? minOrderValue(scheme) : null;

  return (
    <div className="pb-12">
      <div className="flex items-start gap-3">
        <Button variant="ghost" size="icon"
          onClick={() => navigate('/distributor-portal/schemes')}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <SchemeInsights
            schemeId={id}
            audience="distributor"
            heading={
              <>
                <h1 className="text-2xl font-bold leading-tight flex items-center gap-2 flex-wrap">
                  <Sparkles className="h-5 w-5 text-purple-600 shrink-0" />
                  {scheme?.name || 'Scheme'}
                  {daysLeft !== null && (
                    <Badge variant={daysLeft <= 3 ? 'destructive' : 'outline'}>
                      <Clock className="w-3 h-3 mr-1" />{daysLeft}d left
                    </Badge>
                  )}
                </h1>
                {scheme && (
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <Badge variant="secondary">{schemeTypeLabel(scheme.scheme_type)}</Badge>
                    <Badge variant="outline">{offerText(scheme)}</Badge>
                    {min !== null && (
                      <Badge variant="outline">Min ₹{min.toLocaleString('en-IN')}</Badge>
                    )}
                  </div>
                )}
                {scheme?.description && (
                  <p className="text-sm text-muted-foreground mt-2">{scheme.description}</p>
                )}
              </>
            }
          />
        </div>
      </div>
    </div>
  );
};

export default SchemeDetail;
