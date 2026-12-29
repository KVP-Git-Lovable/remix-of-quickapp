import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  Trophy, Gamepad2, Coins, Gift, Users, RefreshCw, Medal, Info,
} from 'lucide-react';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';

/**
 * Games, for the distributor whose team is playing them.
 *
 * gamification_points is readable only by the person who earned it or an
 * admin, so reading it straight from the portal gives a leaderboard of zeros:
 * the right reps, every figure 0. Rather than widen that policy -- which would
 * show every rep's points to every distributor -- the scoping lives in
 * distributor_gamification_summary(), which checks the caller really belongs
 * to this distributor and returns null otherwise.
 *
 * The team is whatever distributor_salesmen() says it is, the same source the
 * Overview tile uses, so the two screens cannot disagree about who is on it.
 */

interface Player {
  user_id: string;
  full_name: string;
  retailer_count: number;
  earned: number;
  available: number;
  redeemed: number;
  awards: number;
}

interface Game {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  color: string | null;
  start_date: string | null;
  end_date: string | null;
  is_active: boolean | null;
  team_points: number;
  people_earning: number;
  /** How many of THIS distributor's salesmen the game can actually pay. */
  eligible_people: number;
  actions_count: number;
}

interface Summary {
  days: number;
  salesmen_count: number;
  people_earning: number;
  total_earned: number;
  total_available: number;
  total_redeemed: number;
  leaderboard: Player[];
  games: Game[];
}

const PERIODS = [
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: '365', label: 'Last 12 months' },
  { value: 'all', label: 'All time' },
];

const pts = (n: number | null | undefined) =>
  Number(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 1 });

const MEDALS = ['text-amber-500', 'text-slate-400', 'text-amber-700'];

/**
 * Whether a game is really running.
 *
 * is_active is true on every game in the data, including ones whose end date
 * has passed, so trusting the flag alone labels a finished game "Running" --
 * the same trap the schemes had, where seven expired offers showed as live.
 */
const isRunning = (g: { is_active: boolean | null; start_date: string | null; end_date: string | null }) => {
  if (!g.is_active) return false;
  const today = new Date().toISOString().slice(0, 10);
  if (g.end_date && g.end_date < today) return false;
  if (g.start_date && g.start_date > today) return false;
  return true;
};

