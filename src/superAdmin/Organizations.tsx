import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { User } from '@supabase/supabase-js';
import { Building2, ChevronRight, Copy, LogOut, Plus } from 'lucide-react';
import { toast } from 'sonner';
import quickappLogo from '@/assets/quickapp-logo-full-yellow-black.png';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { createOrganization, listOrganizations, setOpenedOrganization, type Me, type NewAdmin, type Organization } from './api';
import { forgetOrganization, rememberOpened } from './device';
import { Problem } from './SignIn';

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function Organizations({ user, me, onSignOut }: { user: User; me: Me; onSignOut: () => Promise<void> }) {
  const [organizations, setOrganizations] = useState<Organization[] | null>(null);
  const [problem, setProblem] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<(NewAdmin & { organization: string }) | null>(null);

  const load = useCallback(async () => {
    try {
      setOrganizations(await listOrganizations());
      setProblem('');
    } catch (error) {
      setProblem(messageOf(error));
    }
  }, []);

  const closeOpened = me.opened_organization !== null;
  useEffect(() => {
    void (async () => {
      try {
        // Back from an organization: close it, and leave nothing of it on this device.
        await forgetOrganization();
        if (closeOpened) await setOpenedOrganization(null);
      } catch (error) {
        toast.error(messageOf(error));
      }
      await load();
    })();
  }, [closeOpened, load]);

  const open = async (organization: Organization) => {
    setBusy(true);
    try {
      await setOpenedOrganization(organization.id);
      await rememberOpened(organization, user.id);
      window.location.assign('/admin-controls');
    } catch (error) {
      toast.error(messageOf(error));
      setBusy(false);
    }
  };

  const finishAdmin = async (organization: Organization) => {
    setBusy(true);
    try {
      const admin = await createOrganization({ first_admin_id: organization.first_admin_id! });
      setCreated({ ...admin, organization: organization.name });
    } catch (error) {
      toast.error(messageOf(error));
    }
    await load();
    setBusy(false);
  };

  const wanted = search.trim().toLowerCase();
  const shown = (organizations ?? []).filter((organization) => organization.name.toLowerCase().includes(wanted));

  return (
    <div className="standalone-page min-h-screen bg-muted/40">
      <header className="flex items-center gap-3 bg-slate-900 px-4 py-3 text-white sm:px-8">
        <img src={quickappLogo} alt="Quickapp" className="h-9 w-9 rounded-lg" />
        <span className="font-semibold">Super admin</span>
        <span className="ml-auto hidden text-sm text-slate-300 sm:inline">{user.email}</span>
        <Button variant="ghost" size="sm" className="ml-auto sm:ml-0" onClick={onSignOut}><LogOut className="mr-2 h-4 w-4" />Sign out</Button>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold">Organizations</h1>
            <p className="text-sm text-muted-foreground">Click one to open its dashboard. You can look around, but not change anything.</p>
          </div>
          <Button onClick={() => setCreating(true)} disabled={!me.can_create_organizations}>
            <Plus className="mr-2 h-4 w-4" />Create organization
          </Button>
        </div>
        {!me.can_create_organizations && (
          <p className="rounded-md border bg-background px-3 py-2 text-sm text-muted-foreground">Creating organizations is switched off for now.</p>
        )}
        {problem && <Problem>{problem} <button type="button" className="underline" onClick={load}>Try again</button></Problem>}
        {(organizations?.length ?? 0) > 6 && (
          <Input aria-label="Search" placeholder="Search by name" value={search} onChange={(event) => setSearch(event.target.value)} />
        )}
        {!organizations && !problem && <p className="text-muted-foreground">Loading...</p>}
        {organizations && shown.length === 0 && <p className="text-muted-foreground">No organizations found.</p>}

        <ul className="grid gap-4 sm:grid-cols-2">
          {shown.map((organization) => (
            <li key={organization.id} className="overflow-hidden rounded-xl border bg-background shadow-sm">
              <button
                type="button"
                disabled={busy}
                onClick={() => open(organization)}
                className="flex w-full items-center gap-4 p-5 text-left hover:bg-muted/50 disabled:opacity-60"
              >
                {organization.logo_url
                  ? <img src={organization.logo_url} alt="" className="h-12 w-12 rounded-lg object-contain" />
                  : <span className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary/10 text-primary"><Building2 className="h-6 w-6" /></span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{organization.name}</span>
                  <span className="block text-sm text-muted-foreground">
                    {organization.active_people === 1 ? '1 active person' : `${organization.active_people} active people`}
                  </span>
                </span>
                <ChevronRight className="h-5 w-5 text-muted-foreground" />
              </button>
              {organization.waiting_for_first_admin && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-amber-50 px-5 py-3 text-sm text-amber-900">
                  The admin's login is not ready yet.
                  <Button size="sm" variant="outline" disabled={busy || !me.can_create_organizations} onClick={() => finishAdmin(organization)}>Create it now</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </main>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create organization</DialogTitle>
            <DialogDescription>The organization starts empty. Its admin signs in and adds the staff, shops and products.</DialogDescription>
          </DialogHeader>
          <CreateForm
            onFailed={load}
            onCreated={(admin) => { setCreating(false); setCreated(admin); void load(); }}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={created !== null} onOpenChange={(isOpen) => { if (!isOpen) setCreated(null); }}>
        <DialogContent onInteractOutside={(event) => event.preventDefault()}>
          {created && <TemporaryPassword admin={created} onClose={() => setCreated(null)} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CreateForm({ onCreated, onFailed }: {
  onCreated: (admin: NewAdmin & { organization: string }) => void;
  onFailed: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (field: string) => String(form.get(field)).trim();
    const name = text('name');
    setBusy(true);
    setProblem('');
    try {
      const admin = await createOrganization({ name, admin_name: text('admin_name'), admin_email: text('admin_email') });
      onCreated({ ...admin, organization: name });
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
      await onFailed();
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="name">Organization name</Label>
        <Input id="name" name="name" required autoComplete="off" />
      </div>
      <div className="space-y-2">
        <Label htmlFor="admin_name">Admin's name</Label>
        <Input id="admin_name" name="admin_name" required autoComplete="off" />
      </div>
      <div className="space-y-2">
        <Label htmlFor="admin_email">Admin's email</Label>
        <Input id="admin_email" name="admin_email" type="email" required autoComplete="off" />
      </div>
      {problem && <Problem>{problem}</Problem>}
      <Button type="submit" className="w-full" disabled={busy}>{busy ? 'Creating...' : 'Create'}</Button>
    </form>
  );
}

function TemporaryPassword({ admin, onClose }: { admin: NewAdmin & { organization: string }; onClose: () => void }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${admin.email}\n${admin.temporary_password}`);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy. Please write it down.');
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{admin.organization} is ready</DialogTitle>
        <DialogDescription>
          Give these to its admin. The password is shown only this once, and the admin has to choose a new one at the first sign-in.
        </DialogDescription>
      </DialogHeader>
      <dl className="space-y-3 rounded-lg border bg-muted/40 p-4 text-sm">
        <div><dt className="text-muted-foreground">Email</dt><dd className="font-medium">{admin.email}</dd></div>
        <div><dt className="text-muted-foreground">Temporary password</dt><dd className="font-mono text-lg font-semibold">{admin.temporary_password}</dd></div>
      </dl>
      <div className="flex gap-2">
        <Button variant="outline" className="flex-1" onClick={copy}><Copy className="mr-2 h-4 w-4" />Copy both</Button>
        <Button className="flex-1" onClick={onClose}>I have saved it</Button>
      </div>
    </>
  );
}
