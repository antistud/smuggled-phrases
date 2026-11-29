/** The main play screen: your stash of declaration forms, the dock, and every call flow. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { isCleared, isLive, remainingMs, TIMER_MS, type Card } from '../shared/rules';
import { gloatFor, grimeFor, nervesFor, recordProgress } from './flavor';
import { fx } from './fx';
import type { Session, SessionState } from './session';
import { sfx } from './sfx';
import { load, save } from './storage';
import { buzz, Icon, Sheet, useClock } from './ui';

/** How long the rubber stamp sits on a card before the card leaves. */
const STAMP_MS = 780;

function CardView(props: { card: Card; index: number; clock: number; offline: boolean; session: Session; onCaught: (card: Card) => void; catchCount?: number }) {
  const { card, clock, session } = props;
  /** The catchphrase card: it never leaves, it just counts. */
  const isCatchphrase = props.catchCount !== undefined;
  const [stamp, setStamp] = useState<'cleared' | 'seized' | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const overlay = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  // Slam the rubber stamp, let it land, then commit the action.
  const stampThen = (kind: 'cleared' | 'seized', commit: () => void) => {
    if (stamp) return;
    setStamp(kind);
    timers.current.push(
      setTimeout(() => {
        sfx.thud();
        buzz(40);
        fx.shake(kind === 'seized');
        fx.dustAt(overlay.current);
      }, 170),
      setTimeout(() => {
        commit();
        // A catchphrase stays in place, so clear the stamp for the next go.
        if (isCatchphrase) setStamp(null);
      }, STAMP_MS),
    );
  };

  // "Failed": I got caught on this one. Offline it is dealt with on the spot; in a
  // room the hand screen first asks who made the catch, so they get their coin.
  const failed = () => {
    if (props.offline) stampThen('seized', () => session.caught(card.id));
    else props.onCaught(card);
  };

  const live = isLive(card, clock);
  const done = isCleared(card, clock);
  const left = remainingMs(card, clock);
  const secs = Math.ceil(left / 1000);
  const burning = live;

  // The fuse spits sparks as it burns down.
  useEffect(() => {
    if (burning) fx.sparksAt(bar.current, left / TIMER_MS, secs <= 5 ? 3 : 1);
  }, [burning, left]);

  const style = { ...grimeFor(card.id), animationDelay: `${Math.min(props.index, 6) * 70}ms` };
  const state = stamp ? (isCatchphrase ? 'stamped' : `leaving-${stamp}`) : live ? 'live' : done ? 'done' : '';

  return (
    <div class={`paper card ${isCatchphrase ? 'catchphrase' : ''} ${state}`} style={style}>
      <div class="paper-head">
        <span>
          {isCatchphrase ? (
            <>Your catchphrase · <b class="tally" key={props.catchCount}>×{props.catchCount}</b></>
          ) : (
            <>
              Item {String(props.index + 1).padStart(2, '0')}
              {card.heat ? <span class="heat" role="img" aria-label={['', 'Easy', 'Medium', 'Hard'][card.heat]}> {'🌶️'.repeat(card.heat)}</span> : null}
            </>
          )}
        </span>
        <span>{done ? (isCatchphrase ? 'Got away with it' : 'Cleared: shout “Smuggled!”') : live ? 'Under inspection' : isCatchphrase ? 'Say it as often as you dare' : 'Goods to declare'}</span>
      </div>
      <div class="body">
        <div class={`phrase ${card.text.length > 34 ? 'long' : ''}`}>{card.text}</div>
        {live && <div class="hint">{nervesFor(card.id)}</div>}
        {done && <div class="hint">{isCatchphrase ? 'Nobody noticed. Count it and go again.' : `${gloatFor(card.id)} Show it, then stamp it.`}</div>}
      </div>
      {!live && !done && (
        <div class="acts">
          <button
            class="act"
            onClick={() => {
              sfx.flick();
              buzz(15);
              session.declare(card.id);
            }}
            aria-label={`Said it: start the 30 seconds for ${card.text}`}
          >
            Said it
            <small>start 30s</small>
          </button>
          <button class="fail" onClick={failed} aria-label={`Failed: I got caught saying ${card.text}`}>
            Failed
          </button>
        </div>
      )}
      {live && (
        <div class={`clock ${secs <= 5 && burning ? 'tense' : ''}`} role="timer" aria-label={`${secs} seconds left`}>
          <span>
            {secs}
            <small>SECONDS</small>
          </span>
        </div>
      )}
      {done && (
        <button class="act" onClick={() => stampThen('cleared', () => session.smuggle(card.id))}>
          {isCatchphrase ? 'Count it' : 'Stamp it'}
        </button>
      )}
      {live && (
        <div class="bar" ref={bar} aria-hidden="true">
          <i style={{ transform: `scaleX(${left / TIMER_MS})` }} />
          {burning && <b style={{ left: `${(left / TIMER_MS) * 100}%` }} />}
        </div>
      )}
      {(live || done) && !stamp && (
        <div class="extras">
          {live && <button onClick={() => session.undeclare(card.id)}>Undo: I didn’t say it</button>}
          <button class="danger" onClick={failed}>
            {live ? 'Failed: I got caught' : 'Failed: caught in time'}
          </button>
        </div>
      )}
      {stamp && (
        <div class="overlay" ref={overlay}>
          <span class={`stamp thud ${stamp === 'cleared' ? 'green' : ''}`}>{stamp}</span>
        </div>
      )}
    </div>
  );
}

