/** Shared types for the Other games tab, matching server/src/otherGames.ts and server/src/scrabble.ts. */

export type GameKind = 'scrabble';
export type ChallengeMode = 'casual' | 'hard';
export type RoomStatus = 'lobby' | 'playing' | 'finished';

export interface RoomSummary {
  code: string; game: GameKind; host: string; players: number; maxPlayers: number; status: RoomStatus;
}

export interface RoomMember { id: string; name: string; role: 'player' | 'spectator'; connected: boolean; isHost: boolean }

export interface RoomView {
  code: string; game: GameKind; status: RoomStatus; challengeMode: ChallengeMode;
  myId: string; myRole: 'player' | 'spectator'; isHost: boolean; canHost: boolean;
  hostName: string; hostOnline: boolean; minPlayers: number; maxPlayers: number;
  members: RoomMember[];
  scrabble: ScrabbleView | null;
}

export interface ScrabbleTile { id: number; letter: string; value: number } // letter '?' = blank
export interface BoardTile { letter: string; value: number; blank: boolean }
export interface WordScore { word: string; score: number }
export interface Placement { tileId: number; row: number; col: number; letter?: string }

export type HistoryEntry =
  | { type: 'order'; draws: string[][]; first: number }
  | { type: 'play'; player: number; words: WordScore[]; score: number; bingo: boolean; tiles: number; withdrawn?: boolean }
  | { type: 'exchange'; player: number; count: number }
  | { type: 'pass'; player: number }
  | { type: 'challenge'; player: number; challenger: number; mode: ChallengeMode; words: string[] }
  | { type: 'end'; reason: 'out' | 'scoreless' };

export interface ScrabbleResult {
  reason: 'out' | 'scoreless';
  outPlayer: number | null;
  scoresBeforeAdjustment: number[];
  adjustments: number[];
  finalScores: number[];
  tilesLeft: string[][];
  winners: number[];
}

export interface ScrabbleView {
  layout: string[];
  board: (BoardTile | null)[][];
  players: { id: string; name: string; score: number; tiles: number; connected: boolean }[];
  turn: number;
  myIndex: number;
  rack: ScrabbleTile[];
  bagCount: number;
  scorelessTurns: number;
  challengeMode: ChallengeMode;
  lastPlay: { player: number; words: WordScore[]; score: number; bingo: boolean; positions: [number, number][] } | null;
  canChallenge: boolean;
  history: HistoryEntry[];
  result: ScrabbleResult | null;
  moveNumber: number;
  firstMove: boolean;
}

export type PlayPreview =
  | { ok: true; words: WordScore[]; score: number; bingo: boolean }
  | { ok: false; error: string };
