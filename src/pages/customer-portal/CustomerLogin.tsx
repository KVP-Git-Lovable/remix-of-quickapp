import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronRight, Loader2, Store } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp';
import { useCustomerPortalAuth } from '@/hooks/useCustomerPortalAuth';
import {
  checkCode, chooseShop, loginProblem, mobileDigits, sendCode, type LoginAnswer, type ShopChoice,
} from '@/lib/portalLogin';
import { openPortalAsStaff } from '@/lib/portalShop';

type Step = { name: 'phone' } | { name: 'code' } | { name: 'choose'; ticket: string; shops: ShopChoice[] };

const HEADLINE: Record<Step['name'], string> = {
  phone: 'Enter your registered mobile number to log in',
  code: 'Enter the 6-digit code',
  choose: 'Select your store to continue',
};
const RESEND_AFTER = 60;
/** Set by "Open Portal" in the staff app. The part after # is never sent to a server. */
const staffPass = () => window.location.hash.match(/^#staff=([0-9a-f]{64})$/)?.[1] ?? null;

const CustomerLogin = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { login, retailer, loading: restoring } = useCustomerPortalAuth();
  const [step, setStep] = useState<Step>({ name: 'phone' });
  const [phone, setPhone] = useState(() => mobileDigits(searchParams.get('phone') ?? '') ?? '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const [asStaff, setAsStaff] = useState(staffPass);

  // Safety net: clear stale caches and service workers on the first portal load.
  useEffect(() => {
    if ('caches' in window) caches.keys().then((names) => names.forEach((n) => caches.delete(n)));
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()));
    }
  }, []);

  useEffect(() => {
    if (!asStaff) return;
    window.history.replaceState(window.history.state, '', window.location.pathname);
    openPortalAsStaff(asStaff).then((shop) => {
      if (shop) navigate('/customer-portal/home', { replace: true });
      else {
        setAsStaff(null);
        setProblem('This link no longer works. Open the portal again from the shop in the app.');
      }
    });
  }, [asStaff, navigate]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  if (restoring || asStaff) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }
  if (retailer) return <Navigate to="/customer-portal/home" replace />;

  const run = async (question: Promise<LoginAnswer>, then: (answer: LoginAnswer) => void) => {
    setBusy(true);
    setProblem('');
    const answer = await question;
    setBusy(false);
    setProblem(loginProblem(answer) ?? '');
    then(answer);
  };

  const enter = (answer: LoginAnswer) => {
    if (answer.status === 'ok' && answer.pass && answer.shop) {
      login(answer.pass, answer.shop);
      toast.success(`Welcome, ${answer.shop.name}!`);
    } else if (answer.status === 'choose') {
      setStep({ name: 'choose', ticket: answer.ticket, shops: answer.shops });
    }
  };

  const askForCode = (number: string) => run(sendCode(number), (answer) => {
    // "wait" means that a code was sent a moment ago: it can still be typed.
    if (answer.status !== 'ok' && answer.status !== 'wait') return;
    setProblem('');
    setCode('');
    setStep({ name: 'code' });
    setResendIn(answer.status === 'wait' ? answer.seconds : RESEND_AFTER);
  });

  const submitPhone = (event: FormEvent) => {
    event.preventDefault();
    const digits = mobileDigits(phone);
    if (!digits) return setProblem('Please enter a valid 10-digit mobile number.');
    setPhone(digits);
    void askForCode(digits);
  };

  const submitCode = (value: string) => {
    if (value.length !== 6 || busy) return;
    void run(checkCode(phone, value), (answer) => {
      if (loginProblem(answer)) setCode('');
      enter(answer);
    });
  };

  const pick = (ticket: string, shop: string) => run(chooseShop(ticket, shop), (answer) => {
    if (loginProblem(answer)) startOver(loginProblem(answer)!);
    enter(answer);
  });

  const startOver = (why = '') => {
    setStep({ name: 'phone' });
    setCode('');
    setProblem(why);
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-primary/5 via-background to-accent/10 p-4">
      <Card className="w-full max-w-sm shadow-xl border-primary/10">
        <CardHeader className="text-center space-y-3 pb-2">
          <div className="mx-auto w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center">
            <Store className="h-8 w-8 text-primary" />
          </div>
          <CardTitle className="text-xl font-bold text-foreground">Retailer Portal</CardTitle>
          <p className="text-sm text-muted-foreground">{HEADLINE[step.name]}</p>
        </CardHeader>
        <CardContent className="space-y-4 pt-2">
          {problem && (
            <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{problem}</p>
          )}

          {step.name === 'phone' && (
            <form onSubmit={submitPhone} className="space-y-4">
              <Input
                type="tel"
                autoComplete="tel"
                aria-label="Mobile number"
                placeholder="Enter registered mobile number"
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/[^\d+ -]/g, '').slice(0, 16))}
                className="h-14 text-lg tracking-wide"
                autoFocus
              />
              <Button type="submit" size="lg" className="w-full h-14 text-lg font-semibold" disabled={busy || phone.replace(/\D/g, '').length < 10}>
                {busy && <Loader2 className="h-5 w-5 animate-spin mr-2" />}
                {busy ? 'Please wait...' : 'Send code'}
              </Button>
            </form>
          )}

          {step.name === 'code' && (
            <>
              <p className="text-center text-sm text-muted-foreground">
                If <span className="font-medium text-foreground">+91 {phone.slice(0, 5)} {phone.slice(5)}</span> is registered
                with us, a code is on its way by SMS. It works for 5 minutes.
              </p>
              <div className="flex justify-center">
                <InputOTP maxLength={6} value={code} onChange={setCode} onComplete={submitCode} disabled={busy}
                  autoFocus autoComplete="one-time-code" inputMode="numeric" aria-label="6-digit code">
                  <InputOTPGroup>
                    {[0, 1, 2, 3, 4, 5].map((i) => <InputOTPSlot key={i} index={i} className="h-12 w-11 text-lg" />)}
                  </InputOTPGroup>
                </InputOTP>
              </div>
              <Button size="lg" className="w-full h-14 text-lg font-semibold" disabled={busy || code.length !== 6} onClick={() => submitCode(code)}>
                {busy && <Loader2 className="h-5 w-5 animate-spin mr-2" />}
                {busy ? 'Checking...' : 'Log in'}
              </Button>
              <div className="flex items-center justify-between text-sm">
                <Button variant="link" className="h-auto p-0" disabled={busy} onClick={() => startOver()}>Change number</Button>
                {resendIn > 0
                  ? <span className="text-muted-foreground">New code in {resendIn} s</span>
                  : <Button variant="link" className="h-auto p-0" disabled={busy} onClick={() => askForCode(phone)}>Send a new code</Button>}
              </div>
            </>
          )}

          {step.name === 'choose' && (
            <div className="space-y-2">
              {step.shops.map((shop) => (
                <button
                  key={shop.id}
                  onClick={() => pick(step.ticket, shop.id)}
                  disabled={busy}
                  className="w-full flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-left hover:bg-accent/40 transition-colors disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-foreground truncate">{shop.name}</p>
                    {shop.organization && <p className="text-xs text-foreground/80 truncate">{shop.organization}</p>}
                    {shop.address && <p className="text-xs text-muted-foreground truncate">{shop.address}</p>}
                  </div>
                  <ChevronRight className="h-5 w-5 text-muted-foreground shrink-0" />
                </button>
              ))}
              <Button variant="ghost" onClick={() => startOver()} disabled={busy} className="w-full">Use a different number</Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default CustomerLogin;