function fmt(ms: number): string {
  return `0:${String(Math.ceil(ms / 1000)).padStart(2, '0')}`;
}

export function Hand(props: { session: Session; state: SessionState; onScores: () => void }) {
  const { session, state } = props;
  const you = state.you;
  const offline = state.mode === 'offline';
  const [covered, setCovered] = useState(() => load<boolean>('cover') ?? false);
  /** Synced: the phrase you are admitting was caught, while you pick who caught it. */
  const [owningUp, setOwningUp] = useState<Card | null>(null);
  const [spending, setSpending] = useState(false);
  const [coinFlip, setCoinFlip] = useState(0);
  const coinChip = useRef<HTMLButtonElement>(null);

  /** Everything that can be on the clock: the catchphrase and the hand. */
  const inPlay = you.catchphrase ? [you.catchphrase, ...you.hand] : you.hand;
  const anyDeclared = inPlay.some((c) => c.saidAt !== null);
  const now = useClock(session, anyDeclared);
  const clock = now;

  useEffect(() => {
    fx.mood('job');
    return () => fx.mood('den');
  }, []);

  const toggleCover = (value: boolean) => {
    setCovered(value);
    save('cover', value);
    if (value) {
      setTimeout(() => {
        sfx.clang();
        fx.shake();
        buzz(30);
      }, 240);
    }
  };

  // Buzz once when each countdown completes (including ones that finished while locked).
  const notified = useRef(new Set<string>());
  useEffect(() => {
    for (const card of inPlay) {
      const key = `${card.id}@${card.saidAt}`;
      if (isCleared(card, clock) && !notified.current.has(key)) {
        notified.current.add(key);
        buzz([220, 90, 220, 90, 420]);
      }
    }
  });

  // Keep the screen awake while a countdown runs so the buzz is not missed.
  const anyLive = inPlay.some((c) => isLive(c, clock));
  useEffect(() => {
    if (!anyLive) return;
    let lock: { release(): Promise<void> } | null = null;
    let cancelled = false;
    (navigator as any).wakeLock?.request('screen').then(
      (l: { release(): Promise<void> }) => (cancelled ? l.release() : (lock = l)),
      () => {},
    );
    return () => {
      cancelled = true;
      lock?.release().catch(() => {});
    };
  }, [anyLive]);

  // Lifetime rap sheet: count what happens while this screen is open.
  const tally = useRef({ smuggled: you.smuggled.length, seized: you.seized });
  useEffect(() => {
    const smuggled = you.smuggled.length - tally.current.smuggled;
    const seized = you.seized - tally.current.seized;
    if (smuggled > 0 || seized > 0) recordProgress(state.mode, { smuggled: Math.max(0, smuggled), seized: Math.max(0, seized) });
    tally.current = { smuggled: you.smuggled.length, seized: you.seized };
  }, [you.smuggled.length, you.seized]);

  // A bounty coin lands whenever you catch someone. It just collects; spend it when you like.
  const coins = you.swapCredits;
  const lastCoins = useRef(coins);
  useEffect(() => {
    const gained = coins > lastCoins.current;
    lastCoins.current = coins;
    if (!gained) return;
    setCoinFlip((n) => n + 1);
    sfx.coin();
    buzz([30, 40, 30]);
    const done = setTimeout(() => {
      fx.sparksAt(coinChip.current, 0.5, 14);
      setCoinFlip(0);
    }, 1150);
    return () => clearTimeout(done);
  }, [coins]);
  useEffect(() => {
    if (coins === 0) setSpending(false);
  }, [coins]);

  const liveCards = inPlay.filter((c) => isLive(c, clock));
  const doneCount = inPlay.filter((c) => isCleared(c, clock)).length;
  const soonest = liveCards.length ? Math.min(...liveCards.map((c) => remainingMs(c, clock))) : 0;

  return (
    <div class="game">
      <div class="hud">
        <button class="row" style="gap:8px;min-height:48px" onClick={props.onScores} aria-label="Open scoreboard">
          <span class="count pop" key={you.hand.length}>{you.hand.length}</span>
          <span style="text-align:left">
            <span class="label" style="display:block">to smuggle</span>
            <span class="code">{state.code}</span>
          </span>
        </button>
        <div class="spacer" />
        {state.mode === 'sync' && state.connection !== 'online' && <span class="conn">Reconnecting</span>}
        <button ref={coinChip} class={`coins ${coins > 0 ? 'has' : ''}`} key={`c${coins}`} disabled={coins === 0} onClick={() => { sfx.flick(); setSpending(true); }}
          aria-label={coins > 0 ? `${coins} bounty ${coins === 1 ? 'coin' : 'coins'}. Tap to swap a phrase.` : 'No bounty coins yet. Catch someone to earn one.'}>
          <span class="coin" aria-hidden="true" />
          <span>
            <b>{coins}</b>
            <span class="label" style="display:block">bounty</span>
          </span>
        </button>
      </div>

      <div class="handwrap">
        <div class="hand" aria-hidden={covered}>
          {!covered && you.catchphrase && (
            <CardView key={you.catchphrase.id} card={you.catchphrase} index={0} clock={clock} offline={offline} session={session} onCaught={setOwningUp} catchCount={you.catchCount} />
          )}
          {!covered && you.hand.map((card, i) => (
            <CardView key={card.id} card={card} index={i} clock={clock} offline={offline} session={session} onCaught={setOwningUp} />
          ))}
        </div>
        {covered && (
          <button class="cover" onClick={() => toggleCover(false)} aria-label="Phrases covered. Tap to reveal.">
            <span class="door l" />
            <span class="door r" />
            <span class="tape">NOTHING TO DECLARE · NOTHING TO DECLARE · NOTHING TO DECLARE</span>
            {doneCount > 0 ? (
              <span class="big go stencil">Cleared! Open up and stamp it</span>
            ) : liveCards.length > 0 ? (
              <span class="big" role="timer">{fmt(soonest)}</span>
            ) : (
              <span class="lock" aria-hidden="true">🔒</span>
            )}
            <span class="scrawl">{liveCards.length > 0 ? 'keep talking…' : 'tap to crack it open'}</span>
          </button>
        )}
      </div>

      <div class={`dock ${offline ? '' : 'two'}`}>
        <button class="side" aria-pressed={covered} onClick={() => toggleCover(!covered)}>
          <Icon name={covered ? 'eye' : 'eyeOff'} />
          {covered ? 'Reveal' : 'Cover'}
        </button>
        {offline && (
          // No server to see the catch: claim the bounty yourself, on your honor.
          <button class="btn" onClick={() => { session.caughtSomeone(); recordProgress('offline', { busts: 1 }); }}>
            I caught one
          </button>
        )}
        <button class="side" onClick={props.onScores}>
          <Icon name="list" />
          Scores
        </button>
      </div>

      {coinFlip > 0 && (
        <div class="coinflip" key={coinFlip} aria-hidden="true">
          <span class="spin">
            <span class="coin big" />
          </span>
          <span class="plus stencil">+1 bounty</span>
        </div>
      )}

      {owningUp && !offline && inPlay.some((c) => c.id === owningUp.id) && (
        <Sheet title="Who caught you?" onClose={() => setOwningUp(null)}>
          <p>
            <em style="font-family:var(--typed);font-style:normal">“{owningUp.text}”</em>{' '}
            {owningUp.id === you.catchphrase?.id ? 'is your catchphrase, so you keep it, but this one does not count.' : 'will be seized and replaced with a new phrase.'} Whoever caught you earns a bounty coin.
          </p>
          {state.players.filter((p) => p.id !== you.id).map((p) => (
            <button key={p.id} class="pick" onClick={() => { sfx.thud(); fx.alarm(); fx.shake(true); buzz(60); session.caught(owningUp.id, p.id); setOwningUp(null); }}>
              <span class="who">{p.name}</span>
              <span class="stamp" style="font-size:.7rem;border-width:3px;padding:2px 6px">Caught me</span>
            </button>
          ))}
          <button class="btn ghost" onClick={() => setOwningUp(null)}>Never mind, I wasn’t caught</button>
        </Sheet>
      )}

      {spending && coins > 0 && (
        <Sheet title="Spend a bounty coin" onClose={() => setSpending(false)}>
          <p class="muted">
            You have {coins} {coins === 1 ? 'coin' : 'coins'}. One coin swaps a phrase you are stuck with for a fresh one.
          </p>
          {you.hand.map((c) => (
            <button key={c.id} class="pick" disabled={c.saidAt !== null || state.pileCount === 0} onClick={() => { sfx.coin(); session.swap(c.id); setSpending(false); }}>
              <span style="flex:1">{c.text}</span>
              {c.saidAt !== null && <small>in play</small>}
            </button>
          ))}
          <button class="btn ghost" onClick={() => setSpending(false)}>Save it for later</button>
        </Sheet>
      )}
    </div>
  );
}
