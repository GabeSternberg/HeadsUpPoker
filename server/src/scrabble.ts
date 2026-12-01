/**
 * Scrabble rules engine — standard English edition: 15×15 board, 100 tiles, 2–4 players.
 *
 * Every word is assumed valid; validity is policed socially through challenges. A challenge
 * always succeeds: the play is withdrawn and the player either redoes the turn (casual) or
 * loses it (hard). A play stays challengeable until the next player commits an action.
 */

import { randomInt } from 'crypto';

export const BOARD_SIZE = 15;
export const CENTER = 7;
export const RACK_SIZE = 7;
export const BINGO_BONUS = 50;
export const MAX_SCORELESS_TURNS = 6;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;

/** T = triple word, D = double word, t = triple letter, d = double letter, * = centre star (double word). */
export const LAYOUT: readonly string[] = [
  'T..d...T...d..T',
  '.D...t...t...D.',
  '..D...d.d...D..',
  'd..D...d...D..d',
  '....D.....D....',
  '.t...t...t...t.',
  '..d...d.d...d..',
  'T..d...*...d..T',
  '..d...d.d...d..',
  '.t...t...t...t.',
  '....D.....D....',
  'd..D...d...D..d',
  '..D...d.d...D..',
  '.D...t...t...D.',
  'T..d...T...d..T',
];

export type Premium = 'TW' | 'DW' | 'TL' | 'DL' | null;
export function premiumAt(row: number, col: number): Premium {
  switch (LAYOUT[row][col]) {
    case 'T': return 'TW';
    case 'D': case '*': return 'DW';
    case 't': return 'TL';
    case 'd': return 'DL';
    default: return null;
  }
}

/** Letter → [count, points]. '?' is the blank. */
export const DISTRIBUTION: Readonly<Record<string, readonly [number, number]>> = {
  '?': [2, 0],
  E: [12, 1], A: [9, 1], I: [9, 1], O: [8, 1], N: [6, 1], R: [6, 1], T: [6, 1], L: [4, 1], S: [4, 1], U: [4, 1],
  D: [4, 2], G: [3, 2],
  B: [2, 3], C: [2, 3], M: [2, 3], P: [2, 3],
  F: [2, 4], H: [2, 4], V: [2, 4], W: [2, 4], Y: [2, 4],
  K: [1, 5],
  J: [1, 8], X: [1, 8],
  Q: [1, 10], Z: [1, 10],
};

export interface Tile { id: number; letter: string; value: number } // letter '?' = blank
export interface BoardTile { id: number; letter: string; value: number; blank: boolean }
export interface Placement { tileId: number; row: number; col: number; letter?: string }
export interface WordScore { word: string; score: number }
export type ChallengeMode = 'casual' | 'hard';
export type Rng = (max: number) => number;

export interface ScrabblePlayer { id: string; name: string; rack: Tile[]; score: number }

export type HistoryEntry =
  | { type: 'order'; draws: string[][]; first: number }
  | { type: 'play'; player: number; words: WordScore[]; score: number; bingo: boolean; tiles: number; withdrawn?: boolean }
  | { type: 'exchange'; player: number; count: number }
  | { type: 'pass'; player: number }
  | { type: 'challenge'; player: number; challenger: number; mode: ChallengeMode; words: string[] }
  | { type: 'end'; reason: GameResult['reason'] };

export interface GameResult {
  reason: 'out' | 'scoreless';
  outPlayer: number | null;
  scoresBeforeAdjustment: number[];
  adjustments: number[];
  finalScores: number[];
  tilesLeft: string[][];
  winners: number[];
}

interface Snapshot {
  board: (BoardTile | null)[][]; bag: Tile[]; racks: Tile[][]; scores: number[];
  turn: number; scorelessTurns: number; result: GameResult | null; historyLength: number;
}

export interface LastPlay {
  player: number; words: WordScore[]; score: number; bingo: boolean;
  positions: [number, number][]; historyIndex: number; snapshot: Snapshot;
}

export interface ScrabbleGame {
  board: (BoardTile | null)[][];
  bag: Tile[];
  players: ScrabblePlayer[];
  turn: number;
  scorelessTurns: number;
  challengeMode: ChallengeMode;
  lastPlay: LastPlay | null;
  history: HistoryEntry[];
  result: GameResult | null;
  moveNumber: number;
  rng: Rng;
}

