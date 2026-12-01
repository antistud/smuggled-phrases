/**
 * Smuggled Phrases rules engine.
 *
 * Pure and deterministic: every function takes a game and returns a new one.
 * No clocks, no randomness, no I/O. Callers pass `now` in and supply an already
 * shuffled draw pile. Offline mode runs it with one player and that player's
 * stripe of the deck; the room server runs it with every player and one pile.
 */
import type { Phrase } from './packs';

/** Default starting hand; a game can choose its own (see settings.ts). */
export const HAND_SIZE = 5;
export const TIMER_MS = 30_000;

export interface Card extends Phrase {
  /** Epoch ms when the player tapped "I said it", or null if still hidden. */
  saidAt: number | null;
}

export interface Player {
  id: string;
  hand: Card[];
  /** Phrases this player got away with, in order. */
  smuggled: Phrase[];
  /** Phrases this player had seized. */
  seized: Phrase[];
  /** Bounty coins: one for each catch, each buys one phrase swap whenever the player likes. */
  swapCredits: number;
  /**
   * A phrase that never leaves: it can be said again and again, caught or not.
   * It is not part of the hand, so it never stands between a player and a win.
   * Optional because games dealt before catchphrases existed do not have one.
   */
  catchphrase?: Card | null;
  /** How many times the catchphrase got through its 30 seconds uncaught. */
  catchCount?: number;
}

export interface Game {
  /** Phrases each player starts with (also used to deal in late joiners). */
  handSize: number;
  /** Whether players are dealt a catchphrase. Absent on games from before this was a setting (treated as on). */
  catchphrases?: boolean;
  players: Record<string, Player>;
  /** Draw pile; index 0 is the next card. */
  pile: Phrase[];
  winnerId: string | null;
}

export type Action =
  /** Rule 2: phrase spoken, start its 30 second countdown. */
  | { type: 'declare'; playerId: string; cardId: string; now: number }
  /** Mis-tap: put a counting card back in the hand. */
  | { type: 'undeclare'; playerId: string; cardId: string }
  /** Rule 3: countdown survived, clear the card. */
  | { type: 'smuggle'; playerId: string; cardId: string; now: number }
  /**
   * "Failed": this player owns up to being caught on a phrase, counting or not.
   * The catcher they name earns a bounty coin. This is the only way a catch happens.
   */
  | { type: 'caught'; playerId: string; cardId: string; catcherId?: string }
  /** Honor system (no server to see the catch): this player caught someone and takes the coin. */
  | { type: 'grantSwap'; playerId: string }
  /** Spend a bounty coin: swap `cardId` for a fresh phrase (null just discards the coin). */
  | { type: 'swap'; playerId: string; cardId: string | null };

export type GameEvent =
  | { type: 'declared'; playerId: string }
  | { type: 'smuggled'; playerId: string; phrase: Phrase }
  | { type: 'seized'; playerId: string; catcherId: string | null; phrase: Phrase }
  /** The catchphrase survived its countdown; `count` is the new running total. */
  | { type: 'catchphrase'; playerId: string; phrase: Phrase; count: number }
  /** The catchphrase was caught. It stays put, ready to be tried again. */
  | { type: 'catchphraseCaught'; playerId: string; catcherId: string | null; phrase: Phrase }
  | { type: 'swapped'; playerId: string }
  | { type: 'won'; playerId: string };

export type RuleError =
  | 'game-over'
  | 'no-such-player'
  | 'no-such-card'
  | 'already-declared'
  | 'not-declared'
  | 'timer-running'
  | 'no-swap'
  | 'card-in-play'
  | 'pile-empty'
  | 'self-catch'
  | 'unknown-action';

export type Result =
  | { ok: true; game: Game; events: GameEvent[] }
  | { ok: false; error: RuleError };

// ---------------------------------------------------------------- helpers

export function isDeclared(card: Card): boolean {
  return card.saidAt !== null;
}

/** Milliseconds left on a card's countdown at `now` (0 when done or not declared). */
export function remainingMs(card: Card, now: number): number {
  if (card.saidAt === null) return 0;
  return Math.max(0, TIMER_MS - (now - card.saidAt));
}

