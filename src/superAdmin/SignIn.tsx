import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import quickappLogo from '@/assets/quickapp-logo-full-yellow-black.png';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';

type Done = { onDone: () => Promise<void> };

export const Problem = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{children}</p>
);

export const Frame = ({ children }: { children: ReactNode }) => (
  <div className="standalone-page flex min-h-screen items-center justify-center bg-slate-900 p-4">
    <Card className="w-full max-w-md shadow-2xl">
      <CardHeader className="items-center gap-2 text-center">
        <img src={quickappLogo} alt="Quickapp" className="h-14 w-14 rounded-xl" />
        <CardTitle className="flex items-center gap-2 text-2xl"><ShieldCheck className="h-6 w-6" />Super admin</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  </div>
);

export function PasswordStep({ onDone }: Done) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setProblem('');
    const { error } = await supabase.auth.signInWithPassword({
      email: String(form.get('email')).trim(),
      password: String(form.get('password')),
    });
    if (error) setProblem(error.message === 'Invalid login credentials' ? 'The email or the password is not right.' : error.message);
    else await onDone();
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-center text-sm text-muted-foreground">Only for the Quickapp team</p>
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="username" required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </div>
      {problem && <Problem>{problem}</Problem>}
      <Button type="submit" className="w-full" disabled={busy}>{busy ? 'Checking...' : 'Next'}</Button>
      <p className="text-center text-sm">
        <a href="/auth" className="text-muted-foreground hover:underline">Do you work for an organization? Sign in here</a>
      </p>
    </form>
  );
}

export function PhoneCodeStep({ factorId, onDone }: Done & { factorId: string }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  const check = async (value: string) => {
    if (value.length !== 6 || busy) return;
    setBusy(true);
    setProblem('');
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: value });
    if (error) {
      setProblem('That code is not right. Wait for the next one on your phone and try again.');
      setCode('');
    } else {
      await onDone();
    }
    setBusy(false);
  };

  return (
    <form onSubmit={(event) => { event.preventDefault(); void check(code); }} className="space-y-4">
      <p className="text-center text-sm">Enter the 6 numbers that the code app on your phone shows now.</p>
      <div className="flex justify-center">
        <InputOTP maxLength={6} value={code} onChange={setCode} onComplete={check} disabled={busy} autoFocus aria-label="Phone code">
          <InputOTPGroup>
            {[0, 1, 2, 3, 4, 5].map((place) => <InputOTPSlot key={place} index={place} />)}
          </InputOTPGroup>
        </InputOTP>
      </div>
      {problem && <Problem>{problem}</Problem>}
      <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>{busy ? 'Checking...' : 'Sign in'}</Button>
    </form>
  );
}

/** The first time: link the code app on the phone to this login. */
export function PhoneCodeSetUp({ onDone }: Done) {
  const [phone, setPhone] = useState<{ factorId: string; picture: string; secret: string } | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let gone = false;
    void (async () => {
      // A set-up that was started before and never finished is in the way of a new one.
      const { data: factors } = await supabase.auth.mfa.listFactors();
      for (const factor of factors?.all ?? []) {
        if (factor.status !== 'verified') await supabase.auth.mfa.unenroll({ factorId: factor.id });
      }
      if (gone) return;
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', issuer: 'Quickapp super admin' });
      if (gone) return;
      if (error) setProblem(error.message);
      else setPhone({ factorId: data.id, picture: data.totp.qr_code, secret: data.totp.secret });
    })();
    return () => { gone = true; };
  }, []);

  if (problem) return <Problem>{problem}</Problem>;
  if (!phone) return <p className="py-8 text-center text-muted-foreground">Loading...</p>;
  return (
    <div className="space-y-4">
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        <li>Install a code app on your phone, for example Google Authenticator.</li>
        <li>In that app, choose to add a code and scan this picture.</li>
        <li>Type the 6 numbers it shows below.</li>
      </ol>
      <img src={phone.picture} alt="Picture to scan with the code app" className="mx-auto h-44 w-44 bg-white" />
      <p className="break-all text-center text-xs text-muted-foreground">
        Can't scan it? Type this key into the app: <span className="font-mono">{phone.secret}</span>
      </p>
      <PhoneCodeStep factorId={phone.factorId} onDone={onDone} />
    </div>
  );
}