const Games = () => {
  const distributorId = localStorage.getItem('distributor_id');
  const [data, setData] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState('365');

  const load = useCallback(async () => {
    if (!distributorId) { setLoading(false); return; }
    setLoading(true); setError(null);

    const { data: res, error: e } = await supabase.rpc(
      'distributor_gamification_summary' as any,
      { p_distributor_id: distributorId, p_days: period === 'all' ? null : Number(period) },
    );

    if (e) { setError(e.message); setData(null); setLoading(false); return; }
    setData((res as unknown as Summary) ?? null);
    setLoading(false);
  }, [distributorId, period]);

  useEffect(() => { load(); }, [load]);

  if (!distributorId) {
    return (
      <Card><CardContent className="py-12 text-center">
        <Gamepad2 className="h-10 w-10 mx-auto text-muted-foreground mb-3" />
        <p className="font-medium">No distributor in this session</p>
        <p className="text-sm text-muted-foreground mt-1">Sign out and sign in again.</p>
      </CardContent></Card>
    );
  }

  const games = data?.games ?? [];
  const played = games.filter((g) => Number(g.team_points) > 0);
  const notPlayed = games.filter((g) => Number(g.team_points) <= 0);
  /* Sorted here as well as in the RPC. The rank shown is the row's position,
     so taking the payload's order on trust means one unsorted response ranks
     a rep with 220 points below one with 25. Rank is derived, not assumed. */
  const board = [...(data?.leaderboard ?? [])].sort(
    (a, b) => Number(b.earned) - Number(a.earned)
      || String(a.full_name).localeCompare(String(b.full_name)));

  return (
    <div className="space-y-4 pb-12">
      <div className="dms-page-header flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Trophy className="h-6 w-6 text-amber-500" /> Games
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            The games your salesmen are in, and how they are doing. Set up by the company.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={period} onValueChange={setPeriod}>
            <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              {PERIODS.map((p) => (
                <SelectItem key={p.label} value={p.value}>{p.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" size="icon" onClick={load} disabled={loading}>
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
          {error}
        </div>
      )}

      {loading ? (
        <Card><CardContent className="py-16 text-center text-sm text-muted-foreground">
          Loading games…
        </CardContent></Card>
      ) : !data ? (
        <Card><CardContent className="py-12 text-center">
          <Gamepad2 className="h-10 w-10 mx-auto text-muted-foreground mb-3" />
          <p className="font-medium">Games are not available for your account</p>
          <p className="text-sm text-muted-foreground mt-1 max-w-sm mx-auto">
            Your login is not linked to this distributor. Ask your company contact to check it.
          </p>
        </CardContent></Card>
      ) : (
        <>
          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            {[
              { label: 'Points earned', value: pts(data.total_earned), icon: Trophy,
                tone: 'text-amber-500',
                sub: `by ${data.people_earning} of ${data.salesmen_count} in your team` },
              { label: 'Still to redeem', value: pts(data.total_available), icon: Coins,
                tone: 'text-emerald-600', sub: 'points not yet spent' },
              { label: 'Already redeemed', value: pts(data.total_redeemed), icon: Gift,
                tone: 'text-violet-600', sub: 'points exchanged for rewards' },
              { label: 'Games assigned', value: String(games.length),
                icon: Gamepad2, tone: 'text-blue-600',
                sub: `${games.filter(isRunning).length} still running` },
            ].map((t) => (
              <Card key={t.label}>
                <CardContent className="p-4">
                  <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                    <t.icon className={cn('h-3.5 w-3.5', t.tone)} /> {t.label}
                  </p>
                  <p className="text-2xl font-bold mt-1 tabular-nums">{t.value}</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">{t.sub}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          {/* Games the team has actually scored in come first; the rest are
              still listed, because "nobody played this" is information too. */}
          <div>
            <h2 className="font-semibold mb-2 flex items-center gap-2">
              <Gamepad2 className="h-4 w-4 text-muted-foreground" /> Games your team is earning in
            </h2>
            {played.length === 0 ? (
              <Card><CardContent className="py-10 text-center">
                <p className="font-medium text-sm">Nobody on your team has scored yet</p>
                <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto">
                  {games.length > 0
                    ? `${games.length} game${games.length === 1 ? ' is' : 's are'} assigned to
                       your team, but no points have been earned in this period. Try a longer
                       period.`
                    : 'None of the company\u2019s games are assigned to your salesmen yet.'}
                </p>
              </CardContent></Card>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {played.map((g) => (
                  <Card key={g.id} className="overflow-hidden">
                    <CardContent className="p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold truncate">{g.name}</p>
                          {g.category && (
                            <p className="text-[11px] text-muted-foreground capitalize">
                              {g.category.replace(/_/g, ' ')}
                            </p>
                          )}
                        </div>
                        <Badge variant="outline" className={cn('shrink-0 text-[10px]',
                          isRunning(g)
                            ? 'border-emerald-500/50 text-emerald-700 dark:text-emerald-400'
                            : 'text-muted-foreground')}>
                          {isRunning(g) ? 'Running' : 'Ended'}
                        </Badge>
                      </div>

                      {g.description && (
                        <p className="text-xs text-muted-foreground mt-1.5 line-clamp-2">
                          {g.description}
                        </p>
                      )}

                      <div className="mt-3 flex items-end justify-between gap-2">
                        <div>
                          <p className="text-2xl font-bold tabular-nums text-amber-600">
                            {pts(g.team_points)}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            points your team earned
                          </p>
                        </div>
                        <p className="text-[11px] text-muted-foreground text-right">
                          <span className="flex items-center gap-1 justify-end">
                            <Users className="h-3 w-3" />
                            {g.people_earning} of {g.eligible_people} scoring
                          </span>
                          {/* A game set up for one named rep looks identical to
                              a company-wide one unless this is said out loud. */}
                          {data && g.eligible_people < data.salesmen_count && (
                            <span className="block mt-0.5 text-amber-700 dark:text-amber-400">
                              only {g.eligible_people} of your {data.salesmen_count} can earn it
                            </span>
                          )}
                        </p>
                      </div>

                      {(g.start_date || g.end_date) && (
                        <p className="text-[11px] text-muted-foreground mt-2">
                          {g.start_date && format(new Date(g.start_date), 'd MMM yyyy')}
                          {g.end_date && ` — ${format(new Date(g.end_date), 'd MMM yyyy')}`}
                        </p>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>

          {notPlayed.length > 0 && (
            <div className="rounded-lg border bg-muted/30 p-3">
              <p className="text-xs font-medium flex items-center gap-1.5 mb-1.5">
                <Info className="h-3.5 w-3.5 text-muted-foreground" />
                {notPlayed.length} game{notPlayed.length === 1 ? ' is' : 's are'} assigned to your
                team but {notPlayed.length === 1 ? 'has' : 'have'} earned nothing yet
              </p>
              <div className="flex flex-wrap gap-1.5">
                {notPlayed.map((g) => (
                  <Badge key={g.id} variant="outline" className="text-[11px] font-normal">
                    {g.name}
                    {!isRunning(g) && <span className="ml-1 text-muted-foreground">(ended)</span>}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          <div>
            <h2 className="font-semibold mb-2 flex items-center gap-2">
              <Trophy className="h-4 w-4 text-muted-foreground" /> Your team
            </h2>
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-12 text-xs">#</TableHead>
                      <TableHead className="text-xs">Salesman</TableHead>
                      <TableHead className="text-xs text-right">Retailers</TableHead>
                      <TableHead className="text-xs text-right">Earned</TableHead>
                      <TableHead className="text-xs text-right">To redeem</TableHead>
                      <TableHead className="text-xs text-right">Redeemed</TableHead>
                      <TableHead className="text-xs text-right">Awards</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {board.length === 0 ? (
                      <TableRow><TableCell colSpan={7}
                        className="text-center py-10 text-sm text-muted-foreground">
                        No salesmen are linked to your retailers yet.
                      </TableCell></TableRow>
                    ) : board.map((p, i) => (
                      <TableRow key={p.user_id}
                        className={cn(Number(p.earned) === 0 && 'opacity-60')}>
                        <TableCell className="text-xs">
                          {i < 3 && Number(p.earned) > 0
                            ? <Medal className={cn('h-4 w-4', MEDALS[i])} />
                            : <span className="text-muted-foreground">{i + 1}</span>}
                        </TableCell>
                        <TableCell className="text-sm font-medium">{p.full_name}</TableCell>
                        <TableCell className="text-xs text-right tabular-nums text-muted-foreground">
                          {p.retailer_count}
                        </TableCell>
                        <TableCell className="text-sm text-right tabular-nums font-semibold">
                          {pts(p.earned)}
                        </TableCell>
                        <TableCell className="text-xs text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                          {pts(p.available)}
                        </TableCell>
                        <TableCell className="text-xs text-right tabular-nums text-muted-foreground">
                          {pts(p.redeemed)}
                        </TableCell>
                        <TableCell className="text-xs text-right tabular-nums text-muted-foreground">
                          {p.awards}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </Card>
            {/* Everyone on the team is listed, including those at zero. A
                leaderboard that hides them hides the people worth a word. */}
            <p className="text-xs text-muted-foreground mt-2">
              Everyone serving your retailers is listed, including those who have not scored yet.
              Only the games assigned to your salesmen are shown, so this is not the company's
              full list. Games, points and rewards are all set up in the company's admin panel —
              this page is a view of them and changes nothing.
            </p>
          </div>
        </>
      )}
    </div>
  );
};

export default Games;