/** True while the countdown is running: the window in which the phrase can be caught. */
export function isLive(card: Card, now: number): boolean {
  return card.saidAt !== null && now - card.saidAt < TIMER_MS;
}

/** True once the countdown has fully elapsed and the card can be cleared. */
export function isCleared(card: Card, now: number): boolean {
  return card.saidAt !== null && now - card.saidAt >= TIMER_MS;
}

function newPlayer(id: string): Player {
  return { id, hand: [], smuggled: [], seized: [], swapCredits: 0, catchphrase: null, catchCount: 0 };
}

function clone(game: Game): Game {
  return JSON.parse(JSON.stringify(game)) as Game;
}

function toPhrase(p: Phrase): Phrase {
  return { id: p.id, text: p.text, heat: p.heat };
}

function draw(game: Game): Card | null {
  const next = game.pile.shift();
  return next ? { ...toPhrase(next), saidAt: null } : null;
}

/**
 * A catchphrase has to be easy to say again and again, so it is the first easy
 * phrase left in the pile (failing that, the mildest one there is).
 */
function drawCatchphrase(game: Game): Card | null {
  let at = -1;
  for (let i = 0; i < game.pile.length; i++) {
    if (at < 0 || game.pile[i].heat < game.pile[at].heat) at = i;
    if (game.pile[at].heat === 1) break;
  }
  if (at < 0) return null;
  const [next] = game.pile.splice(at, 1);
  return { ...toPhrase(next), saidAt: null };
}

function checkWin(game: Game, playerId: string, events: GameEvent[]): void {
  if (game.winnerId === null && game.players[playerId].hand.length === 0) {
    game.winnerId = playerId;
    events.push({ type: 'won', playerId });
  }
}

/** Seizes a card and deals its replacement into the same slot. */
function seize(game: Game, player: Player, index: number): Phrase {
  const [card] = player.hand.splice(index, 1);
  const phrase = toPhrase(card);
  player.seized.push(phrase);
  const replacement = draw(game);
  if (replacement) player.hand.splice(index, 0, replacement);
  return phrase;
}

// ------------------------------------------------------------------ setup

/**
 * Deals `handSize` consecutive cards to each player from the top of `pile`.
 * Hands are dealt as whole blocks (not one card at a time around the table) so
 * each one keeps the difficulty blend the pile was mixed with.
 */
export function createGame(playerIds: readonly string[], pile: readonly Phrase[], handSize: number = HAND_SIZE, catchphrases = true): Game {
  const game: Game = { handSize, catchphrases, players: {}, pile: pile.map(toPhrase), winnerId: null };
  for (const id of playerIds) {
    const player = newPlayer(id);
    for (let i = 0; i < handSize; i++) {
      const card = draw(game);
      if (card) player.hand.push(card);
    }
    game.players[id] = player;
  }
  // Catchphrases come off the pile after every hand, so the hands are dealt exactly as before.
  if (catchphrases) for (const id of playerIds) game.players[id].catchphrase = drawCatchphrase(game);
  return game;
}

/** Adds a late joiner with a fresh hand. No-op if they are already in. */
export function addPlayer(game: Game, playerId: string): Game {
  if (game.players[playerId]) return game;
  const next = clone(game);
  const player = newPlayer(playerId);
  for (let i = 0; i < (next.handSize ?? HAND_SIZE); i++) {
    const card = draw(next);
    if (card) player.hand.push(card);
  }
  if (next.catchphrases !== false) player.catchphrase = drawCatchphrase(next);
  next.players[playerId] = player;
  return next;
}

/** Removes a player; their cards leave the game. */
export function removePlayer(game: Game, playerId: string): Game {
  if (!game.players[playerId]) return game;
  const next = clone(game);
  delete next.players[playerId];
  return next;
}

// ---------------------------------------------------------------- reducer

