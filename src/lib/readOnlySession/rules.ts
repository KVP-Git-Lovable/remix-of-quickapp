/**
 * What a read-only test session lets the browser send to the backend.
 *
 * Pure rules, no browser objects: `guard.ts` applies them to every request.
 * When in doubt the answer is "hold back": only a request known to be a read
 * goes out, and only when its address is written the plain way.
 *
 *  - Tables: reading passes. PostgREST runs GET and HEAD in a transaction the
 *    database keeps read-only. Every other method is held back. That is also
 *    what keeps Tally out: its jobs are queued by database triggers on tables
 *    such as retailers, orders and retailer_payment_collections, so no write
 *    means no job.
 *  - Database functions (RPC): the app calls them with POST, where a function
 *    may write. The guard sends them as GET instead, and PostgREST then runs
 *    the function in a read-only transaction: one that only reads answers as
 *    usual, one that writes is refused by the database itself. So no list of
 *    "safe" functions has to be kept.
 *  - Server functions: all held back. They run with full rights and can write,
 *    send messages or call paid services. `READ_ONLY_SERVER_FUNCTIONS` holds
 *    the exceptions.
 *  - Files: downloads, lists and signed links pass; uploads, moves and
 *    deletions are held back.
 *  - Accounts: signing in with a password, renewing the session, reading the
 *    user and signing out of this browser pass; everything else is held back,
 *    also a sign-out that would end the account's sessions on other devices.
 */

export type Area = 'table' | 'database function' | 'server function' | 'file' | 'account' | 'other';

export type Decision =
  | { action: 'pass' }
  /** A database function called with POST: to be sent as a read (GET). */
  | { action: 'read-function'; fn: string }
  | { action: 'hold'; area: Area; what: string };

const PASS: Decision = { action: 'pass' };
const hold = (area: Area, what: string): Decision => ({ action: 'hold', area, what });

/**
 * Server functions a read-only session may call. Empty on purpose: add a name
 * only after reading that function's code and finding that it writes nothing
 * and calls no outside service.
 */
export const READ_ONLY_SERVER_FUNCTIONS: ReadonlySet<string> = new Set<string>();

const BACKEND_DOMAINS = ['.supabase.co', '.supabase.in'];
const API_ROOTS = ['/rest/v1', '/auth/v1', '/storage/v1', '/functions/v1', '/realtime/v1', '/graphql/v1'];

/** A host name in lower case, without the dot a full name may end with. */
export const plainHost = (host: string): string => host.toLowerCase().replace(/\.+$/, '');

/** The part of `pathname` after `root`, or null when it is not under it. */
function under(pathname: string, root: string): string | null {
  if (pathname === root) return '';
  return pathname.startsWith(`${root}/`) ? pathname.slice(root.length) : null;
}

/** The parts of a path, each decoded, empty ones dropped. */
function parts(path: string): string[] {
  return path.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
}

/**
 * True for a request to the backend: any Supabase project, the hosts named in
 * `extraHosts`, and any other host addressed through the backend's own paths.
 * The path is read the lenient way here (decoded, doubled slashes dropped), so
 * an address written in an unusual way is still treated as the backend's;
 * `decide` then holds it back, because it passes only plainly written ones.
 */
export function isBackendRequest(url: URL, extraHosts: readonly string[] = []): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = plainHost(url.hostname);
  if (BACKEND_DOMAINS.some((domain) => host.endsWith(domain))) return true;
  if (extraHosts.includes(host)) return true;
  const lenientPath = `/${parts(url.pathname).join('/')}`;
  return API_ROOTS.some((root) => under(lenientPath, root) !== null);
}

const TABLE_WORDS: Record<string, string> = {
  POST: 'add to',
  PATCH: 'change in',
  PUT: 'replace in',
  DELETE: 'remove from',
};

function decideData(verb: string, reading: boolean, rest: string): Decision {
  const [first, second] = parts(rest);
  if (first === 'rpc') {
    if (!second) return hold('database function', 'a function without a name');
    if (reading) return PASS;
    if (verb === 'POST') return { action: 'read-function', fn: second };
    return hold('database function', second);
  }
  if (reading) return PASS;
  return hold('table', `${TABLE_WORDS[verb] ?? `${verb} on`} ${first ?? 'the database'}`);
}

