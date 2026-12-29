/**
 * Applies the rules of a read-only test session (`rules.ts`) to everything the
 * page sends: `fetch`, XMLHttpRequest and `navigator.sendBeacon`.
 *
 * A request that is held back never leaves the browser. With `fetch`, which
 * is all the app and the Supabase client use, the caller gets an ordinary
 * "refused" answer (HTTP 403 with a JSON error), never a network error: code
 * that sees a network error may keep the change to send it later. With
 * XMLHttpRequest, which no code of the app uses for the backend, `send` throws.
 *
 * What was held back is kept in `window.__readOnlySession` and announced with
 * the `read-only-session` event, so a person or a test can see what the app
 * tried to save.
 */
import { argsToQuery, decide, isBackendRequest, plainHost, type Area } from './rules';

export interface HeldBack {
  at: string;
  area: Area;
  what: string;
  method: string;
  path: string;
}

export interface ReadOnlySessionState {
  readonly active: true;
  /** Changes the app tried to make (the newest 500). */
  heldBack: HeldBack[];
  heldBackCount: number;
  /**
   * Function calls that could not be sent as a read (the newest 500). Nothing
   * went out for them; whether they would have read or saved is not known.
   */
  couldNotRead: HeldBack[];
  couldNotReadCount: number;
  /**
   * Function calls that went out without an empty value the app gave (the
   * newest 500). Such a read is the same call only when the function takes a
   * missing value as empty.
   */
  sentWithoutEmpty: HeldBack[];
  /** Requests to the backend that did not go through the guard. Must stay empty. */
  slippedPast: string[];
}

export interface ReadOnlyGuard {
  state: ReadOnlySessionState;
  /** Takes the guard off again. For tests. */
  remove: () => void;
}

export const READ_ONLY_EVENT = 'read-only-session';
export const READ_ONLY_CODE = 'READ_ONLY_SESSION';

const KEPT = 500;
/** A read whose address would be longer than this is not sent: the server would cut it off. */
const LONGEST_ADDRESS = 6000;
/** The database's words when it refuses a write in a read-only transaction. */
const REFUSED_BY_DATABASE = /read-only transaction/i;
/** An answer longer than this is data, not the error message of a function. */
const LONGEST_ERROR_ANSWER = 4000;

type Fetch = typeof globalThis.fetch;
type FetchInput = Parameters<Fetch>[0];
type FetchInit = Parameters<Fetch>[1];
type Target = { method: string; url: URL };

type GuardedGlobal = typeof globalThis & {
  __readOnlyGuard?: ReadOnlyGuard;
  __readOnlySession?: ReadOnlySessionState;
};

const isRequest = (input: FetchInput): input is Request =>
  typeof input === 'object' && input !== null && 'method' in input && 'url' in input;

function refusal(message: string, target: Target): Response {
  const body = target.method === 'HEAD'
    ? null
    : JSON.stringify({
        code: READ_ONLY_CODE,
        message,
        msg: message,
        error: message,
        details: `${target.method} ${target.url.pathname}`,
        hint: null,
      });
  return new Response(body, {
    status: 403,
    statusText: 'Forbidden',
    headers: { 'Content-Type': 'application/json', 'X-Read-Only-Session': 'held-back' },
  });
}

type Problem = { code?: string; message: string; text: string };

/** What an answer of the backend says went wrong. */
async function problemOf(response: Response): Promise<Problem> {
  let text = '';
  try {
    text = await response.clone().text();
    const body: unknown = JSON.parse(text);
    if (typeof body === 'object' && body !== null) {
      return {
        code: 'code' in body && typeof body.code === 'string' ? body.code : undefined,
        message: 'message' in body && typeof body.message === 'string' ? body.message : '',
        text,
      };
    }
  } catch {
    // Not JSON: no code to read.
  }
  return { message: '', text };
}

/**
 * True when an answer that looks fine is a function's own report that the
 * database refused its write: the function caught the refusal and answered
 * with its own error. Long answers are data and are not read for this.
 */
async function reportsRefusedWrite(response: Response): Promise<boolean> {
  if (Number(response.headers.get('content-length') ?? Number.NaN) > LONGEST_ERROR_ANSWER) return false;
  try {
    const text = await response.clone().text();
    return text.length <= LONGEST_ERROR_ANSWER && REFUSED_BY_DATABASE.test(text);
  } catch {
    return false;
  }
}

