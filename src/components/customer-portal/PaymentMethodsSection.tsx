import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Check, ChevronDown, CreditCard, Landmark, ShieldCheck, Wallet } from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  PAYMENT_GROUPS,
  availableOptions,
  findOption,
  loadPreferredPaymentMethod,
  savePreferredPaymentMethod,
  type PaymentGroupId,
  type PaymentOptionId,
} from '@/lib/paymentMethods';
import upiLogo from '@/assets/payments/upi.svg.asset.json';
import googlePayLogo from '@/assets/payments/googlepay.svg.asset.json';
import phonePeLogo from '@/assets/payments/phonepe.svg.asset.json';
import paytmLogo from '@/assets/payments/paytm.svg.asset.json';
import visaLogo from '@/assets/payments/visa.svg.asset.json';
import mastercardLogo from '@/assets/payments/mastercard.svg.asset.json';
import rupayLogo from '@/assets/payments/rupay.png.asset.json';

const CHANGE_EVENT = 'customer-portal-payment-method-changed';

/** The retailer's preferred payment method, remembered on this device. */
export function usePreferredPaymentMethod(retailerId: string) {
  const [selected, setSelected] = useState<PaymentOptionId | null>(() =>
    loadPreferredPaymentMethod(retailerId),
  );

  useEffect(() => {
    const sync = () => setSelected(loadPreferredPaymentMethod(retailerId));
    sync();
    window.addEventListener(CHANGE_EVENT, sync);
    return () => window.removeEventListener(CHANGE_EVENT, sync);
  }, [retailerId]);

  const select = useCallback(
    (id: PaymentOptionId) => {
      savePreferredPaymentMethod(retailerId, id);
      setSelected(id);
      window.dispatchEvent(new Event(CHANGE_EVENT));
    },
    [retailerId],
  );

  return { selected, select };
}

const logoSurface =
  'flex items-center justify-center rounded-lg border border-border/60 bg-[hsl(var(--payment-logo-surface))]';

const BrandLogo = ({ src, alt, className }: { src: string; alt: string; className?: string }) => (
  <img src={src} alt={alt} loading="lazy" className={cn('h-full w-full object-contain', className)} />
);

const OPTION_MARK: Record<PaymentOptionId, ReactNode> = {
  upi: <BrandLogo src={upiLogo.url} alt="UPI" />,
  google_pay: <BrandLogo src={googlePayLogo.url} alt="Google Pay" />,
  phonepe: <BrandLogo src={phonePeLogo.url} alt="PhonePe" />,
  paytm: <BrandLogo src={paytmLogo.url} alt="Paytm" />,
  credit_card: <CreditCard className="h-5 w-5 text-primary" aria-hidden />,
  debit_card: <CreditCard className="h-5 w-5 text-primary" aria-hidden />,
  net_banking: <Landmark className="h-5 w-5 text-primary" aria-hidden />,
  wallet: <Wallet className="h-5 w-5 text-primary" aria-hidden />,
};

const CARD_NETWORKS = [
  { src: visaLogo.url, alt: 'Visa' },
  { src: mastercardLogo.url, alt: 'Mastercard' },
  { src: rupayLogo.url, alt: 'RuPay' },
];

const GROUP_COLUMNS: Record<PaymentGroupId, string> = {
  upi: 'grid-cols-2',
  card: 'grid-cols-2',
  netbanking: 'grid-cols-1',
  wallet: 'grid-cols-1',
};

interface PaymentMethodsSectionProps {
  retailerId: string;
  /** In the cart: show the chosen method in one line, with the list behind "Change". */
  collapsible?: boolean;
  className?: string;
  action?: ReactNode;
}

const PaymentMethodsSection = ({ retailerId, collapsible = false, className, action }: PaymentMethodsSectionProps) => {
  const { selected, select } = usePreferredPaymentMethod(retailerId);
  const [open, setOpen] = useState(!collapsible);
  const options = availableOptions();
  const groups = PAYMENT_GROUPS.filter((group) => options.some((o) => o.group === group.id));
  const chosen = findOption(selected);

  if (groups.length === 0) return null;

  return (
    <section
      aria-labelledby="payment-methods-heading"
      className={cn('rounded-2xl border border-border/70 bg-card p-3 shadow-card sm:p-5', className)}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="payment-methods-heading" className="text-sm font-semibold text-foreground sm:text-base">
            {collapsible ? 'Payment Method' : 'Payment Methods'}
          </h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground sm:text-xs">
            {collapsible
              ? chosen
                ? `${chosen.label} selected`
                : 'No payment method selected yet'
              : 'Choose your preferred payment method for a seamless checkout experience.'}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
        {collapsible ? (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-border px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {chosen ? 'Change' : 'Choose'}
            <ChevronDown size={12} className={cn('transition-transform duration-200', open && 'rotate-180')} />
          </button>
        ) : (
          chosen && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-[10px] font-semibold text-primary">
              <Check size={10} /> {chosen.label}
            </span>
          )
        )}
        {action}
        </div>
      </div>

      {open && (
        <div role="radiogroup" aria-labelledby="payment-methods-heading" className="mt-3 space-y-3 animate-fade-in sm:mt-4">
          {groups.map((group) => (
            <div key={group.id}>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-xs font-semibold text-foreground">{group.title}</h3>
                  <p className="text-[10px] text-muted-foreground">{group.description}</p>
                </div>
                {group.id === 'card' && (
                  <div className="flex shrink-0 items-center gap-1" aria-label="Accepted card networks">
                    {CARD_NETWORKS.map((network) => (
                      <span key={network.alt} className={cn(logoSurface, 'h-6 w-10 p-1')}>
                        <BrandLogo src={network.src} alt={network.alt} />
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className={cn('grid gap-2', GROUP_COLUMNS[group.id])}>
                {options
                  .filter((option) => option.group === group.id)
                  .map((option) => {
                    const isSelected = option.id === selected;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => select(option.id)}
                        className={cn(
                          'group relative flex items-center gap-2 rounded-xl border p-2.5 text-left transition-all duration-200',
                          'hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-card active:translate-y-0',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
                          isSelected
                            ? 'border-primary bg-primary/5 shadow-card ring-1 ring-primary'
                            : 'border-border/70 bg-card',
                        )}
                      >
                        <span className={cn(logoSurface, 'h-9 w-10 shrink-0 p-1')}>{OPTION_MARK[option.id]}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-xs font-semibold leading-tight text-foreground">{option.label}</span>
                          <span className="block truncate text-[10px] text-muted-foreground">{option.hint}</span>
                        </span>
                        <span
                          aria-hidden
                          className={cn(
                            'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-all duration-200',
                            isSelected
                              ? 'scale-100 border-primary bg-primary text-primary-foreground'
                              : 'scale-90 border-border bg-card text-transparent',
                          )}
                        >
                          <Check size={10} strokeWidth={3} />
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}

          <p className="flex items-start gap-1.5 rounded-xl bg-muted px-2.5 py-2 text-[10px] leading-snug text-muted-foreground">
            <ShieldCheck size={12} className="mt-px shrink-0 text-primary" aria-hidden />
            Nothing is charged at this step. Payment starts only after you confirm your order, and your card details are never stored here.
          </p>
        </div>
      )}
    </section>
  );
};

export default PaymentMethodsSection;