export type ActionResult = { ok: true } | { ok: false; error: string };
export type Evaluation =
  | { ok: true; words: WordScore[]; score: number; bingo: boolean; positions: [number, number][] }
  | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const defaultRng: Rng = max => randomInt(max);

export function fullBag(): Tile[] {
  const bag: Tile[] = [];
  for (const [letter, [count, value]] of Object.entries(DISTRIBUTION)) {
    for (let i = 0; i < count; i++) bag.push({ id: bag.length, letter, value });
  }
  return bag;
}

export const emptyBoard = (): (BoardTile | null)[][] =>
  Array.from({ length: BOARD_SIZE }, () => new Array<BoardTile | null>(BOARD_SIZE).fill(null));

/** Draws up to `count` random tiles from the bag (fewer if it runs out). */
function draw(game: ScrabbleGame, count: number): Tile[] {
  const drawn: Tile[] = [];
  while (drawn.length < count && game.bag.length) drawn.push(game.bag.splice(game.rng(game.bag.length), 1)[0]);
  return drawn;
}

/**
 * Each player draws a tile; the letter nearest A goes first and a blank beats everything.
 * Players tied for the best draw redraw. All drawn tiles go back in the bag; play then
 * proceeds in seating order from the first player.
 */
function drawForOrder(count: number, rng: Rng): { draws: string[][]; first: number } {
  const draws: string[][] = Array.from({ length: count }, () => []);
  let contenders = draws.map((_, i) => i);
  while (contenders.length > 1) {
    const bag = fullBag();
    const ranks = contenders.map(player => {
      const tile = bag.splice(rng(bag.length), 1)[0];
      draws[player].push(tile.letter);
      return { player, rank: tile.letter === '?' ? 0 : tile.letter.charCodeAt(0) };
    });
    const best = Math.min(...ranks.map(r => r.rank));
    contenders = ranks.filter(r => r.rank === best).map(r => r.player);
  }
  return { draws, first: contenders[0] };
}

/** `seats` is the seating order. Returned players are in turn order. */
export function createScrabbleGame(seats: { id: string; name: string }[], challengeMode: ChallengeMode, rng: Rng = defaultRng): ScrabbleGame {
  if (seats.length < MIN_PLAYERS || seats.length > MAX_PLAYERS) throw new Error(`Scrabble needs ${MIN_PLAYERS}–${MAX_PLAYERS} players.`);
  const order = drawForOrder(seats.length, rng);
  const rotate = <T>(list: T[]) => [...list.slice(order.first), ...list.slice(0, order.first)];
  const game: ScrabbleGame = {
    board: emptyBoard(), bag: fullBag(),
    players: rotate(seats).map(s => ({ id: s.id, name: s.name, rack: [], score: 0 })),
    turn: 0, scorelessTurns: 0, challengeMode, lastPlay: null,
    history: [{ type: 'order', draws: rotate(order.draws), first: 0 }],
    result: null, moveNumber: 0, rng,
  };
  for (const player of game.players) player.rack = draw(game, RACK_SIZE);
  return game;
}

const boardIsEmpty = (game: ScrabbleGame) => game.board.every(row => row.every(cell => !cell));
const inBounds = (row: number, col: number) => row >= 0 && row < BOARD_SIZE && col >= 0 && col < BOARD_SIZE;
const nextPlayer = (game: ScrabbleGame, player: number) => (player + 1) % game.players.length;