export function installReadOnlyGuard(options: {
  extraHosts?: readonly string[];
  /** The message the app gets for a change that was held back. */
  notSaved?: (what: string) => string;
} = {}): ReadOnlyGuard {
  const scope = globalThis as GuardedGlobal;
  if (scope.__readOnlyGuard) return scope.__readOnlyGuard;

  const extraHosts = (options.extraHosts ?? []).map(plainHost);
  const notSaved = options.notSaved ?? ((what: string) => `Read-only test session: not saved (${what}).`);
  const state: ReadOnlySessionState = {
    active: true,
    heldBack: [],
    heldBackCount: 0,
    couldNotRead: [],
    couldNotReadCount: 0,
    sentWithoutEmpty: [],
    slippedPast: [],
  };
  const network: Fetch = scope.fetch.bind(scope);
  const undo: Array<() => void> = [];

  const announce = (): void => {
    if (typeof scope.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      scope.dispatchEvent(new CustomEvent(READ_ONLY_EVENT, { detail: state }));
    }
  };

  const keep = (list: HeldBack[], area: Area, what: string, target: Target): void => {
    list.push({ at: new Date().toISOString(), area, what, method: target.method, path: target.url.pathname });
    if (list.length > KEPT) list.shift();
  };

  const holdBack = (area: Area, what: string, target: Target): string => {
    keep(state.heldBack, area, what, target);
    state.heldBackCount += 1;
    console.warn(`[read-only session] held back: ${what} (${target.method} ${target.url.pathname})`);
    announce();
    return notSaved(what);
  };

  const cannotRead = (fn: string, why: string, target: Target): Response => {
    keep(state.couldNotRead, 'database function', `${fn}: ${why}`, target);
    state.couldNotReadCount += 1;
    console.warn(`[read-only session] could not read ${fn}: ${why}`);
    announce();
    return refusal(`Read-only test session: ${fn} cannot be read here, ${why}.`, target);
  };

  const describe = (address: string, method: string): Target | null => {
    try {
      return { method: method.toUpperCase(), url: new URL(address, scope.location?.href) };
    } catch {
      return null;
    }
  };

  // Requests the guard let through, by address, so that a request it never saw
  // can be told apart (see the check at the end).
  const letThrough = new Map<string, number>();
  let counting = false;
  const addressKey = (url: URL): string => `${url.origin}${url.pathname}${url.search}`;
  const passed = (url: URL): void => {
    if (counting) letThrough.set(addressKey(url), (letThrough.get(addressKey(url)) ?? 0) + 1);
  };

  /**
   * Sends a database function call as a read. The database then keeps the
   * transaction read-only, so a function that tries to write is refused there.
   */
  const readFunction = async (
    fn: string,
    target: Target,
    input: FetchInput,
    init: FetchInit,
  ): Promise<Response> => {
    let text: string | null = null;
    if (init?.body !== undefined && init.body !== null) {
      if (typeof init.body !== 'string') return cannotRead(fn, 'its values are not plain text', target);
      text = init.body;
    } else if (isRequest(input)) {
      text = await input.clone().text();
    }

    let args: unknown = {};
    if (text) {
      try {
        args = JSON.parse(text);
      } catch {
        return cannotRead(fn, 'its values are not JSON', target);
      }
    }

    const headers = new Headers(isRequest(input) ? input.headers : undefined);
    if (init?.headers) new Headers(init.headers).forEach((value, name) => headers.set(name, value));
    if (/params=single-object/.test(headers.get('prefer') ?? '')) {
      return cannotRead(fn, 'it takes all its values as one object', target);
    }
    headers.delete('content-type');
    headers.delete('content-length');
    const schema = headers.get('content-profile');
    if (schema) {
      headers.set('accept-profile', schema);
      headers.delete('content-profile');
    }
    const signal = init?.signal ?? (isRequest(input) ? input.signal : undefined);

    // A list goes out as JSON first. A function that takes a list of the
    // database's own kind refuses that and names the list in its answer; that
    // one is then written the database's way and the read is sent again.
    const asDatabaseList = new Set<string>();
    for (;;) {
      const query = argsToQuery(args, asDatabaseList);
      if (query.ok === false) return cannotRead(fn, query.why, target);

      const address = new URL(target.url.href);
      for (const [name, value] of query.pairs) address.searchParams.append(name, value);
      if (address.href.length > LONGEST_ADDRESS) return cannotRead(fn, 'its values are too long for a read', target);

      passed(address);
      const response = await network(address.href, { method: 'GET', headers, signal: signal ?? undefined });

      if (response.ok) {
        if (query.leftOut.length > 0) {
          keep(state.sentWithoutEmpty, 'database function', `${fn}: ${query.leftOut.join(', ')}`, target);
        }
        // The function caught the database's refusal and reports it itself.
        if (await reportsRefusedWrite(response)) holdBack('database function', fn, target);
        return response;
      }

      const problem = await problemOf(response);
      // 25006: the function tried to write and the database refused, as intended.
      if (problem.code === '25006') return refusal(holdBack('database function', fn, target), target);
      // The same refusal, passed on by the function in an error of its own.
      if (REFUSED_BY_DATABASE.test(problem.text)) {
        holdBack('database function', fn, target);
        return response;
      }
      // PGRST202, PGRST203: no function, or more than one, takes this set of
      // values, because an empty one had to be left out.
      if ((problem.code === 'PGRST202' || problem.code === 'PGRST203') && query.leftOut.length > 0) {
        return cannotRead(fn, `it needs an empty value for ${query.leftOut.join(', ')}`, target);
      }
      // 22P02: a value was written the wrong way for this function. When the
      // answer quotes one of the lists, that list is the one.
      if (problem.code === '22P02') {
        const refused = query.lists.filter(
          (list) => !asDatabaseList.has(list.name) && problem.message.includes(`"${list.json}"`),
        );
        if (refused.length === 1) {
          asDatabaseList.add(refused[0].name);
          continue;
        }
        if (refused.length > 1) {
          const names = refused.map((list) => list.name).join(' and ');
          return cannotRead(fn, `${names} hold the same list, and which of them the database refused cannot be told`, target);
        }
      }
      return response;
    }
  };

  const guardedFetch = (async (input: FetchInput, init?: FetchInit): Promise<Response> => {
    const target = describe(
      isRequest(input) ? input.url : String(input),
      init?.method ?? (isRequest(input) ? input.method : 'GET'),
    );
    if (!target || !isBackendRequest(target.url, extraHosts)) return network(input, init);

    const decision = decide(target.method, target.url);
    if (decision.action === 'hold') return refusal(holdBack(decision.area, decision.what, target), target);
    if (decision.action === 'read-function') return readFunction(decision.fn, target, input, init);
    passed(target.url);
    return network(input, init);
  }) as Fetch;

  const realFetch = scope.fetch;
  scope.fetch = guardedFetch;
  undo.push(() => {
    scope.fetch = realFetch;
  });

  // XMLHttpRequest: no code of the app uses it for the backend, a library might.
  const Xhr = scope.XMLHttpRequest;
  if (typeof Xhr === 'function') {
    const open = Xhr.prototype.open;
    const send = Xhr.prototype.send;
    const opened = new WeakMap<XMLHttpRequest, Target>();
    Xhr.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]): void {
      const target = describe(String(url), method);
      if (target) opened.set(this, target);
      else opened.delete(this);
      Reflect.apply(open, this, [method, url, ...rest]);
    };
    Xhr.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null): void {
      const target = opened.get(this);
      if (target && isBackendRequest(target.url, extraHosts)) {
        const decision = decide(target.method, target.url);
        if (decision.action !== 'pass') {
          const message = decision.action === 'hold'
            ? holdBack(decision.area, decision.what, target)
            : holdBack('database function', decision.fn, target);
          throw new DOMException(message, 'NetworkError');
        }
        passed(target.url);
      }
      send.call(this, body);
    };
    undo.push(() => {
      Xhr.prototype.open = open;
      Xhr.prototype.send = send;
    });
  }

  // A beacon is always a POST.
  const nav = scope.navigator;
  if (nav && typeof nav.sendBeacon === 'function') {
    const beacon = nav.sendBeacon;
    const guardedBeacon = (url: string | URL, data?: BodyInit | null): boolean => {
      const target = describe(String(url), 'POST');
      if (target && isBackendRequest(target.url, extraHosts)) {
        const decision = decide('POST', target.url);
        if (decision.action === 'hold') holdBack(decision.area, decision.what, target);
        else holdBack('database function', decision.action === 'read-function' ? decision.fn : 'beacon', target);
        return false;
      }
      return beacon.call(nav, url, data);
    };
    try {
      nav.sendBeacon = guardedBeacon;
      undo.push(() => {
        nav.sendBeacon = beacon;
      });
    } catch {
      // This browser does not let the function be replaced; fetch and XMLHttpRequest stay guarded.
    }
  }

  // A check on the guard itself: the browser's own list of finished requests
  // must hold no request to the backend that did not pass through the guard.
  // One shows up when some code got hold of `fetch` before the guard was put
  // in place. The banner then turns red.
  const Observer = scope.PerformanceObserver;
  if (typeof Observer === 'function') {
    try {
      const observer = new Observer((list) => {
        for (const entry of list.getEntries()) {
          const kind = 'initiatorType' in entry ? entry.initiatorType : '';
          if (kind !== 'fetch' && kind !== 'xmlhttprequest' && kind !== 'beacon') continue;
          let url: URL;
          try {
            url = new URL(entry.name);
          } catch {
            continue;
          }
          if (!isBackendRequest(url, extraHosts)) continue;
          const key = addressKey(url);
          const left = letThrough.get(key) ?? 0;
          if (left > 1) {
            letThrough.set(key, left - 1);
          } else if (left === 1) {
            letThrough.delete(key);
          } else {
            state.slippedPast.push(`${url.origin}${url.pathname}`);
            console.error(`[read-only session] a request went out without the guard: ${url.origin}${url.pathname}`);
            announce();
          }
        }
      });
      observer.observe({ type: 'resource', buffered: true });
      counting = true;
      undo.push(() => observer.disconnect());
    } catch {
      // This browser cannot list its requests: the check is skipped.
    }
  }

  const guard: ReadOnlyGuard = {
    state,
    remove: () => {
      while (undo.length > 0) undo.pop()?.();
      delete scope.__readOnlyGuard;
      delete scope.__readOnlySession;
    },
  };
  scope.__readOnlyGuard = guard;
  scope.__readOnlySession = state;
  return guard;
}
