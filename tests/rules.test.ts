import { describe, expect, it } from 'vitest';
import type { Phrase } from '../src/shared/packs';
import {
  addPlayer,
  applyAction,
  createGame,
  HAND_SIZE,
  isCleared,
  isLive,
  remainingMs,
  removePlayer,
  TIMER_MS,
  type Action,
  type Game,
} from '../src/shared/rules';

const pile = (n: number): Phrase[] => Array.from({ length: n }, (_, i) => ({ id: `t:${i}`, text: `phrase ${i}`, heat: ((i % 3) + 1) as 1 | 2 | 3 }));
const T0 = 1_000_000;

function ok(game: Game, action: Action) {
  const r = applyAction(game, action);
  if (!r.ok) throw new Error(`expected ok, got ${r.error}`);
  return r;
}
function err(game: Game, action: Action) {
  const r = applyAction(game, action);
  if (r.ok) throw new Error('expected an error');
  return r.error;
}
const allCardIds = (g: Game) => Object.values(g.players).flatMap((p) => p.hand.map((c) => c.id));

describe('setup', () => {
  it('deals 5 unique cards to each player, and nothing else to keep track of', () => {
    const g = createGame(['a', 'b', 'c'], pile(40));
    for (const p of Object.values(g.players)) {
      expect(p.hand).toHaveLength(HAND_SIZE);
      expect(p.swapCredits).toBe(0);
      expect(p).not.toHaveProperty('badges');
      expect(p.hand.every((c) => c.saidAt === null)).toBe(true);
    }
    expect(new Set(allCardIds(g)).size).toBe(15);
    // 15 in hands, plus one catchphrase each.
    expect(g.pile).toHaveLength(22);
    expect(g.pile.some((p) => allCardIds(g).includes(p.id))).toBe(false);
  });

  it('gives every player an easy catchphrase that is in nobody\'s hand', () => {
    let g = createGame(['a', 'b', 'c'], pile(40));
    g = addPlayer(g, 'd');
    const phrases = Object.values(g.players).map((p) => p.catchphrase!);
    expect(phrases.every((c) => c && c.heat === 1 && c.saidAt === null)).toBe(true);
    expect(new Set(phrases.map((c) => c.id)).size).toBe(4);
    const elsewhere = [...allCardIds(g), ...g.pile.map((p) => p.id)];
    expect(phrases.some((c) => elsewhere.includes(c.id))).toBe(false);
    // With no easy phrase left, it settles for the mildest there is.
    const spicy = createGame(['a'], pile(12).filter((p) => p.heat > 1), 2);
    expect(spicy.players.a.catchphrase!.heat).toBe(2);
    expect(createGame(['a'], pile(2), 2).players.a.catchphrase).toBeNull();
  });

  it('deals the chosen hand size, as one block per player, and remembers it for late joiners', () => {
    let g = createGame(['a', 'b'], pile(40), 7);
    expect(g.players.a.hand.map((c) => c.id)).toEqual(['t:0', 't:1', 't:2', 't:3', 't:4', 't:5', 't:6']);
    expect(g.players.b.hand.map((c) => c.id)).toEqual(['t:7', 't:8', 't:9', 't:10', 't:11', 't:12', 't:13']);
    g = addPlayer(g, 'c');
    expect(g.players.c.hand).toHaveLength(7);
    expect(createGame(['a'], pile(40), 3).players.a.hand).toHaveLength(3);
  });

  it('deals a late joiner in from the pile and can remove a player', () => {
    let g = createGame(['a', 'b'], pile(40));
    g = addPlayer(g, 'c');
    expect(g.players.c.hand).toHaveLength(HAND_SIZE);
    expect(new Set(allCardIds(g)).size).toBe(15);
    expect(addPlayer(g, 'c')).toBe(g);
    g = removePlayer(g, 'c');
    expect(g.players.c).toBeUndefined();
    expect(removePlayer(g, 'c')).toBe(g);
  });

  it('never mutates the game it is given', () => {
    const g = createGame(['a', 'b'], pile(40));
    const before = JSON.stringify(g);
    ok(g, { type: 'declare', playerId: 'a', cardId: g.players.a.hand[0].id, now: T0 });
    expect(JSON.stringify(g)).toBe(before);
  });
});

