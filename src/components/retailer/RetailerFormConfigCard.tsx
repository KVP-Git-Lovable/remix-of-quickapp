import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Lock, Plus, RotateCcw, Save, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/hooks/use-toast';
import { useRetailerFormConfig } from '@/hooks/useRetailerFormConfig';
import {
  CONFIGURABLE_FIELDS,
  matchOption,
  type RequiredKey,
  type RetailerFormConfig,
} from '@/lib/retailerFormConfig';

const ALWAYS_REQUIRED = ['Retailer name', 'Address', 'Beat'];

function ListEditor({
  title,
  addLabel,
  items,
  onChange,
}: {
  title: string;
  addLabel: string;
  items: string[];
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState('');

  const add = () => {
    const value = text.trim();
    if (!value) return;
    if (matchOption(items, value)) {
      toast({ title: 'Already in the list', description: value, variant: 'destructive' });
      return;
    }
    onChange([...items, value]);
    setText('');
  };

  const move = (from: number, to: number) => {
    const next = [...items];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };

  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="rounded-lg border divide-y">
        {items.map((item, i) => (
          <li key={item} className="flex items-center gap-1 px-3 py-1">
            <span className="flex-1 min-w-0 truncate text-sm">{item}</span>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={i === 0}
              aria-label={`Move ${item} up`} onClick={() => move(i, i - 1)}>
              <ArrowUp className="h-4 w-4" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8" disabled={i === items.length - 1}
              aria-label={`Move ${item} down`} onClick={() => move(i, i + 1)}>
              <ArrowDown className="h-4 w-4" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-destructive" disabled={items.length === 1}
              aria-label={`Remove ${item}`} onClick={() => onChange(items.filter((x) => x !== item))}>
              <X className="h-4 w-4" />
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Input
          value={text}
          maxLength={60}
          aria-label={addLabel}
          placeholder={addLabel}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button type="button" variant="outline" onClick={add} disabled={!text.trim()}>
          <Plus className="h-4 w-4 mr-1" /> Add
        </Button>
      </div>
    </div>
  );
}

/** Retailer Management > Form & Lists. */
export function RetailerFormConfigCard() {
  const { config, loaded, failed, save } = useRetailerFormConfig();
  // null = nothing changed yet, so a background refresh never wipes an edit.
  const [draft, setDraft] = useState<RetailerFormConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const shown = draft ?? config;
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(config);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const update = (patch: Partial<RetailerFormConfig>) => setDraft({ ...shown, ...patch });

  const toggleRequired = (key: RequiredKey, on: boolean) =>
    update({
      required: CONFIGURABLE_FIELDS.map((f) => f.key).filter((k) =>
        k === key ? on : shown.required.includes(k),
      ),
    });

  const handleSave = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await save(draft);
      setDraft(null);
      toast({ title: 'Saved', description: 'The retailer forms now use these settings.' });
    } catch (e: any) {
      toast({ title: 'Could not save', description: e?.message || 'Please try again.', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  if (!loaded) {
    return (
      <Card>
        <CardContent className="py-8 text-center text-sm text-muted-foreground">
          {failed ? 'These settings could not be loaded. Check your connection and reopen this page.' : 'Loading…'}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Mandatory fields</CardTitle>
          <CardDescription>A shop can't be saved until the fields turned on here are filled in.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2 sm:grid-cols-2">
          {ALWAYS_REQUIRED.map((label) => (
            <div key={label} className="flex items-center justify-between rounded-lg border bg-muted/40 px-3 py-2.5">
              <span className="text-sm font-medium">{label}</span>
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <Lock className="h-3 w-3" /> Always
              </span>
            </div>
          ))}
          {CONFIGURABLE_FIELDS.map((f) => (
            <label key={f.key} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
              <span>
                <span className="block text-sm font-medium">{f.label}</span>
                {'hint' in f && <span className="block text-xs text-muted-foreground">{f.hint}</span>}
              </span>
              <Switch
                aria-label={`${f.label} is mandatory`}
                checked={shown.required.includes(f.key)}
                onCheckedChange={(on) => toggleRequired(f.key, on)}
              />
            </label>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Lists</CardTitle>
          <CardDescription>
            What people can pick when adding or editing a shop. Removing a choice doesn't change shops already saved with it.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-3">
            <ListEditor title="Retailer type" addLabel="Add a retailer type" items={shown.retailTypes}
              onChange={(retailTypes) => update({ retailTypes })} />
            <ListEditor title="Category" addLabel="Add a category" items={shown.categories}
              onChange={(categories) => update({ categories })} />
            <ListEditor title="Contact title" addLabel="Add a contact title" items={shown.contactTitles}
              onChange={(contactTitles) => update({ contactTitles })} />
          </div>
          <label className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
            <span>
              <span className="block text-sm font-medium">Let people type their own retailer type</span>
              <span className="block text-xs text-muted-foreground">Adds "Type your own…" at the end of the retailer type list.</span>
            </span>
            <Switch
              aria-label="Let people type their own retailer type"
              checked={shown.allowCustomType}
              onCheckedChange={(allowCustomType) => update({ allowCustomType })}
            />
          </label>
        </CardContent>
      </Card>

      <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t bg-background/95 py-3 backdrop-blur">
        <p className="text-xs text-muted-foreground">
          {dirty ? <span className="font-medium text-amber-600 dark:text-amber-400">Unsaved changes</span> : 'All changes saved'}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={!dirty || saving} onClick={() => setDraft(null)}>
            <RotateCcw className="h-3.5 w-3.5 mr-1.5" /> Undo
          </Button>
          <Button size="sm" disabled={!dirty || saving} onClick={handleSave}>
            <Save className="h-3.5 w-3.5 mr-1.5" /> {saving ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
    </div>
  );
}
