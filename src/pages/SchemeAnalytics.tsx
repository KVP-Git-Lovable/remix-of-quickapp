import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Layout } from '@/components/Layout';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ArrowLeft, Sparkles } from 'lucide-react';
import SchemeInsights from '@/components/schemes/SchemeInsights';

/**
 * Scheme analytics for the company.
 *
 * The analysis itself lives in <SchemeInsights>, which the distributor portal
 * renders too, so a measurement added there reaches both audiences instead of
 * only this page. All that is left here is the page chrome.
 */
export default function SchemeAnalytics() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [name, setName] = useState<string>('');
  const [meta, setMeta] = useState<{ status: string; applies_to: string } | null>(null);

  /* The heading needs the scheme's name before the insights have loaded,
     otherwise the page shows a bare "Scheme" for a second on every open. */
  useEffect(() => {
    if (!id) return;
    (async () => {
      const { data } = await supabase
        .from('product_schemes')
        .select('name, is_active, applies_to')
        .eq('id', id)
        .maybeSingle();
      if (data) {
        setName((data as any).name ?? '');
        setMeta({
          status: (data as any).is_active ? 'Active' : 'Inactive',
          applies_to: (data as any).applies_to ?? 'both',
        });
      }
    })();
  }, [id]);

  if (!id) return null;

  return (
    <Layout>
      <div className="w-full px-4 sm:px-6 py-6 pb-24">
        <div className="flex items-start gap-3 mb-1">
          <Button variant="ghost" size="icon" onClick={() => navigate('/scheme-management')}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <SchemeInsights
              schemeId={id}
              audience="company"
              heading={
                <h1 className="text-2xl font-bold leading-tight flex items-center gap-2 flex-wrap">
                  <Sparkles className="h-5 w-5 text-purple-600 shrink-0" />
                  {name || 'Scheme'}
                  {meta && (
                    <>
                      <Badge variant="outline">{meta.status}</Badge>
                      <Badge variant="secondary">{meta.applies_to} level</Badge>
                    </>
                  )}
                </h1>
              }
            />
          </div>
        </div>
      </div>
    </Layout>
  );
}