describe('saying a phrase (rules 2 and 3)', () => {
  it('starts a 30 second countdown from the stored timestamp', () => {
    let g = createGame(['a', 'b'], pile(40));
    const id = g.players.a.hand[2].id;
    g = ok(g, { type: 'declare', playerId: 'a', cardId: id, now: T0 }).game;
    const card = g.players.a.hand[2];
    expect(card.saidAt).toBe(T0);
    expect(remainingMs(card, T0 + 12_000)).toBe(18_000);
    expect(isLive(card, T0 + TIMER_MS - 1)).toBe(true);
    expect(isLive(card, T0 + TIMER_MS)).toBe(false);
    expect(isCleared(card, T0 + TIMER_MS)).toBe(true);
    expect(remainingMs(card, T0 + 999_999)).toBe(0);
  });

  it('cannot clear a card before 30 seconds are up', () => {
    let g = createGame(['a', 'b'], pile(40));
    const id = g.players.a.hand[0].id;
    expect(err(g, { type: 'smuggle', playerId: 'a', cardId: id, now: T0 })).toBe('not-declared');
    g = ok(g, { type: 'declare', playerId: 'a', cardId: id, now: T0 }).game;
    expect(err(g, { type: 'declare', playerId: 'a', cardId: id, now: T0 + 5 })).toBe('already-declared');
    expect(err(g, { type: 'smuggle', playerId: 'a', cardId: id, now: T0 + TIMER_MS - 1 })).toBe('timer-running');
  });

  it('clears the card with no replacement once the timer is done', () => {
    let g = createGame(['a', 'b'], pile(40));
    const card = g.players.a.hand[0];
    g = ok(g, { type: 'declare', playerId: 'a', cardId: card.id, now: T0 }).game;
    const r = ok(g, { type: 'smuggle', playerId: 'a', cardId: card.id, now: T0 + TIMER_MS });
    expect(r.game.players.a.hand).toHaveLength(HAND_SIZE - 1);
    expect(r.game.players.a.smuggled).toEqual([{ id: card.id, text: card.text, heat: card.heat }]);
    expect(r.game.pile).toHaveLength(g.pile.length);
    expect(r.events).toContainEqual({ type: 'smuggled', playerId: 'a', phrase: { id: card.id, text: card.text, heat: card.heat } });
  });

  it('lets a mis-tap be undone', () => {
    let g = createGame(['a', 'b'], pile(40));
    const id = g.players.a.hand[0].id;
    expect(err(g, { type: 'undeclare', playerId: 'a', cardId: id })).toBe('not-declared');
    g = ok(g, { type: 'declare', playerId: 'a', cardId: id, now: T0 }).game;
    g = ok(g, { type: 'undeclare', playerId: 'a', cardId: id }).game;
    expect(g.players.a.hand[0].saidAt).toBeNull();
  });

  it('rejects unknown players and cards', () => {
    const g = createGame(['a', 'b'], pile(40));
    expect(err(g, { type: 'declare', playerId: 'zz', cardId: 'x', now: T0 })).toBe('no-such-player');
    expect(err(g, { type: 'declare', playerId: 'a', cardId: g.players.b.hand[0].id, now: T0 })).toBe('no-such-card');
  });
});

