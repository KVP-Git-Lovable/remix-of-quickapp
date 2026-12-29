import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { History, ArrowRight, TrendingDown } from 'lucide-react';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import { changesOf, summarise, type AuditRow } from '@/lib/schemes/schemeHistory';

/**
 * What has been changed on this scheme, and when.
 *
 * Rendered inside <SchemeInsights>, so it appears in Scheme Management and in
 * the distributor portal by construction rather than by being ported twice.
 *
 * Reads product_scheme_audit directly: its policy is an EXISTS against
 * product_schemes evaluated as the caller, so a distributor sees the history
 * of exactly the schemes they can see and nothing else.
 */

interface Props {
  schemeId: string;
  /** The company may see who made a change; a distributor may not. */
  showActor?: boolean;
  /** How many events to show before "and N earlier changes". */
  limit?: number;
}

export default function SchemeHistory({ schemeId, showActor = false, limit = 12 }: Props) {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [actors, setActors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!schemeId) return;
    (async () => {
      setLoading(true);
      const { data } = await supabase
        .from('product_scheme_audit')
        .select('id, action, created_at, changed_fields, old_row, new_row, actor_user_id')
        .eq('scheme_id', schemeId)
        .order('created_at', { ascending: false })
        .limit(limit + 1);

      const list = ((data as any[]) ?? []) as AuditRow[];
      setRows(list);

      /* Names only where the audience is allowed them. A distributor seeing
         which employee cut their discount is internal detail they have no
         business with -- the change is the company's, not a person's. */
      if (showActor) {
        const ids = [...new Set(list.map((r) => r.actor_user_id).filter(Boolean))] as string[];
        if (ids.length) {
          const { data: profs } = await supabase
            .from('profiles').select('id, full_name').in('id', ids);
          const m: Record<string, string> = {};
          (profs ?? []).forEach((p: any) => { m[p.id] = p.full_name; });
          setActors(m);
        }
      }
      setLoading(false);
    })();
  }, [schemeId, showActor, limit]);

  if (loading) return null;

  const shown = rows.slice(0, limit);
  const more = Math.max(0, rows.length - limit);

  return (
    <Card className="mb-5">
      <CardContent className="p-4">
        <h2 className="font-semibold flex items-center gap-2 mb-3">
          <History className="h-4 w-4 text-muted-foreground" /> Change history
        </h2>

        {shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing has been changed on this scheme since change tracking started.
          </p>
        ) : (
          <ol className="space-y-3">
            {shown.map((r) => {
              const changes = changesOf(r);
              const worse = changes.some((c) => c.worse);
              return (
                <li key={r.id} className="flex gap-3">
                  <div className="flex flex-col items-center pt-1">
                    <span className={cn('w-2 h-2 rounded-full shrink-0',
                      worse ? 'bg-amber-500' : 'bg-muted-foreground/40')} />
                    <span className="flex-1 w-px bg-border mt-1" />
                  </div>
                  <div className="min-w-0 flex-1 pb-1">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="text-sm font-medium">{summarise(r)}</span>
                      {worse && (
                        <Badge variant="outline"
                          className="text-[10px] border-amber-500/50 text-amber-700 dark:text-amber-400">
                          <TrendingDown className="h-3 w-3 mr-1" /> less generous
                        </Badge>
                      )}
                      <span className="text-xs text-muted-foreground">
                        {format(new Date(r.created_at), 'd MMM yyyy, h:mm a')}
                        {showActor && r.actor_user_id && actors[r.actor_user_id]
                          ? ` · ${actors[r.actor_user_id]}`
                          : ''}
                      </span>
                    </div>

                    {changes.length > 0 && (
                      <ul className="mt-1 space-y-0.5">
                        {changes.map((c) => (
                          <li key={c.field}
                            className="text-xs text-muted-foreground flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-foreground/80">{c.label}</span>
                            <span className="line-through opacity-70">{c.from}</span>
                            <ArrowRight className="h-3 w-3 shrink-0" />
                            <span className={cn(c.worse
                              ? 'text-amber-700 dark:text-amber-400 font-medium'
                              : 'text-foreground')}>{c.to}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}

        {more > 0 && (
          <p className="text-xs text-muted-foreground mt-3">
            and {more} earlier change{more === 1 ? '' : 's'}.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
