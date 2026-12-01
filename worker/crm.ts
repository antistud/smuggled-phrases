/**
 * Reports player activity to the Garish Games CRM (garish.us), which keeps one
 * contact per email address. Server side only: the key never reaches the app.
 *
 * Everything here is best effort. Nothing throws into the caller, so the CRM
 * being slow, down or not live yet can never delay or break sign-in or play.
 * With no GARISH_CRM_KEY set the integration does nothing at all.
 *
 * Only an email address, a display name and plain game facts are ever sent:
 * never sign-in codes, tokens, sessions or IP addresses.
 */
import type { Account } from '../src/shared/account';

export interface CrmEnv {
  /** Where events are posted. Defaults to the Garish Games CRM. */
  GARISH_CRM_URL?: string;
  /** Secret: identifies this game to the CRM. Unset means the integration is off. */
  GARISH_CRM_KEY?: string;
}

export const DEFAULT_CRM_URL = 'https://garish.us/api/v1/events';
export const CRM_TIMEOUT_MS = 5000;
/** The CRM accepts at most this many events in one request. */
export const CRM_BATCH_SIZE = 100;

export interface CrmEvent {
  event: string;
  email: string;
  name?: string;
  properties?: Record<string, unknown>;
  /** ISO 8601. */
  occurred_at?: string;
  /** A repeat with the same key is ignored by the CRM. */
  idempotency_key?: string;
}

export type CrmOutcome =
  | { sent: false; reason: 'not-configured' | 'nothing-to-send' }
  | { sent: true; ok: boolean; status?: number; body?: unknown };

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Posts one event, or up to CRM_BATCH_SIZE as a batch. Never throws. A failure
 * is logged as one short warning (without the key) and reported in the result.
 */
export async function sendCrmEvents(env: CrmEnv, events: CrmEvent[], fetchImpl: Fetch = (input, init) => fetch(input, init)): Promise<CrmOutcome> {
  if (!env.GARISH_CRM_KEY) return { sent: false, reason: 'not-configured' };
  if (events.length === 0) return { sent: false, reason: 'nothing-to-send' };
  const batch = events.slice(0, CRM_BATCH_SIZE);
  const what = batch.length === 1 ? batch[0].event : `${batch.length} events`;
  try {
    const res = await fetchImpl(env.GARISH_CRM_URL || DEFAULT_CRM_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.GARISH_CRM_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(batch.length === 1 ? batch[0] : { events: batch }),
      signal: AbortSignal.timeout(CRM_TIMEOUT_MS),
    });
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      /* no JSON body: the status says enough */
    }
    if (!res.ok) console.warn(`Garish CRM: ${what} was refused with HTTP ${res.status}`);
    return { sent: true, ok: res.ok, status: res.status, body };
  } catch (error) {
    const reason = error instanceof Error ? error.name : 'error';
    console.warn(`Garish CRM: ${what} could not be sent (${reason})`);
    return { sent: true, ok: false };
  }
}

/** "player.signup" for an account. `accountId` is the account key, a hash of the email. */
export function signupEvent(account: Account, accountId: string, occurredAt?: number): CrmEvent {
  const event: CrmEvent = { event: 'player.signup', email: account.email, idempotency_key: `signup:${accountId}` };
  if (account.name) event.name = account.name;
  if (occurredAt) event.occurred_at = new Date(occurredAt).toISOString();
  return event;
}

/** True only for the sign-in that verifies an email address for the first time. */
export function isFirstSignIn(before: Account | null, after: Account): boolean {
  return !before?.verifiedAt && !!after.verifiedAt;
}

/**
 * Call after every successful sign-in. Sends "player.signup" the first time an
 * account is verified and does nothing on later sign-ins or new devices.
 */
export async function reportSignIn(env: CrmEnv, before: Account | null, after: Account, accountId: string, fetchImpl?: Fetch): Promise<void> {
  if (!isFirstSignIn(before, after)) return;
  await sendCrmEvents(env, [signupEvent(after, accountId)], fetchImpl);
}

/** What the room knows about one player's finished game. Plain game facts only. */
export interface FinishedGame {
  room: string;
  won: boolean;
  smuggled: number;
  seized: number;
  players: number;
  endedAt: number;
}

export function gameFinishedEvent(account: Account, accountId: string, game: FinishedGame): CrmEvent {
  const event: CrmEvent = {
    event: 'game.finished',
    email: account.email,
    properties: { won: game.won, phrases_smuggled: game.smuggled, phrases_seized: game.seized, players: game.players, room: game.room },
    occurred_at: new Date(game.endedAt).toISOString(),
    idempotency_key: `game:${accountId}:${game.room}:${game.endedAt}`,
  };
  if (account.name) event.name = account.name;
  return event;
}