/** Validates a play against the board and scores it, without changing anything. */
export function evaluatePlay(game: ScrabbleGame, playerIndex: number, placements: unknown): Evaluation {
  if (game.result) return fail('The game is over.');
  const player = game.players[playerIndex];
  if (!player) return fail('Only players in this game can place tiles.');
  if (!Array.isArray(placements) || placements.length === 0) return fail('Place at least one tile.');
  if (placements.length > RACK_SIZE) return fail(`You can place at most ${RACK_SIZE} tiles.`);

  const placed = new Map<number, { row: number; col: number; tile: Tile; letter: string }>();
  const usedTiles = new Set<number>();
  for (const p of placements as Placement[]) {
    if (!p || typeof p !== 'object') return fail('Invalid tile placement.');
    const { tileId, row, col } = p;
    if (!Number.isInteger(row) || !Number.isInteger(col) || !inBounds(row, col)) return fail('Tiles must be placed on the board.');
    const tile = player.rack.find(t => t.id === tileId);
    if (!tile || usedTiles.has(tileId)) return fail('Use each tile from your rack once.');
    usedTiles.add(tileId);
    const key = row * BOARD_SIZE + col;
    if (game.board[row][col] || placed.has(key)) return fail('Tiles must go on empty squares.');
    let letter = tile.letter;
    if (tile.letter === '?') {
      if (typeof p.letter !== 'string' || !/^[A-Za-z]$/.test(p.letter)) return fail('Choose a letter for each blank tile.');
      letter = p.letter.toUpperCase();
    }
    placed.set(key, { row, col, tile, letter });
  }

  const tiles = [...placed.values()];
  const rows = new Set(tiles.map(t => t.row));
  const cols = new Set(tiles.map(t => t.col));
  if (rows.size > 1 && cols.size > 1) return fail('Tiles must be in a single row or column.');

  const letterAt = (row: number, col: number) => placed.get(row * BOARD_SIZE + col)?.letter ?? game.board[row][col]?.letter;
  const occupied = (row: number, col: number) => inBounds(row, col) && letterAt(row, col) !== undefined;
  const hasNeighbour = (row: number, col: number) =>
    [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dr, dc]) => inBounds(row + dr, col + dc) && !!game.board[row + dr][col + dc]);

  // A lone tile reads along whichever line it extends; across is preferred when both work.
  const across = tiles.length > 1 ? rows.size === 1
    : occupied(tiles[0].row, tiles[0].col - 1) || occupied(tiles[0].row, tiles[0].col + 1) || !(occupied(tiles[0].row - 1, tiles[0].col) || occupied(tiles[0].row + 1, tiles[0].col));
  const [dr, dc] = across ? [0, 1] : [1, 0];

  // No gaps: every square between the first and last new tile must be filled.
  const along = (t: { row: number; col: number }) => across ? t.col : t.row;
  const start = Math.min(...tiles.map(along)), end = Math.max(...tiles.map(along));
  for (let i = start; i <= end; i++) {
    const [row, col] = across ? [tiles[0].row, i] : [i, tiles[0].col];
    if (!occupied(row, col)) return fail('Tiles must form one continuous word with no gaps.');
  }

  if (boardIsEmpty(game)) {
    if (!placed.has(CENTER * BOARD_SIZE + CENTER)) return fail('The first word must cover the centre star.');
    if (tiles.length < 2) return fail('The first word must use at least two tiles.');
  } else if (!tiles.some(t => hasNeighbour(t.row, t.col))) {
    return fail('Your word must connect to tiles already on the board.');
  }

  const wordThrough = (row: number, col: number, r: number, c: number) => {
    while (occupied(row - r, col - c)) { row -= r; col -= c; }
    const cells: [number, number][] = [];
    while (occupied(row, col)) { cells.push([row, col]); row += r; col += c; }
    return cells;
  };
  const score = (cells: [number, number][]): WordScore => {
    let word = '', sum = 0, multiplier = 1;
    for (const [row, col] of cells) {
      const fresh = placed.get(row * BOARD_SIZE + col);
      if (fresh) {
        let value = fresh.tile.value; // blanks are worth 0
        const premium = premiumAt(row, col);
        if (premium === 'DL') value *= 2;
        if (premium === 'TL') value *= 3;
        if (premium === 'DW') multiplier *= 2;
        if (premium === 'TW') multiplier *= 3;
        sum += value; word += fresh.letter;
      } else {
        const existing = game.board[row][col]!;
        sum += existing.value; word += existing.letter;
      }
    }
    return { word, score: sum * multiplier };
  };

  const words: WordScore[] = [];
  const main = wordThrough(tiles[0].row, tiles[0].col, dr, dc);
  if (main.length >= 2) words.push(score(main));
  for (const t of tiles) {
    const cross = wordThrough(t.row, t.col, dc, dr);
    if (cross.length >= 2) words.push(score(cross));
  }
  if (!words.length) return fail('A play must form a word of at least two letters.');

  const bingo = tiles.length === RACK_SIZE;
  const total = words.reduce((sum, w) => sum + w.score, 0) + (bingo ? BINGO_BONUS : 0);
  const positions = tiles.map(t => [t.row, t.col] as [number, number]).sort((a, b) => along({ row: a[0], col: a[1] }) - along({ row: b[0], col: b[1] }));
  return { ok: true, words, score: total, bingo, positions };
}