describe('getting caught: the one interaction', () => {
  it('caught: the phrase is seized and replaced in the same slot (rule 5)', () => {
    let g = createGame(['me'], pile(20));
    const card = g.players.me.hand[1];
    const nextUp = g.pile[0];
    g = ok(g, { type: 'declare', playerId: 'me', cardId: card.id, now: T0 }).game;
    g = ok(g, { type: 'caught', playerId: 'me', cardId: card.id }).game;
    expect(g.players.me.hand).toHaveLength(HAND_SIZE);
    expect(g.players.me.hand[1]).toEqual({ ...nextUp, saidAt: null });
    expect(g.players.me.seized.map((p) => p.id)).toEqual([card.id]);
    expect(g.players.me.smuggled).toEqual([]);
  });

  it('"Failed" works before the timer was ever started, and pays the catcher a bounty coin', () => {
    let g = createGame(['a', 'b'], pile(40));
    const card = g.players.a.hand[3];
    expect(card.saidAt).toBeNull();
    const r = ok(g, { type: 'caught', playerId: 'a', cardId: card.id, catcherId: 'b' });
    g = r.game;
    expect(g.players.a.hand).toHaveLength(HAND_SIZE);
    expect(g.players.a.hand.some((c) => c.id === card.id)).toBe(false);
    expect(g.players.a.seized.map((p) => p.id)).toEqual([card.id]);
    expect(g.players.b.swapCredits).toBe(1);
    expect(r.events[0]).toMatchObject({ type: 'seized', playerId: 'a', catcherId: 'b' });
    expect(err(g, { type: 'caught', playerId: 'a', cardId: g.players.a.hand[0].id, catcherId: 'a' })).toBe('self-catch');
    expect(err(g, { type: 'caught', playerId: 'a', cardId: g.players.a.hand[0].id, catcherId: 'zz' })).toBe('no-such-player');
  });

  it('bounty coins pile up and are spent one swap at a time, whenever the player likes', () => {
    let g = createGame(['a', 'b'], pile(60));
    for (let i = 0; i < 4; i++) g = ok(g, { type: 'caught', playerId: 'a', cardId: g.players.a.hand[0].id, catcherId: 'b' }).game;
    expect(g.players.b.swapCredits).toBe(4);
    // Nothing forces a swap: b can keep playing with coins in the bank.
    const kept = g.players.b.hand[0].id;
    g = ok(g, { type: 'declare', playerId: 'b', cardId: kept, now: T0 }).game;
    g = ok(g, { type: 'smuggle', playerId: 'b', cardId: kept, now: T0 + TIMER_MS }).game;
    expect(g.players.b.swapCredits).toBe(4);
    g = ok(g, { type: 'swap', playerId: 'b', cardId: g.players.b.hand[0].id }).game;
    g = ok(g, { type: 'swap', playerId: 'b', cardId: g.players.b.hand[1].id }).game;
    expect(g.players.b.swapCredits).toBe(2);
    expect(g.players.b.hand).toHaveLength(HAND_SIZE - 1);
  });

  it('catcher may swap one phrase, or decline (rule 5)', () => {
    let g = createGame(['me'], pile(20));
    const first = g.players.me.hand[0];
    expect(err(g, { type: 'swap', playerId: 'me', cardId: first.id })).toBe('no-swap');
    g = ok(g, { type: 'grantSwap', playerId: 'me' }).game;
    const nextUp = g.pile[0];
    g = ok(g, { type: 'swap', playerId: 'me', cardId: first.id }).game;
    expect(g.players.me.hand[0].id).toBe(nextUp.id);
    expect(g.players.me.hand).toHaveLength(HAND_SIZE);
    expect(g.players.me.swapCredits).toBe(0);

    g = ok(g, { type: 'grantSwap', playerId: 'me' }).game;
    const before = g.players.me.hand.map((c) => c.id);
    g = ok(g, { type: 'swap', playerId: 'me', cardId: null }).game;
    expect(g.players.me.hand.map((c) => c.id)).toEqual(before);
    expect(g.players.me.swapCredits).toBe(0);
  });

  it('cannot swap away a card whose timer is running', () => {
    let g = createGame(['me'], pile(20));
    const id = g.players.me.hand[0].id;
    g = ok(g, { type: 'declare', playerId: 'me', cardId: id, now: T0 }).game;
    g = ok(g, { type: 'grantSwap', playerId: 'me' }).game;
    expect(err(g, { type: 'swap', playerId: 'me', cardId: id })).toBe('card-in-play');
  });

  it('there is no way to call, accuse or be penalised any more', () => {
    const g = createGame(['a', 'b'], pile(40));
    for (const type of ['accuse', 'resolve', 'wrongCall', 'cancelAccusation']) {
      // Whatever an out-of-date client sends is refused and the game is untouched.
      const r = applyAction(g, { type, playerId: 'a', accusedId: 'b', cardId: null, now: T0 } as unknown as Action);
      expect(r).toEqual({ ok: false, error: 'unknown-action' });
    }
    expect(g).not.toHaveProperty('accusation');
  });

  it('a caught player may name only someone else at the table', () => {
    const g = createGame(['a', 'b'], pile(40));
    const cardId = g.players.a.hand[0].id;
    expect(err(g, { type: 'caught', playerId: 'a', cardId, catcherId: 'a' })).toBe('self-catch');
    expect(err(g, { type: 'caught', playerId: 'a', cardId, catcherId: 'nobody' })).toBe('no-such-player');
    expect(err(g, { type: 'caught', playerId: 'a', cardId: g.players.b.hand[0].id, catcherId: 'b' })).toBe('no-such-card');
  });

  it('a catch after the 30 seconds can still be owned up to until the card is stamped', () => {
    let g = createGame(['a', 'b'], pile(40));
    const card = g.players.a.hand[0];
    g = ok(g, { type: 'declare', playerId: 'a', cardId: card.id, now: T0 }).game;
    g = ok(g, { type: 'caught', playerId: 'a', cardId: card.id, catcherId: 'b' }).game;
    expect(g.players.a.seized.map((p) => p.id)).toEqual([card.id]);
    expect(g.players.a.smuggled).toEqual([]);
    expect(g.players.b.swapCredits).toBe(1);
  });
});

