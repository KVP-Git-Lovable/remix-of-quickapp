import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { AlertTriangle, CheckCircle2, ChevronDown, Clock, Info } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { describeSyncJob, type SyncJob } from '@/lib/tallySyncJob';
import { cn } from '@/lib/utils';

export interface TallySyncJobRow extends SyncJob {
  id: string;
  idempotency_key: string;
  retry_count?: number;
  attempt_count?: number;
  max_attempts?: number;
  tally_guid: string | null;
  tally_alter_id: string | null;
}

const TONES = {
  ok: { icon: CheckCircle2, box: 'border-emerald-500/30 bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-400' },
  bad: { icon: AlertTriangle, box: 'border-destructive/30 bg-destructive/5', text: 'text-destructive' },
  wait: { icon: Clock, box: 'border-amber-500/30 bg-amber-500/10', text: 'text-amber-700 dark:text-amber-400' },
};

const when = (value: string | null) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? format(date, 'd MMM yyyy, h:mm a') : null;
};

function Facts({ rows }: { rows: { label: string; value: string }[] }) {
  return (
    <dl className="divide-y rounded-xl border">
      {rows.map((row) => (
        <div key={row.label} className="grid gap-1 px-4 py-2.5 sm:grid-cols-[11rem_1fr] sm:gap-4">
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="break-words font-medium">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One sync job in plain words; what support needs is folded away underneath. */
export function TallySyncJobDialog({ job, onClose }: { job: TallySyncJobRow | null; onClose: () => void }) {
  const [technical, setTechnical] = useState(false);
  useEffect(() => { setTechnical(false); }, [job?.id]);
  if (!job) return null;

  const story = describeSyncJob(job);
  const tone = TONES[story.tone];
  const finished = job.status === 'synced' ? when(job.synced_at) : null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="max-w-2xl max-h-[85vh] overflow-y-auto focus:outline-none"
        // Start at the text, not at the technical details, which would be the first button.
        onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus(); }}
      >
        <DialogHeader>
          <DialogTitle className="break-words pr-6">{story.title}</DialogTitle>
          <DialogDescription>{story.route} · {finished ? `Finished ${finished}` : `Added ${when(job.created_at) ?? '—'}`}</DialogDescription>
        </DialogHeader>
        <div className="space-y-5 text-sm">
          <div className={cn('flex gap-3 rounded-xl border p-4', tone.box)}>
            <tone.icon className={cn('mt-0.5 h-5 w-5 shrink-0', tone.text)} aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <div className={cn('font-semibold', tone.text)}>{story.statusLabel}</div>
              <p className="break-words">{story.summary}</p>
              {story.help && <p className="break-words"><span className="font-medium">What to do: </span>{story.help}</p>}
            </div>
          </div>

          {story.facts.length > 0 && <section className="space-y-2"><h3 className="font-semibold">{story.factsTitle}</h3><Facts rows={story.facts} /></section>}

          {story.items.length > 0 && (
            <section className="space-y-2">
              <h3 className="font-semibold">Products in this order</h3>
              <ul className="divide-y rounded-xl border">
                {story.items.map((item, index) => (
                  <li key={index} className="flex items-baseline justify-between gap-4 px-4 py-2.5">
                    <span className="min-w-0 break-words">{item.name}{item.quantity && <span className="text-muted-foreground"> × {item.quantity}</span>}</span>
                    <span className="whitespace-nowrap font-medium">{item.amount}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {story.notes.length > 0 && (
            <ul className="space-y-2 text-muted-foreground">
              {story.notes.map((note) => <li key={note} className="flex gap-2"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{note}</span></li>)}
            </ul>
          )}

          <Collapsible open={technical} onOpenChange={setTechnical}>
            <CollapsibleTrigger className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
              <ChevronDown className={cn('h-4 w-4 transition-transform', technical && 'rotate-180')} aria-hidden="true" />Technical details (for support)
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-3 pt-3 text-xs">
              <div className="break-all font-mono text-muted-foreground">
                {job.record_type} · {job.idempotency_key}<br />
                Tally GUID {job.tally_guid ?? '—'} · Alter ID {job.tally_alter_id ?? '—'} · {job.max_attempts ? `Attempts ${job.attempt_count ?? 0} of ${job.max_attempts}` : `Retries ${job.retry_count ?? 0}`}
              </div>
              {job.error_message && <div className="break-words font-mono text-destructive">{job.error_message}</div>}
              <div>Job data<pre className="mt-1 max-h-48 overflow-auto rounded-xl bg-muted p-3">{JSON.stringify(job.payload, null, 2)}</pre></div>
              <div>TallyPrime's answer<pre className="mt-1 max-h-48 overflow-auto rounded-xl bg-muted p-3">{JSON.stringify(job.tally_response ?? {}, null, 2)}</pre></div>
            </CollapsibleContent>
          </Collapsible>
        </div>
      </DialogContent>
    </Dialog>
  );
}
