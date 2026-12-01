import { afterEach, describe, expect, it, vi } from 'vitest';
import { finishLogin, newAccount, rename, startLogin, type Account } from '../src/shared/account';
import { CRM_BATCH_SIZE, DEFAULT_CRM_URL, gameFinishedEvent, isFirstSignIn, reportSignIn, sendCrmEvents, signupEvent, type CrmEnv } from '../worker/crm';

const KEY = 'a'.repeat(64);
const ENV: CrmEnv = { GARISH_CRM_KEY: 'test-crm-key' };
const T0 = 1_800_000_000_000;

/** A CRM that is never really called: records what it was sent and answers as told. */
function fakeCrm(status = 200, body: unknown = { ok: true, contact_id: 'con_1', created: true, duplicate: false }) {
  const calls: { url: string; init: RequestInit; body: any }[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(body), { status });
  });
  return { calls, fetchImpl };
}

/** One full sign-in, exactly as the account object runs it. */
function signIn(account: Account, now: number) {
  const started = startLogin(account, { tokenHash: `t${now}`, codeHash: `c${now}` }, now);
  if (!started.ok) throw new Error(started.error);
  const finished = finishLogin(started.account, { codeHash: `c${now}` }, `session${now}`, now + 1000);
  if (!finished.ok) throw new Error(finished.error);
  return { before: started.account, after: finished.account };
}

afterEach(() => vi.restoreAllMocks());

describe('reporting new players to the Garish Games CRM', () => {
  it('sends one player.signup on the first sign-in', async () => {
    const crm = fakeCrm();
    const { before, after } = signIn(rename(newAccount('pete@example.com', T0), 'Sticky Pete'), T0);
    await reportSignIn(ENV, before, after, KEY, crm.fetchImpl);

    expect(crm.calls).toHaveLength(1);
    expect(crm.calls[0].url).toBe(DEFAULT_CRM_URL);
    expect(crm.calls[0].init.method).toBe('POST');
    expect(crm.calls[0].init.headers).toEqual({ Authorization: 'Bearer test-crm-key', 'Content-Type': 'application/json' });
    expect(crm.calls[0].body).toEqual({ event: 'player.signup', email: 'pete@example.com', name: 'Sticky Pete', idempotency_key: `signup:${KEY}` });
  });

  it('sends nothing on a later sign-in or a new device', async () => {
    const crm = fakeCrm();
    const first = signIn(newAccount('pete@example.com', T0), T0);
    await reportSignIn(ENV, first.before, first.after, KEY, crm.fetchImpl);
    const second = signIn(first.after, T0 + 60 * 60 * 1000);
    await reportSignIn(ENV, second.before, second.after, KEY, crm.fetchImpl);

    expect(isFirstSignIn(first.before, first.after)).toBe(true);
    expect(isFirstSignIn(second.before, second.after)).toBe(false);
    expect(crm.calls).toHaveLength(1);
  });

  it('sends nothing, and says nothing, when no key is set', async () => {
    const crm = fakeCrm();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { before, after } = signIn(newAccount('pete@example.com', T0), T0);
    await reportSignIn({}, before, after, KEY, crm.fetchImpl);

    expect(await sendCrmEvents({ GARISH_CRM_URL: 'https://crm.example/events' }, [signupEvent(after, KEY)], crm.fetchImpl)).toEqual({ sent: false, reason: 'not-configured' });
    expect(crm.fetchImpl).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not break sign-in when the CRM refuses, errors or hangs', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { before, after } = signIn(newAccount('pete@example.com', T0), T0);
    // The sign-in itself has already succeeded before the CRM is ever told.
    expect(after.verifiedAt).toBe(T0 + 1000);

    const refused = fakeCrm(401, { error: 'bad key' });
    await expect(reportSignIn(ENV, before, after, KEY, refused.fetchImpl)).resolves.toBeUndefined();

    const down = vi.fn(async () => {
      throw new TypeError('network down');
    });
    await expect(reportSignIn(ENV, before, after, KEY, down)).resolves.toBeUndefined();

    const timedOut = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.signal).toBeInstanceOf(AbortSignal);
      throw new DOMException('timed out', 'TimeoutError');
    });
    expect(await sendCrmEvents(ENV, [signupEvent(after, KEY)], timedOut)).toEqual({ sent: true, ok: false });

    // One short warning each, and never the key.
    expect(warn).toHaveBeenCalledTimes(3);
    for (const [message] of warn.mock.calls) expect(String(message)).not.toContain('test-crm-key');
  });

  it('uses a configured URL and batches several events', async () => {
    const crm = fakeCrm(200, { ok: true, results: [] });
    const { after } = signIn(newAccount('pete@example.com', T0), T0);
    const events = Array.from({ length: CRM_BATCH_SIZE + 20 }, () => signupEvent(after, KEY, T0));
    await sendCrmEvents({ ...ENV, GARISH_CRM_URL: 'https://crm.example/events' }, events, crm.fetchImpl);

    expect(crm.calls[0].url).toBe('https://crm.example/events');
    expect(crm.calls[0].body.events).toHaveLength(CRM_BATCH_SIZE);
    expect(crm.calls[0].body.events[0]).toEqual({ event: 'player.signup', email: 'pete@example.com', occurred_at: new Date(T0).toISOString(), idempotency_key: `signup:${KEY}` });
  });

  it('sends only an email, a name and game facts: no codes, tokens or sessions', () => {
    const { after } = signIn(rename(newAccount('pete@example.com', T0), 'Sticky Pete'), T0);
    const sent = JSON.stringify([
      signupEvent(after, KEY, T0),
      gameFinishedEvent(after, KEY, { room: 'ABCD', won: true, smuggled: 5, seized: 1, players: 4, endedAt: T0 }),
    ]);
    for (const secret of [`t${T0}`, `c${T0}`, `session${T0}`]) expect(sent).not.toContain(secret);
    expect(JSON.parse(sent)[1]).toEqual({
      event: 'game.finished',
      email: 'pete@example.com',
      name: 'Sticky Pete',
      properties: { won: true, phrases_smuggled: 5, phrases_seized: 1, players: 4, room: 'ABCD' },
      occurred_at: new Date(T0).toISOString(),
      idempotency_key: `game:${KEY}:ABCD:${T0}`,
    });
  });
});