describe('catchphrases (optional add-on)', () => {
  it('a catchphrase can be said again and again, and counts each clean run', () => {
    let g = createGame(['a', 'b'], pile(40));
    const id = g.players.a.catchphrase!.id;
    const hand = g.players.a.hand.map((c) => c.id);
    for (let run = 1; run <= 3; run++) {
      const t = T0 + run * 100_000;
      g = ok(g, { type: 'declare', playerId: 'a', cardId: id, now: t }).game;
      expect(err(g, { type: 'smuggle', playerId: 'a', cardId: id, now: t + 5000 })).toBe('timer-running');
      const r = ok(g, { type: 'smuggle', playerId: 'a', cardId: id, now: t + TIMER_MS });
      expect(r.events).toEqual([{ type: 'catchphrase', playerId: 'a', phrase: expect.objectContaining({ id }), count: run }]);
      g = r.game;
      expect(g.players.a.catchCount).toBe(run);
      expect(g.players.a.catchphrase).toMatchObject({ id, saidAt: null });
    }
    // It never touches the hand, the smuggled list or the win.
    expect(g.players.a.hand.map((c) => c.id)).toEqual(hand);
    expect(g.players.a.smuggled).toEqual([]);
    expect(g.winnerId).toBeNull();
    expect(err(g, { type: 'swap', playerId: 'a', cardId: id })).toBe('no-swap');
  });

  it('a caught catchphrase stays put, is not counted, and rewards the catcher', () => {
    let g = createGame(['a', 'b'], pile(40));
    const id = g.players.a.catchphrase!.id;
    // Owning up.
    g = ok(g, { type: 'declare', playerId: 'a', cardId: id, now: T0 }).game;
    let r = ok(g, { type: 'caught', playerId: 'a', cardId: id, catcherId: 'b' });
    expect(r.events).toEqual([{ type: 'catchphraseCaught', playerId: 'a', catcherId: 'b', phrase: expect.objectContaining({ id }) }]);
    g = r.game;
    // Caught again, this time before it was even started.
    r = ok(g, { type: 'caught', playerId: 'a', cardId: id, catcherId: 'b' });
    g = r.game;
    expect(g.players.a.catchphrase).toMatchObject({ id, saidAt: null });
    expect(g.players.a.catchCount).toBe(0);
    expect(g.players.a.seized).toEqual([]);
    expect(g.players.a.hand).toHaveLength(HAND_SIZE);
    expect(g.players.b.swapCredits).toBe(2);
  });
});

describe('winning (rule 7)', () => {
  it('the first empty hand wins and the game locks', () => {
    let g = createGame(['a', 'b'], pile(40));
    let now = T0;
    const events = [];
    for (const card of g.players.a.hand) {
      g = ok(g, { type: 'declare', playerId: 'a', cardId: card.id, now }).game;
      now += TIMER_MS;
      const r = ok(g, { type: 'smuggle', playerId: 'a', cardId: card.id, now });
      g = r.game;
      events.push(...r.events);
    }
    expect(g.winnerId).toBe('a');
    expect(g.players.a.smuggled).toHaveLength(HAND_SIZE);
    expect(events.filter((e) => e.type === 'won')).toEqual([{ type: 'won', playerId: 'a' }]);
    expect(err(g, { type: 'declare', playerId: 'b', cardId: g.players.b.hand[0].id, now })).toBe('game-over');
  });

  it('getting caught does not shrink the hand, so it cannot win', () => {
    let g = createGame(['a', 'b'], pile(40));
    for (let i = 0; i < 8; i++) {
      const id = g.players.a.hand[0].id;
      g = ok(g, { type: 'declare', playerId: 'a', cardId: id, now: T0 }).game;
      g = ok(g, { type: 'caught', playerId: 'a', cardId: id, catcherId: 'b' }).game;
    }
    expect(g.players.a.hand).toHaveLength(HAND_SIZE);
    expect(g.players.b.swapCredits).toBe(8);
    expect(g.winnerId).toBeNull();
  });

  it('an empty pile is handled: no replacement, no crash', () => {
    let g = createGame(['a'], pile(HAND_SIZE), HAND_SIZE, false);
    expect(g.pile).toHaveLength(0);
    // Caught with nothing left to draw: the phrase goes and the hand shrinks.
    g = ok(g, { type: 'caught', playerId: 'a', cardId: g.players.a.hand[0].id }).game;
    expect(g.players.a.hand).toHaveLength(HAND_SIZE - 1);
    g = ok(g, { type: 'grantSwap', playerId: 'a' }).game;
    expect(err(g, { type: 'swap', playerId: 'a', cardId: g.players.a.hand[0].id })).toBe('pile-empty');
  });
});
