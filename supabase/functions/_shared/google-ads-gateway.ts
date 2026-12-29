// Calls the existing Lovable Google Ads connector gateway. No OAuth lives here: Lovable holds and refreshes the Google login.
//
// Only a short list of Google Ads REST call shapes can be sent (searches, mutates, account listing, location suggestions).
// Verified in this repo: the gateway pattern (URL + "Authorization: Bearer LOVABLE_API_KEY" + "X-Connection-Api-Key") is the one
// the Zoho Books and Twilio connectors already use.
// NOT verified against the live Google Ads connector (to be confirmed on first real call): the exact path prefix (/v25 or none) and
// that the connector forwards these REST calls. When the first prefix fails with 404 the gateway retries once without a version.

export const GATEWAY_BASE = 'https://connector-gateway.lovable.dev/google_ads';
export const API_VERSION = 'v25';
const TIMEOUT_MS = 25000;
const MAX_PAGES = 5;

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface GatewayKeys { lovableKey: string; adsKey: string }

export class GoogleAdsError extends Error {
  status: number;
  code: string;
  details: string[];
  constructor(message: string, opts: { status?: number; code?: string; details?: string[] } = {}) {
    super(message);
    this.status = opts.status ?? 502;
    this.code = opts.code ?? 'google_ads_error';
    this.details = opts.details ?? [];
  }
}

/** Presence check only: names of anything missing, never values. */
export function readGatewayKeys(env: { get(name: string): string | undefined }): { keys: GatewayKeys | null; missing: string[] } {
  const lovableKey = env.get('LOVABLE_API_KEY') || '';
  const adsKey = env.get('GOOGLE_ADS_API_KEY') || '';
  const missing: string[] = [];
  if (!lovableKey) missing.push('LOVABLE_API_KEY');
  if (!adsKey) missing.push('GOOGLE_ADS_API_KEY');
  return { keys: missing.length ? null : { lovableKey, adsKey }, missing };
}

// The only call shapes that may leave this module.
const ALLOWED: { method: 'GET' | 'POST'; path: RegExp }[] = [
  { method: 'GET', path: /^\/customers:listAccessibleCustomers$/ },
  { method: 'POST', path: /^\/customers\/\d{10}\/googleAds:search$/ },
  { method: 'POST', path: /^\/customers\/\d{10}\/googleAds:mutate$/ },
  { method: 'POST', path: /^\/geoTargetConstants:suggest$/ },
];

const stripVersion = (path: string) => path.replace(/^\/v\d+/, '');

export interface GatewayOptions {
  fetcher?: Fetcher;
  loginCustomerId?: string | null;
}

export function createGateway(keys: GatewayKeys, options: GatewayOptions = {}) {
  const fetcher: Fetcher = options.fetcher ?? ((u, i) => fetch(u, i));
  let prefix: string | null = null; // working version prefix once discovered ('' means none)

  const redact = (text: string): string => {
    let out = text;
    for (const secret of [keys.lovableKey, keys.adsKey]) if (secret) out = out.split(secret).join('[removed]');
    return out.replace(/\s+/g, ' ').slice(0, 500);
  };

  const parseError = (status: number, text: string): GoogleAdsError => {
    let message = `Google Ads request failed (HTTP ${status})`;
    const details: string[] = [];
    let code = 'google_ads_error';
    try {
      const body = JSON.parse(text);
      const err = body?.error ?? body;
      if (err?.message) message = String(err.message);
      if (err?.status) code = String(err.status);
      for (const d of Array.isArray(err?.details) ? err.details : []) {
        for (const e of Array.isArray(d?.errors) ? d.errors : []) {
          const key = e?.errorCode ? Object.entries(e.errorCode).map(([k, v]) => `${k}=${v}`).join(',') : '';
          details.push(`${key ? `[${key}] ` : ''}${e?.message ?? ''}`.trim());
        }
      }
    } catch {
      if (text) message = text;
    }
    return new GoogleAdsError(redact(message), { status, code, details: details.slice(0, 5).map(redact) });
  };

  const send = async (method: 'GET' | 'POST', path: string, body?: unknown, loginCustomerId?: string | null) => {
    if (!ALLOWED.some(a => a.method === method && a.path.test(stripVersion(path)))) {
      throw new GoogleAdsError('Blocked: this Google Ads call shape is not allowed', { status: 500, code: 'blocked_call' });
    }
    const headers: Record<string, string> = {
      'Authorization': `Bearer ${keys.lovableKey}`,
      'X-Connection-Api-Key': keys.adsKey,
      'Content-Type': 'application/json',
    };
    if (loginCustomerId) headers['login-customer-id'] = loginCustomerId;
    let res: Response;
    try {
      res = await fetcher(`${GATEWAY_BASE}${path}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new GoogleAdsError(redact(`Could not reach the Google Ads connector: ${(e as Error).message}`), { status: 502, code: 'unreachable' });
    }
    const text = await res.text();
    if (!res.ok) throw parseError(res.status, text);
    try { return text ? JSON.parse(text) : {}; } catch { throw new GoogleAdsError('Google Ads returned a reply that is not JSON', { status: 502, code: 'bad_reply' }); }
  };

  /** Try the versioned path first, once without a version if the gateway answers 404. */
  const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const login = options.loginCustomerId ?? null;
    if (prefix !== null) return send(method, `${prefix}${path}`, body, login);
    try {
      const out = await send(method, `/${API_VERSION}${path}`, body, login);
      prefix = `/${API_VERSION}`;
      return out;
    } catch (e) {
      if (e instanceof GoogleAdsError && e.status === 404) {
        const out = await send(method, path, body, login);
        prefix = '';
        return out;
      }
      throw e;
    }
  };

  return {
    listAccessibleCustomers: async (): Promise<string[]> => {
      const data = await call('GET', '/customers:listAccessibleCustomers');
      return (Array.isArray(data?.resourceNames) ? data.resourceNames : []).map((n: string) => String(n).replace(/^customers\//, ''));
    },
    /** Read-only GAQL. Follows pages up to a safe limit. */
    search: async (customerId: string, query: string): Promise<{ rows: any[]; truncated: boolean }> => {
      const rows: any[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const data = await call('POST', `/customers/${customerId}/googleAds:search`, { query, ...(pageToken ? { pageToken } : {}) }); // no pageSize: current API versions reject it (fixed page of 10000 rows)
        rows.push(...(Array.isArray(data?.results) ? data.results : []));
        pageToken = data?.nextPageToken;
        if (!pageToken) return { rows, truncated: false };
      }
      return { rows, truncated: true };
    },
    /** GoogleAdsService.Mutate. `validateOnly` asks Google to check the request without creating anything. */
    mutate: async (customerId: string, mutateOperations: unknown[], validateOnly: boolean): Promise<any> =>
      call('POST', `/customers/${customerId}/googleAds:mutate`, { mutateOperations, partialFailure: false, validateOnly }),
    suggestGeoTargets: async (query: string, countryCode = 'IN'): Promise<any> =>
      call('POST', '/geoTargetConstants:suggest', { locale: 'en', countryCode, locationNames: { names: [query] } }),
    workingPrefix: () => prefix,
  };
}

export type Gateway = ReturnType<typeof createGateway>;