export function applyAction(current: Game, action: Action): Result {
  if (current.winnerId !== null) return { ok: false, error: 'game-over' };
  const game = clone(current);
  const events: GameEvent[] = [];
  const fail = (error: RuleError): Result => ({ ok: false, error });
  const done = (): Result => ({ ok: true, game, events });

  const player = game.players[action.playerId];
  if (!player) return fail('no-such-player');
  const findCard = (cardId: string) => player.hand.findIndex((c) => c.id === cardId);
  const catchphrase = player.catchphrase ?? null;
  const isCatchphrase = (cardId: string) => catchphrase !== null && catchphrase.id === cardId;
  /** Being caught on the catchphrase costs nothing: it resets and the catcher earns their swap. */
  const catchphraseCaught = (catcher: Player | undefined): void => {
    catchphrase!.saidAt = null;
    if (catcher) catcher.swapCredits += 1;
    events.push({ type: 'catchphraseCaught', playerId: player.id, catcherId: catcher?.id ?? null, phrase: toPhrase(catchphrase!) });
  };

  switch (action.type) {
    case 'declare': {
      const card = isCatchphrase(action.cardId) ? catchphrase! : player.hand[findCard(action.cardId)];
      if (!card) return fail('no-such-card');
      if (isDeclared(card)) return fail('already-declared');
      card.saidAt = action.now;
      events.push({ type: 'declared', playerId: player.id });
      return done();
    }

    case 'undeclare': {
      const card = isCatchphrase(action.cardId) ? catchphrase! : player.hand[findCard(action.cardId)];
      if (!card) return fail('no-such-card');
      if (!isDeclared(card)) return fail('not-declared');
      card.saidAt = null;
      return done();
    }

    case 'smuggle': {
      const i = findCard(action.cardId);
      const card = isCatchphrase(action.cardId) ? catchphrase! : player.hand[i];
      if (!card) return fail('no-such-card');
      if (!isDeclared(card)) return fail('not-declared');
      if (!isCleared(card, action.now)) return fail('timer-running');
      if (card === catchphrase) {
        // Chalk one up and put it straight back, ready to go again.
        card.saidAt = null;
        player.catchCount = (player.catchCount ?? 0) + 1;
        events.push({ type: 'catchphrase', playerId: player.id, phrase: toPhrase(card), count: player.catchCount });
        return done();
      }
      player.hand.splice(i, 1);
      const phrase = toPhrase(card);
      player.smuggled.push(phrase);
      events.push({ type: 'smuggled', playerId: player.id, phrase });
      checkWin(game, player.id, events);
      return done();
    }

    case 'caught': {
      const i = findCard(action.cardId);
      const card = isCatchphrase(action.cardId) ? catchphrase! : player.hand[i];
      if (!card) return fail('no-such-card');
      // "Failed" works on any phrase, counting or not: people get caught before they reach the button.
      if (action.catcherId === player.id) return fail('self-catch');
      const catcher = action.catcherId ? game.players[action.catcherId] : undefined;
      if (action.catcherId && !catcher) return fail('no-such-player');
      if (card === catchphrase) {
        catchphraseCaught(catcher);
        return done();
      }
      const phrase = seize(game, player, i);
      if (catcher) catcher.swapCredits += 1;
      events.push({ type: 'seized', playerId: player.id, catcherId: catcher?.id ?? null, phrase });
      checkWin(game, player.id, events);
      return done();
    }

    case 'grantSwap': {
      player.swapCredits += 1;
      return done();
    }

    case 'swap': {
      if (player.swapCredits <= 0) return fail('no-swap');
      if (action.cardId === null) {
        player.swapCredits -= 1;
        return done();
      }
      const i = findCard(action.cardId);
      if (i < 0) return fail('no-such-card');
      if (isDeclared(player.hand[i])) return fail('card-in-play');
      const replacement = draw(game);
      if (!replacement) return fail('pile-empty');
      player.hand.splice(i, 1, replacement);
      player.swapCredits -= 1;
      events.push({ type: 'swapped', playerId: player.id });
      return done();
    }

    default:
      // Anything this engine does not know (for example a call from an out-of-date app).
      return fail('unknown-action');
  }
}
