/**
 * The pages of the super admins: their own sign-in with a phone code, and the
 * list of organizations. Kept apart from the app on purpose (`App.tsx` shows
 * one or the other): nothing here loads an organization's data. Going to an
 * organization, and back, loads the page anew.
 */
import { useCallback, useEffect, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { Button } from '@/components/ui/button';
import { Toaster } from '@/components/ui/sonner';
import { supabase } from '@/integrations/supabase/client';
import { SUPER_ADMIN_KEY } from '@/lib/readOnlySession/viewing';
import { getMe, worksInAnOrganization, type Me } from './api';
import { forgetOrganization } from './device';
import { Organizations } from './Organizations';
import { Frame, PasswordStep, PhoneCodeSetUp, PhoneCodeStep, Problem } from './SignIn';

type Step =
  | { name: 'loading' | 'password' }
  | { name: 'staff' | 'set-up' | 'not-added'; user: User }
  | { name: 'code'; user: User; factorId: string }
  | { name: 'organizations'; user: User; me: Me }
  | { name: 'failed'; message: string };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function nextStep(): Promise<Step> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { name: 'password' };
  const { user } = session;

  const me = await getMe();
  if (!me.is_super_admin && await worksInAnOrganization(user.id)) return { name: 'staff', user };
  if (!me.phone_code_done) {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error) throw error;
    const phone = data.totp[0];
    return phone ? { name: 'code', user, factorId: phone.id } : { name: 'set-up', user };
  }
  return me.is_super_admin ? { name: 'organizations', user, me } : { name: 'not-added', user };
}

export default function SuperAdminApp() {
  const [step, setStep] = useState<Step>({ name: 'loading' });

  const goOn = useCallback(async () => {
    try {
      const next = await nextStep();
      if (next.name === 'organizations') localStorage.setItem(SUPER_ADMIN_KEY, next.user.id);
      setStep(next);
    } catch (error) {
      setStep({ name: 'failed', message: messageOf(error) });
    }
  }, []);

  useEffect(() => {
    document.title = 'Quickapp super admin';
    void goOn();
  }, [goOn]);

  const signOut = async () => {
    await supabase.auth.signOut({ scope: 'local' });
    localStorage.removeItem(SUPER_ADMIN_KEY);
    await forgetOrganization();
    setStep({ name: 'password' });
  };

  return (
    <>
      <Toaster />
      {step.name === 'organizations'
        ? <Organizations user={step.user} me={step.me} onSignOut={signOut} />
        : (
          <Frame>
            {step.name === 'loading' && <p className="py-8 text-center text-muted-foreground">Loading...</p>}
            {step.name === 'password' && <PasswordStep onDone={goOn} />}
            {step.name === 'set-up' && <PhoneCodeSetUp onDone={goOn} />}
            {step.name === 'code' && <PhoneCodeStep factorId={step.factorId} onDone={goOn} />}
            {step.name === 'staff' && (
              <>
                <Problem>
                  {step.user.email} is a login of an organization. This page is only for Quickapp super admins.
                </Problem>
                <Button className="w-full" onClick={() => window.location.assign('/dashboard')}>Go to Quickapp</Button>
              </>
            )}
            {step.name === 'not-added' && (
              <p className="text-sm">
                Your phone code works. {step.user.email} is not a super admin yet. Ask the owner of the Quickapp
                database to add it, then sign in again.
              </p>
            )}
            {step.name === 'failed' && (
              <>
                <Problem>{step.message}</Problem>
                <Button className="w-full" onClick={goOn}>Try again</Button>
              </>
            )}
            {'user' in step || step.name === 'failed'
              ? <Button variant="ghost" className="w-full" onClick={signOut}>Sign out</Button>
              : null}
          </Frame>
        )}
    </>
  );
}