function snapshot(game: ScrabbleGame): Snapshot {
  return {
    board: game.board.map(row => [...row]), bag: [...game.bag],
    racks: game.players.map(p => [...p.rack]), scores: game.players.map(p => p.score),
    turn: game.turn, scorelessTurns: game.scorelessTurns, result: game.result, historyLength: game.history.length,
  };
}

function checkTurn(game: ScrabbleGame, playerIndex: number): ActionResult {
  if (game.result) return fail('The game is over.');
  if (!game.players[playerIndex]) return fail('Only players in this game can do that.');
  if (game.turn !== playerIndex) return fail(`It is ${game.players[game.turn].name}'s turn.`);
  return { ok: true };
}

/** Ends the turn of a scoreless action (pass, exchange, lost challenge). */
function scorelessTurnEnded(game: ScrabbleGame, player: number) {
  game.scorelessTurns++;
  if (game.scorelessTurns >= MAX_SCORELESS_TURNS) finish(game, 'scoreless', null);
  else game.turn = nextPlayer(game, player);
}

export function playWord(game: ScrabbleGame, playerIndex: number, placements: unknown): ActionResult & { score?: number } {
  const turn = checkTurn(game, playerIndex);
  if (!turn.ok) return turn;
  const evaluation = evaluatePlay(game, playerIndex, placements);
  if (!evaluation.ok) return evaluation;

  const before = snapshot(game);
  const player = game.players[playerIndex];
  for (const p of placements as Placement[]) {
    const tile = player.rack.find(t => t.id === p.tileId)!;
    const blank = tile.letter === '?';
    game.board[p.row][p.col] = { id: tile.id, letter: blank ? p.letter!.toUpperCase() : tile.letter, value: tile.value, blank };
    player.rack = player.rack.filter(t => t !== tile);
  }
  player.score += evaluation.score;
  player.rack.push(...draw(game, RACK_SIZE - player.rack.length));
  game.history.push({ type: 'play', player: playerIndex, words: evaluation.words, score: evaluation.score, bingo: evaluation.bingo, tiles: evaluation.positions.length });
  game.lastPlay = { player: playerIndex, words: evaluation.words, score: evaluation.score, bingo: evaluation.bingo, positions: evaluation.positions, historyIndex: game.history.length - 1, snapshot: before };
  game.moveNumber++;
  game.scorelessTurns = evaluation.score === 0 ? game.scorelessTurns + 1 : 0;

  if (!player.rack.length && !game.bag.length) finish(game, 'out', playerIndex);
  else if (game.scorelessTurns >= MAX_SCORELESS_TURNS) finish(game, 'scoreless', null);
  else game.turn = nextPlayer(game, playerIndex);
  return { ok: true, score: evaluation.score };
}

export function exchangeTiles(game: ScrabbleGame, playerIndex: number, tileIds: unknown): ActionResult {
  const turn = checkTurn(game, playerIndex);
  if (!turn.ok) return turn;
  if (game.bag.length < RACK_SIZE) return fail(`You can exchange only while at least ${RACK_SIZE} tiles remain in the bag.`);
  const player = game.players[playerIndex];
  if (!Array.isArray(tileIds) || tileIds.length === 0) return fail('Choose at least one tile to exchange.');
  if (new Set(tileIds).size !== tileIds.length || !tileIds.every(id => player.rack.some(t => t.id === id))) return fail('Choose tiles from your rack.');
  const returned = player.rack.filter(t => tileIds.includes(t.id));
  player.rack = player.rack.filter(t => !tileIds.includes(t.id));
  // Draw replacements before the old tiles go back, so you can't redraw your own discards.
  player.rack.push(...draw(game, returned.length));
  game.bag.push(...returned);
  game.history.push({ type: 'exchange', player: playerIndex, count: returned.length });
  game.lastPlay = null;
  game.moveNumber++;
  scorelessTurnEnded(game, playerIndex);
  return { ok: true };
}

