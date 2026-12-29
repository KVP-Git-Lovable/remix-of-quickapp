import { customerPortalSupabase } from '@/integrations/supabase/portal-client';
import type { CustomerPortalUser } from '@/lib/portalShop';

/** The ten digits of an Indian mobile number, or null. */
export const mobileDigits = (typed: string): string | null =>
  typed.replace(/\D/g, '').match(/^(?:0|91)?([6-9]\d{9})$/)?.[1] ?? null;

export interface ShopChoice { id: string; name: string; address: string | null; organization?: string | null }

export type LoginAnswer =
  | { status: 'ok'; pass?: string; shop?: CustomerPortalUser }
  | { status: 'choose'; ticket: string; shops: ShopChoice[] }
  | { status: 'wait'; seconds: number }
  | { status: 'wrong'; tries_left: number }
  | { status: 'no_tries_left' | 'expired' | 'too_many' | 'busy' | 'not_a_mobile' | 'not_set_up' | 'invalid' | 'failed' | 'offline' };

async function ask(body: Record<string, unknown>): Promise<LoginAnswer> {
  const { data, error } = await customerPortalSupabase.functions.invoke('portal-login', { body });
  if (!error) return data as LoginAnswer;
  const answer = await (error.context as Response | undefined)?.json?.().catch(() => null);
  return answer?.status ? answer : { status: error.name === 'FunctionsFetchError' ? 'offline' : 'failed' };
}

export const sendCode = (phone: string) => ask({ action: 'send', phone });
export const checkCode = (phone: string, code: string) => ask({ action: 'check', phone, code });
export const chooseShop = (ticket: string, shop: string) => ask({ action: 'choose', ticket, shop });

/** What the shop is told; null when there is nothing to tell. */
export function loginProblem(answer: LoginAnswer): string | null {
  switch (answer.status) {
    case 'ok':
    case 'choose':
      return null;
    case 'wait':
      return `Please wait ${answer.seconds} seconds before asking for a new code.`;
    case 'wrong':
      return `That code is not right. You can try ${answer.tries_left} more ${answer.tries_left === 1 ? 'time' : 'times'}.`;
    case 'no_tries_left':
      return 'That code is not right, and it cannot be tried again. Please ask for a new code.';
    case 'expired':
      return 'This code no longer works. Please ask for a new code.';
    case 'too_many':
      return 'Too many codes were asked for. Please try again later.';
    case 'busy':
      return 'We cannot send codes right now. Please try again later.';
    case 'not_a_mobile':
      return 'Please enter a valid 10-digit mobile number.';
    case 'not_set_up':
      return 'Login codes are not switched on yet. Please contact your supplier.';
    case 'offline':
      return 'No connection. Please check your internet and try again.';
    default:
      return 'Something went wrong. Please try again.';
  }
}
