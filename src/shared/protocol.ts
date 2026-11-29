/** Wire protocol between the app and a room. JSON over one WebSocket. */
import type { Phrase } from './packs';
import type { Card } from './rules';
import type { GameSettings } from './settings';

export const PROTOCOL_VERSION = 4;
export const MAX_ROOM_PLAYERS = 12;
export const MAX_NAME_LENGTH = 16;

/** What the host chooses for a room. */
export interface RoomOptions extends Partial<GameSettings> {
  packs: string[];
}

export type ClientMessage =
  /** First message on every (re)connection. `create` opens a new room; `session` links a signed-in account. */
  | { t: 'hello'; v: number; deviceId: string; name: string; create?: RoomOptions; session?: string }
  /** Change your own display name, at any point. */
  | { t: 'rename'; name: string }
  /** Host, in the lobby: change packs, hand size or spiciness. */
  | { t: 'configure'; options: RoomOptions }
  | { t: 'start' }
  | { t: 'declare'; cardId: string }
  | { t: 'undeclare'; cardId: string }
  | { t: 'smuggle'; cardId: string }
  /** Own up to being caught without waiting for a formal call. `catcherId` earns that player a swap. */
  | { t: 'caught'; cardId: string; catcherId?: string }
  | { t: 'swap'; cardId: string | null }
  | { t: 'again' }
  | { t: 'kick'; playerId: string }
  | { t: 'leave' };

export type RoomPhase = 'lobby' | 'playing' | 'over';

export interface ScoreRow {
  id: string;
  name: string;
  connected: boolean;
  cards: number;
  /** Unspent bounty coins. Absent from older servers. */
  coins?: number;
  smuggled: number;
  seized: number;
  /** Times their catchphrase got through uncaught. Absent from older servers. */
  catchCount?: number;
}

export interface RoomView {
  code: string;
  phase: RoomPhase;
  hostId: string;
  packs: string[];
  settings: GameSettings;
  pileCount: number;
  players: ScoreRow[];
  you: {
    id: string;
    hand: Card[];
    swapCredits: number;
    smuggled: Phrase[];
    seized: number;
    /** The phrase you can say over and over, and how often it has got through. */
    catchphrase?: Card | null;
    catchCount?: number;
  };
  winner: { id: string; name: string; phrases: Phrase[] } | null;
}

/** Things worth announcing on every phone. Names are resolved by the server. */
export type Announcement =
  | { kind: 'smuggled'; name: string; text: string }
  | { kind: 'seized'; name: string; by: string | null; text: string }
  | { kind: 'catchphrase'; name: string; text: string; count: number }
  | { kind: 'catchphraseCaught'; name: string; by: string | null; text: string }
  | { kind: 'joined'; name: string }
  | { kind: 'renamed'; from: string; name: string }
  | { kind: 'left'; name: string };

export type ServerErrorCode =
  | 'room-not-found'
  | 'room-taken'
  | 'room-full'
  | 'bad-message'
  | 'not-host'
  | 'not-in-room'
  | 'need-players'
  | 'wrong-phase'
  | 'removed'
  | 'outdated'
  | 'sign-in-required'
  /** Your seat was picked up on another of your devices. */
  | 'moved'
  | 'rule';

export type ServerMessage =
  | { t: 'state'; now: number; room: RoomView }
  | { t: 'news'; items: Announcement[] }
  | { t: 'error'; code: ServerErrorCode; detail?: string };