export function passTurn(game: ScrabbleGame, playerIndex: number): ActionResult {
  const turn = checkTurn(game, playerIndex);
  if (!turn.ok) return turn;
  game.history.push({ type: 'pass', player: playerIndex });
  game.lastPlay = null;
  game.moveNumber++;
  scorelessTurnEnded(game, playerIndex);
  return { ok: true };
}

/**
 * Challenges are always upheld. The last play is withdrawn: its tiles return to the player's rack,
 * the tiles they drew return to the bag, and the points are removed. Casual mode gives the turn
 * back to the challenged player; hard mode makes them lose it.
 */
export function challengeLastPlay(game: ScrabbleGame, challengerIndex: number): ActionResult {
  const last = game.lastPlay;
  if (!game.players[challengerIndex]) return fail('Only players in this game can challenge.');
  if (!last) return fail('There is no play to challenge.');
  if (last.player === challengerIndex) return fail('You cannot challenge your own play.');
  const s = last.snapshot;
  game.board = s.board; game.bag = s.bag;
  game.players.forEach((p, i) => { p.rack = s.racks[i]; p.score = s.scores[i]; });
  game.turn = s.turn; game.scorelessTurns = s.scorelessTurns; game.result = s.result;
  game.history = game.history.slice(0, s.historyLength + 1); // drop any 'end' entry the play produced
  const withdrawn = game.history[last.historyIndex];
  if (withdrawn?.type === 'play') withdrawn.withdrawn = true;
  game.history.push({ type: 'challenge', player: last.player, challenger: challengerIndex, mode: game.challengeMode, words: last.words.map(w => w.word) });
  game.lastPlay = null;
  game.moveNumber++;
  if (game.challengeMode === 'hard') scorelessTurnEnded(game, last.player);
  else game.turn = last.player;
  return { ok: true };
}

/**
 * Unplayed tiles count against their holder. A player who went out adds everyone else's unplayed
 * total. Ties go to the higher score before these adjustments.
 */
function finish(game: ScrabbleGame, reason: GameResult['reason'], outPlayer: number | null) {
  const before = game.players.map(p => p.score);
  const leftover = game.players.map(p => p.rack.reduce((sum, t) => sum + t.value, 0));
  const adjustments = leftover.map(value => -value);
  if (outPlayer !== null) adjustments[outPlayer] = leftover.reduce((sum, value) => sum + value, 0);
  game.players.forEach((p, i) => { p.score += adjustments[i]; });
  const finalScores = game.players.map(p => p.score);
  const top = Math.max(...finalScores);
  let winners = finalScores.flatMap((score, i) => score === top ? [i] : []);
  const bestBefore = Math.max(...winners.map(i => before[i]));
  winners = winners.filter(i => before[i] === bestBefore);
  game.result = { reason, outPlayer, scoresBeforeAdjustment: before, adjustments, finalScores, tilesLeft: game.players.map(p => p.rack.map(t => t.letter)), winners };
  game.history.push({ type: 'end', reason });
}

/** What a given player (or spectator, index -1) may see. Other players' racks stay hidden. */
export function scrabbleView(game: ScrabbleGame, viewer: number) {
  const last = game.lastPlay;
  return {
    layout: LAYOUT,
    board: game.board.map(row => row.map(cell => cell && { letter: cell.letter, value: cell.value, blank: cell.blank })),
    players: game.players.map(p => ({ id: p.id, name: p.name, score: p.score, tiles: p.rack.length })),
    turn: game.turn,
    myIndex: viewer,
    rack: game.players[viewer]?.rack.map(t => ({ ...t })) ?? [],
    bagCount: game.bag.length,
    scorelessTurns: game.scorelessTurns,
    challengeMode: game.challengeMode,
    lastPlay: last && { player: last.player, words: last.words, score: last.score, bingo: last.bingo, positions: last.positions },
    canChallenge: !!last && viewer >= 0 && viewer < game.players.length && last.player !== viewer,
    history: game.history,
    result: game.result,
    moveNumber: game.moveNumber,
    firstMove: boardIsEmpty(game),
  };
}
export type ScrabbleView = ReturnType<typeof scrabbleView>;