const SIGN_IN_KINDS = new Set(['password', 'refresh_token']);
const ACCOUNT_READS = new Set([
  '/user',
  '/settings',
  '/health',
  '/.well-known/jwks.json',
  '/.well-known/openid-configuration',
]);
const ACCOUNT_WORDS: Record<string, string> = {
  '/signup': 'new account',
  '/recover': 'password reset message',
  '/user': 'change of password or account details',
  '/otp': 'sign-in code',
  '/magiclink': 'sign-in link',
  '/verify': 'check of a sign-in code',
  '/invite': 'invitation',
  '/resend': 'second confirmation message',
};

/** The one value of a setting in the address, or '' when it is missing or given twice. */
function only(query: URLSearchParams, name: string): string {
  const values = query.getAll(name);
  return values.length === 1 ? values[0] : '';
}

function decideAccount(verb: string, rest: string, query: URLSearchParams): Decision {
  const path = rest.replace(/\/+$/, '');
  if (verb === 'POST' && path === '/token') {
    const kind = only(query, 'grant_type');
    return SIGN_IN_KINDS.has(kind) ? PASS : hold('account', `sign-in of the kind "${kind || 'unknown'}"`);
  }
  if (verb === 'POST' && path === '/logout') {
    // Only the sign-out of this browser. Without "local" the server ends every
    // session of the account, on every device. Held back, the client library
    // still forgets its own session, so the person is signed out here.
    return only(query, 'scope') === 'local' ? PASS : hold('account', 'sign-out on every device');
  }
  if (verb === 'GET' && ACCOUNT_READS.has(path)) return PASS;
  return hold('account', ACCOUNT_WORDS[path] ?? `${verb} ${path || '/'}`);
}

const FILE_WORDS: Record<string, string> = {
  POST: 'upload to',
  PUT: 'replace in',
  PATCH: 'upload to',
  DELETE: 'remove from',
};
const NOT_A_FOLDER = new Set(['move', 'copy', 'upload', 'sign', 'list', 'list-v2']);

/**
 * Storage requests that are sent with POST and still change nothing. Read
 * from the address exactly as written (nothing decoded, no empty part):
 *  - a signed link: object/sign/<folder> or object/sign/<folder>/<file>;
 *  - a list: object/list/<folder> or object/list-v2/<folder>, and nothing
 *    after it. With more behind it the server takes "list" for the name of a
 *    folder and the request for an upload into it.
 */
function readsByPost(rest: string): boolean {
  const written = rest.split('/').slice(1);
  if (written.length < 3 || !written.every(Boolean) || written[0] !== 'object') return false;
  if (written[1] === 'sign') return true;
  return (written[1] === 'list' || written[1] === 'list-v2') && written.length === 3;
}

function decideFile(verb: string, reading: boolean, rest: string): Decision {
  if (reading) return PASS;
  if (verb === 'POST' && readsByPost(rest)) return PASS;
  const [kind, second] = parts(rest);
  const place = kind === 'object' && second !== undefined && !NOT_A_FOLDER.has(second)
    ? `folder ${second}`
    : [kind, second].filter(Boolean).join('/') || 'storage';
  return hold('file', `${FILE_WORDS[verb] ?? verb} ${place}`);
}

function decideServerFunction(name: string | undefined): Decision {
  if (name && READ_ONLY_SERVER_FUNCTIONS.has(name)) return PASS;
  return hold('server function', name ?? 'a function without a name');
}

/** What to do with a request that `isBackendRequest` said is for the backend. */
export function decide(method: string, url: URL): Decision {
  const verb = method.toUpperCase();
  const reading = verb === 'GET' || verb === 'HEAD';

  if (plainHost(url.hostname).endsWith('.functions.supabase.co')) {
    return decideServerFunction(parts(url.pathname)[0]);
  }

  const data = under(url.pathname, '/rest/v1');
  if (data !== null) return decideData(verb, reading, data);

  const account = under(url.pathname, '/auth/v1');
  if (account !== null) return decideAccount(verb, account, url.searchParams);

  const file = under(url.pathname, '/storage/v1');
  if (file !== null) return decideFile(verb, reading, file);

  const serverFunction = under(url.pathname, '/functions/v1');
  if (serverFunction !== null) return decideServerFunction(parts(serverFunction)[0]);

  if (under(url.pathname, '/realtime/v1') !== null) return reading ? PASS : hold('other', 'live message');
  if (under(url.pathname, '/graphql/v1') !== null) return reading ? PASS : hold('other', 'GraphQL request');

  return hold('other', `${verb} ${url.pathname}`);
}

/** A list among the values of a function call, with its JSON text. */
export type ListValue = { name: string; json: string };

export type ArgsAsQuery =
  | { ok: true; pairs: Array<[string, string]>; leftOut: string[]; lists: ListValue[] }
  | { ok: false; why: string };

/** Names PostgREST keeps for itself in the address of a read. */
const RESERVED_NAMES = new Set(['select', 'order', 'limit', 'offset', 'columns', 'on_conflict', 'and', 'or', 'not']);

/** PostgREST reads a value that starts like this as a filter, not as a value for the function. */
const READS_AS_FILTER =
  /^(not\.)?(eq|neq|gt|gte|lt|lte|like|ilike|match|imatch|in|is|isdistinct|fts|plfts|phfts|wfts|cs|cd|ov|sl|sr|nxr|nxl|adj)(\([^)]*\))?\./;

type Scalar = string | number | boolean | null;

const isScalar = (value: unknown): value is Scalar =>
  value === null ||
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value));

/** A list the way the database writes one: {"a","b"}. */
function databaseList(items: readonly Scalar[]): string {
  const written = items.map((item) => {
    if (item === null) return 'NULL';
    if (typeof item === 'string') return `"${item.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    return String(item);
  });
  return `{${written.join(',')}}`;
}

/**
 * Turns the values of a database function call (the JSON body of the POST)
 * into the name/value pairs of a read. Answers `ok: false` when the call
 * cannot be written as a read without changing its meaning.
 *
 * An empty value (null) has no form in an address and is left out; `leftOut`
 * names them. That is the same thing only for a function that treats a missing
 * value as empty, so the guard records such a read as not exact.
 *
 * A list is written as JSON (`["a","b"]`), which is what the function gets in
 * a normal call when it takes JSON or text. A function that takes a list of
 * the database's own kind rejects that; the guard then names that value in
 * `asDatabaseList` and it is written the database's way (`{"a","b"}`).
 */
export function argsToQuery(args: unknown, asDatabaseList: ReadonlySet<string> = new Set()): ArgsAsQuery {
  if (args === null || args === undefined) return { ok: true, pairs: [], leftOut: [], lists: [] };
  if (typeof args !== 'object' || Array.isArray(args)) return { ok: false, why: 'its values have no names' };

  const pairs: Array<[string, string]> = [];
  const leftOut: string[] = [];
  const lists: ListValue[] = [];

  for (const [name, value] of Object.entries(args)) {
    if (value === undefined) continue;
    if (RESERVED_NAMES.has(name)) return { ok: false, why: `a value named "${name}" cannot be sent in a read` };
    if (value === null) {
      leftOut.push(name);
    } else if (typeof value === 'string') {
      if (READS_AS_FILTER.test(value)) return { ok: false, why: `the value of "${name}" would be read as a filter` };
      pairs.push([name, value]);
    } else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      pairs.push([name, String(value)]);
    } else if (Array.isArray(value) && value.every(isScalar)) {
      const json = JSON.stringify(value);
      lists.push({ name, json });
      pairs.push([name, asDatabaseList.has(name) ? databaseList(value) : json]);
    } else if (typeof value === 'object') {
      pairs.push([name, JSON.stringify(value)]);
    } else {
      return { ok: false, why: `the value of "${name}" cannot be written as text` };
    }
  }
  return { ok: true, pairs, leftOut, lists };
}
