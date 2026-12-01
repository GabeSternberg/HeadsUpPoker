import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { io as connect } from '../../client/node_modules/socket.io-client';
import {
  BoardTile, DISTRIBUTION, LAYOUT, Placement, Rng, ScrabbleGame,
  challengeLastPlay, createScrabbleGame, emptyBoard, evaluatePlay, exchangeTiles, fullBag, passTurn, playWord, premiumAt, scrabbleView,
} from '../src/scrabble';
import { setupOtherGames } from '../src/otherGames';

/** Deterministic rng (mulberry32) with optional scripted values first. */
function seeded(seed = 1, script: number[] = []): Rng {
  let a = seed;
  return max => {
    if (script.length) return script.shift()!;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
  };
}
const names = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
function newGame(players = 2, mode: 'casual' | 'hard' = 'casual', seed = 7): ScrabbleGame {
  // Script the order draw so seat 0 always draws an A and goes first.
  const script = [14, ...Array(players - 1).fill(2)];
  return createScrabbleGame(names(players), mode, seeded(seed, script));
}
/** Swap a player's rack for specific letters drawn from the bag, conserving tiles. */
function setRack(game: ScrabbleGame, player: number, letters: string) {
  game.bag.push(...game.players[player].rack);
  game.players[player].rack = [];
  game.players[player].rack = [...letters].map(letter => {
    const index = game.bag.findIndex(t => t.letter === letter);
    if (index >= 0) return game.bag.splice(index, 1)[0];
    // Take it from another rack, giving that player a different tile from the bag.
    const holder = game.players.find(p => p.rack.some(t => t.letter === letter));
    assert.ok(holder, `no ${letter} left`);
    const tile = holder.rack.find(t => t.letter === letter)!;
    const swap = game.bag.findIndex(t => !letters.includes(t.letter));
    holder.rack = [...holder.rack.filter(t => t !== tile), game.bag.splice(swap, 1)[0]];
    return tile;
  });
}
/** Lay letters from (row, col) across or down, using rack tiles; '?x' style blanks via lowercase. */
function lay(game: ScrabbleGame, player: number, word: string, row: number, col: number, across = true): Placement[] {
  const rack = [...game.players[player].rack];
  const placements: Placement[] = [];
  for (const char of word) {
    while (game.board[row]?.[col]) { if (across) col++; else row++; }
    const blank = char === char.toLowerCase();
    const index = rack.findIndex(t => t.letter === (blank ? '?' : char));
    assert.ok(index >= 0, `rack lacks ${char}`);
    placements.push({ tileId: rack.splice(index, 1)[0].id, row, col, ...(blank ? { letter: char.toUpperCase() } : {}) });
    if (across) col++; else row++;
  }
  return placements;
}
let fakeId = 1000;
const put = (game: ScrabbleGame, row: number, col: number, letter: string, blank = false) => {
  const tile: BoardTile = { id: fakeId++, letter, value: blank ? 0 : DISTRIBUTION[letter][1], blank };
  game.board[row][col] = tile;
};
const totalTiles = (game: ScrabbleGame) =>
  game.bag.length + game.players.reduce((n, p) => n + p.rack.length, 0) + game.board.flat().filter(Boolean).length;

test('tile set and premium squares match the standard board', () => {
  const bag = fullBag();
  assert.equal(bag.length, 100);
  assert.equal(bag.filter(t => t.letter === '?').length, 2);
  assert.equal(bag.reduce((sum, t) => sum + t.value, 0), 187);
  assert.equal(new Set(bag.map(t => t.id)).size, 100);
  const counts = { TW: 0, DW: 0, TL: 0, DL: 0 };
  for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) { const p = premiumAt(r, c); if (p) counts[p]++; }
  assert.deepEqual(counts, { TW: 8, DW: 17, TL: 12, DL: 24 });
  assert.equal(premiumAt(7, 7), 'DW');
  assert.ok(LAYOUT.every(row => row.length === 15) && LAYOUT.length === 15);
  for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) {
    assert.equal(premiumAt(r, c), premiumAt(c, r), 'board is symmetric');
    assert.equal(premiumAt(r, c), premiumAt(14 - r, 14 - c));
  }
});

test('turn order: nearest to A starts, a blank beats everything, ties redraw', () => {
  // Bag order: blanks are ids 0-1, E's 2-13, A's 14-22.
  let game = createScrabbleGame(names(2), 'casual', seeded(1, [2, 14]));
  assert.equal(game.players[0].name, 'P1', 'A beats E');
  assert.deepEqual(game.history[0], { type: 'order', draws: [['A'], ['E']], first: 0 });
  game = createScrabbleGame(names(2), 'casual', seeded(1, [14, 0]));
  assert.equal(game.players[0].name, 'P1', 'blank beats A');
  game = createScrabbleGame(names(3), 'casual', seeded(1, [14, 14, 2, 2, 0]));
  assert.deepEqual(game.players.map(p => p.name), ['P1', 'P2', 'P0'], 'P0 and P1 tie on A, P1 wins the redraw; seating order continues');
  assert.deepEqual(game.history[0], { type: 'order', draws: [['A', '?'], ['E'], ['A', 'E']], first: 0 });
  assert.ok(game.players.every(p => p.rack.length === 7));
  assert.equal(game.bag.length, 100 - 21);
});

test('first word must cover the centre star with two or more tiles in one unbroken line', () => {
  const game = newGame();
  setRack(game, 0, 'CATSDOG');
  const [c, a, t] = lay(game, 0, 'CAT', 7, 6);
  assert.match((evaluatePlay(game, 0, [{ ...c, row: 7, col: 7 }]) as any).error, /at least two tiles/);
  assert.match((evaluatePlay(game, 0, lay(game, 0, 'CAT', 7, 0)) as any).error, /centre/);
  assert.match((evaluatePlay(game, 0, [c, { ...a, row: 8, col: 7 }]) as any).error, /single row or column/);
  assert.match((evaluatePlay(game, 0, [{ ...c, col: 7 }, { ...t, col: 9 }]) as any).error, /no gaps/);
  assert.match((evaluatePlay(game, 0, [c, { ...a, tileId: c.tileId }]) as any).error, /once/);
  assert.match((evaluatePlay(game, 1, [c, a]) as any).error, /rack/);
  assert.match((playWord(game, 1, [c, a, t]) as any).error, /P0's turn/);
  const result = evaluatePlay(game, 0, [c, a, t]);
  assert.deepEqual(result, { ok: true, words: [{ word: 'CAT', score: 10 }], score: 10, bingo: false, positions: [[7, 6], [7, 7], [7, 8]] });
  assert.equal(playWord(game, 0, [t, c, a]).ok, true, 'placement order does not matter');
  assert.equal(game.players[0].score, 10);
  assert.equal(game.players[0].rack.length, 7, 'rack refills to seven');
  assert.equal(game.turn, 1);
  assert.equal(totalTiles(game), 100);
});

test('premiums apply only to newly placed tiles; every cross word scores', () => {
  const game = newGame();
  put(game, 7, 6, 'C'); put(game, 7, 7, 'A'); put(game, 7, 8, 'T');
  setRack(game, 0, 'OXSEEEE');
  // Parallel play OX under CA forms OX, CO and AX. O sits on a double letter.
  const parallel = evaluatePlay(game, 0, lay(game, 0, 'OX', 8, 6));
  assert.deepEqual(parallel, { ok: true, words: [{ word: 'OX', score: 10 }, { word: 'CO', score: 5 }, { word: 'AX', score: 9 }], score: 24, bingo: false, positions: [[8, 6], [8, 7]] });
  // Hooking S onto CAT doesn't re-use the centre double word.
  assert.equal((evaluatePlay(game, 0, lay(game, 0, 'S', 7, 9)) as any).score, 6);
  // A lone tile can form words in both directions.
  put(game, 6, 9, 'B');
  const both = evaluatePlay(game, 0, lay(game, 0, 'S', 7, 9));
  assert.deepEqual((both as any).words, [{ word: 'CATS', score: 6 }, { word: 'BS', score: 4 }]);
  assert.match((evaluatePlay(game, 0, lay(game, 0, 'OX', 0, 0)) as any).error, /connect/);
  assert.match((evaluatePlay(game, 0, [{ ...lay(game, 0, 'O', 7, 7)[0], row: 7, col: 7 }]) as any).error, /empty squares/);
  // Playing through existing tiles: gaps may be filled by board tiles.
  const through = evaluatePlay(game, 0, [...lay(game, 0, 'E', 7, 5), ...lay(game, 0, 'S', 7, 9)]);
  assert.equal((through as any).words[0].word, 'ECATS');
});

test('word multipliers stack, blanks score zero, and seven tiles earn the 50-point bingo', () => {
  const game = newGame();
  put(game, 0, 4, 'E');
  setRack(game, 0, 'AAAAAAA');
  // A A A A(DL) E A A A from triple word to triple word: (1+1+1+2+1+1+1+1) × 9 + 50.
  const bingo = evaluatePlay(game, 0, lay(game, 0, 'AAAAAAA', 0, 0));
  assert.deepEqual(bingo, { ok: true, words: [{ word: 'AAAAEAAA', score: 81 }], score: 131, bingo: true, positions: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 5], [0, 6], [0, 7]] });

  const blanks = newGame();
  setRack(blanks, 0, '?IEEEEE');
  const play = lay(blanks, 0, 'qI', 7, 7);
  assert.match((evaluatePlay(blanks, 0, [{ ...play[0], letter: undefined }, play[1]]) as any).error, /letter for each blank/);
  assert.match((evaluatePlay(blanks, 0, [{ ...play[0], letter: '1' }, play[1]]) as any).error, /letter for each blank/);
  assert.deepEqual(playWord(blanks, 0, play), { ok: true, score: 2 }, '(Q=0 + I=1) × 2');
  assert.deepEqual(blanks.board[7][7], { ...blanks.board[7][7]!, letter: 'Q', blank: true, value: 0 });
  // The blank keeps its letter and its zero value when played through later.
  setRack(blanks, 1, 'ATEEEEE');
  assert.deepEqual((evaluatePlay(blanks, 1, lay(blanks, 1, 'AT', 8, 7, false)) as any).words, [{ word: 'QAT', score: 2 }]);
});

test('exchanges need seven tiles in the bag, keep the tile count, and end the turn', () => {
  const game = newGame();
  const rack = game.players[0].rack.map(t => t.id);
  assert.match((exchangeTiles(game, 0, []) as any).error, /at least one/);
  assert.match((exchangeTiles(game, 0, [999]) as any).error, /from your rack/);
  assert.match((exchangeTiles(game, 0, [rack[0], rack[0]]) as any).error, /from your rack/);
  assert.match((exchangeTiles(game, 1, [game.players[1].rack[0].id]) as any).error, /turn/);
  assert.equal(exchangeTiles(game, 0, rack.slice(0, 3)).ok, true);
  assert.equal(game.players[0].rack.length, 7);
  assert.equal(game.players[0].rack.filter(t => rack.slice(0, 3).includes(t.id)).length, 0, 'discards are not redrawn');
  assert.equal(totalTiles(game), 100);
  assert.equal(game.turn, 1);
  assert.equal(game.scorelessTurns, 1);
  assert.deepEqual(game.history.at(-1), { type: 'exchange', player: 0, count: 3 });
  game.bag.splice(6);
  assert.match((exchangeTiles(game, 1, [game.players[1].rack[0].id]) as any).error, /at least 7 tiles/);
});

test('casual challenge withdraws the play and the same player redoes the turn', () => {
  const game = newGame(3, 'casual');
  setRack(game, 0, 'CATSDOG');
  const rackBefore = game.players[0].rack.map(t => t.id).sort();
  const bagBefore = game.bag.map(t => t.id).sort();
  playWord(game, 0, lay(game, 0, 'DOGS', 7, 7));
  assert.equal(scrabbleView(game, 0).canChallenge, false, 'the player cannot challenge themselves');
  assert.equal(scrabbleView(game, 2).canChallenge, true, 'any other player can challenge');
  assert.equal(scrabbleView(game, -1).canChallenge, false, 'spectators cannot challenge');
  assert.match((challengeLastPlay(game, 0) as any).error, /own play/);
  assert.deepEqual(challengeLastPlay(game, 2), { ok: true });
  assert.equal(game.board.flat().filter(Boolean).length, 0);
  assert.deepEqual(game.players[0].rack.map(t => t.id).sort(), rackBefore, 'played tiles return to the rack');
  assert.deepEqual(game.bag.map(t => t.id).sort(), bagBefore, 'drawn tiles return to the bag');
  assert.equal(game.players[0].score, 0);
  assert.equal(game.turn, 0, 'casual: redo the turn');
  assert.equal(game.scorelessTurns, 0);
  assert.equal((game.history[1] as any).withdrawn, true);
  assert.deepEqual(game.history.at(-1), { type: 'challenge', player: 0, challenger: 2, mode: 'casual', words: ['DOGS'] });
  assert.match((challengeLastPlay(game, 1) as any).error, /no play/);
  assert.equal(totalTiles(game), 100);
});

test('hard challenge withdraws the play and the player loses the turn', () => {
  const game = newGame(3, 'hard');
  setRack(game, 0, 'CATSDOG');
  playWord(game, 0, lay(game, 0, 'CAT', 7, 7));
  assert.equal(challengeLastPlay(game, 1).ok, true);
  assert.equal(game.board.flat().filter(Boolean).length, 0);
  assert.equal(game.players[0].rack.length, 7);
  assert.equal(game.players[0].score, 0);
  assert.equal(game.turn, 1, 'hard: turn passes');
  assert.equal(game.scorelessTurns, 1, 'a lost challenge is a scoreless turn');
  assert.equal(totalTiles(game), 100);
});

test("a play can be challenged only until the next player's turn is committed", () => {
  const game = newGame(3);
  setRack(game, 0, 'CATSDOG');
  playWord(game, 0, lay(game, 0, 'CAT', 7, 7));
  passTurn(game, 1);
  assert.equal(scrabbleView(game, 2).canChallenge, false);
  assert.match((challengeLastPlay(game, 2) as any).error, /no play/);
  setRack(game, 2, 'SEEEEEE');
  playWord(game, 2, lay(game, 2, 'S', 7, 10));
  assert.deepEqual(scrabbleView(game, 0).lastPlay, { player: 2, words: [{ word: 'CATS', score: 6 }], score: 6, bingo: false, positions: [[7, 10]] });
});

test('going out ends the game; leftover tiles transfer; a challenge can undo the finish', () => {
  const game = newGame(3);
  setRack(game, 0, 'AT'); setRack(game, 1, 'QZ'); setRack(game, 2, 'KE');
  game.bag = [];
  playWord(game, 0, lay(game, 0, 'AT', 7, 7));
  assert.deepEqual(game.result, {
    reason: 'out', outPlayer: 0, scoresBeforeAdjustment: [4, 0, 0], adjustments: [26, -20, -6],
    finalScores: [30, -20, -6], tilesLeft: [[], ['Q', 'Z'], ['K', 'E']], winners: [0],
  });
  assert.match((passTurn(game, 1) as any).error, /over/);
  assert.equal(scrabbleView(game, 1).canChallenge, true, 'the final play can still be challenged');
  challengeLastPlay(game, 1);
  assert.equal(game.result, null);
  assert.deepEqual(game.players.map(p => p.score), [0, 0, 0]);
  assert.equal(game.turn, 0);
  assert.equal(game.history.some(h => h.type === 'end'), false);
});

test('six scoreless turns in a row end the game; ties go to the higher pre-adjustment score', () => {
  const game = newGame(2, 'hard');
  setRack(game, 0, 'K'); setRack(game, 1, 'DA');
  game.players[0].score = 20; game.players[1].score = 18;
  setRack(game, 0, 'KAT');
  playWord(game, 0, lay(game, 0, 'AT', 7, 7)); // 4 points resets the streak
  challengeLastPlay(game, 1); // hard: lost turn, scoreless 1
  passTurn(game, 1); passTurn(game, 0); passTurn(game, 1); passTurn(game, 0);
  assert.equal(game.result, null);
  assert.equal(game.scorelessTurns, 5);
  passTurn(game, 1);
  // P0: 20 - (K5+A1+T1) = 13; P1: 18 - 3 = 15.
  assert.deepEqual(game.result && { ...game.result, tilesLeft: undefined }, {
    reason: 'scoreless', outPlayer: null, scoresBeforeAdjustment: [20, 18], adjustments: [-7, -3], finalScores: [13, 15], winners: [1], tilesLeft: undefined,
  });

  const tie = newGame(2);
  setRack(tie, 0, 'K'); setRack(tie, 1, 'DA');
  tie.players[0].score = 20; tie.players[1].score = 18;
  for (let i = 0; i < 6; i++) passTurn(tie, i % 2);
  assert.deepEqual(tie.result!.finalScores, [15, 15]);
  assert.deepEqual(tie.result!.winners, [0], 'tie broken by score before deductions');
});

test('a fully played seeded game conserves tiles and always reaches an end', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const game = newGame(2 + (seed % 3), seed % 2 ? 'casual' : 'hard', seed);
    let guard = 0;
    while (!game.result && guard++ < 500) {
      const p = game.turn;
      const rack = game.players[p].rack;
      // Try to lay the first two-to-one tiles somewhere adjacent to the board; otherwise exchange or pass.
      let played = false;
      if (game.board.flat().every(c => !c) && rack.length >= 2) {
        played = playWord(game, p, rack.slice(0, 2).map((t, i) => ({ tileId: t.id, row: 7, col: 7 + i, letter: 'E' }))).ok;
      }
      for (let r = 0; r < 15 && !played; r++) for (let c = 0; c < 15 && !played; c++) {
        played = playWord(game, p, [{ tileId: rack[0].id, row: r, col: c, letter: 'E' }]).ok;
      }
      if (!played && !exchangeTiles(game, p, [rack[0].id]).ok) passTurn(game, p);
      if (guard % 7 === 0 && game.lastPlay) challengeLastPlay(game, (game.lastPlay.player + 1) % game.players.length);
      assert.equal(totalTiles(game), 100);
    }
    assert.ok(game.result, `seed ${seed} finished`);
    assert.equal(game.result!.adjustments.reduce((a, b) => a + b, 0) <= 0 || game.result!.reason === 'out', true);
  }
});

function event(socket: any, name: string, predicate = (_: any) => true): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(name, handler); reject(new Error(`Timed out: ${name}`)); }, 3000);
    const handler = (data: any) => { if (predicate(data)) { clearTimeout(timer); socket.off(name, handler); resolve(data); } };
    socket.on(name, handler);
  });
}

test('rooms: create, join, start, private racks, preview, play, challenge, spectators and resume', async () => {
  const http = createServer(); const server = new Server(http); setupOtherGames(server, { rng: seeded(3) });
  await new Promise<void>(r => http.listen(0, '127.0.0.1', r));
  const port = (http.address() as any).port;
  const sockets: any[] = [];
  async function client() {
    const s = connect(`http://127.0.0.1:${port}/games`, { transports: ['websocket'], reconnection: false });
    sockets.push(s); await event(s, 'connect'); return s;
  }
  async function send(s: any, command: string, data = {}, predicate = (_: any) => true) {
    const result = event(s, 'roomState', predicate); s.emit(command, data); return result;
  }
  const error = async (s: any, command: string, data = {}) => { const e = event(s, 'roomError'); s.emit(command, data); return (await e).message; };
  try {
    const host = await client();
    const session = event(host, 'roomSession');
    let state = await send(host, 'createRoom', { game: 'scrabble', name: 'Hana', challengeMode: 'hard' });
    const { code, token } = await session;
    assert.equal(state.code, code); assert.equal(state.isHost, true); assert.equal(state.status, 'lobby'); assert.equal(state.challengeMode, 'hard');
    const guest = await client();
    assert.match(await error(guest, 'joinRoom', { code: 'NOPE00', name: 'Gus' }), /not found/);
    const listed = event(guest, 'rooms', list => list.some((r: any) => r.code === code && r.players === 2));
    state = await send(guest, 'joinRoom', { code, name: 'Gus' });
    await listed;
    assert.equal(state.myRole, 'player'); assert.equal(state.members.length, 2);
    assert.match(await error(guest, 'startGame'), /host/);
    state = await send(host, 'setChallengeMode', { mode: 'casual' }, s => s.challengeMode === 'casual');
    assert.equal(state.challengeMode, 'casual');

    const guestStarted = event(guest, 'roomState', s => s.status === 'playing');
    state = await send(host, 'startGame', {}, s => s.status === 'playing');
    const guestState = await guestStarted;
    const sc = state.scrabble;
    assert.equal(sc.players.length, 2); assert.equal(sc.bagCount, 86);
    assert.equal(sc.rack.length, 7); assert.equal(guestState.scrabble.rack.length, 7);
    assert.notDeepEqual(sc.rack.map((t: any) => t.id).sort(), guestState.scrabble.rack.map((t: any) => t.id).sort(), 'each player sees only their own rack');
    assert.equal(JSON.stringify(guestState).includes('"rack":[{') && guestState.scrabble.players.every((p: any) => !('rack' in p)), true);

    const watcher = await client();
    state = await send(watcher, 'joinRoom', { code, name: 'Wren' });
    assert.equal(state.myRole, 'spectator'); assert.deepEqual(state.scrabble.rack, []); assert.equal(state.scrabble.myIndex, -1);

    const [first, second] = sc.myIndex === sc.turn ? [host, guest] : [guest, host];
    const firstState = sc.myIndex === sc.turn ? state.scrabble && sc : guestState.scrabble;
    const tiles = firstState.rack.slice(0, 2);
    const placements = tiles.map((t: any, i: number) => ({ tileId: t.id, row: 7, col: 7 + i, letter: 'E' }));
    const preview = await new Promise<any>(resolve => first.emit('scrabble:preview', { placements }, resolve));
    assert.equal(preview.ok, true); assert.equal(preview.words.length, 1);
    assert.match(await error(second, 'scrabble:play', { placements }), /turn|rack/);

    const secondSees = event(second, 'roomState', s => s.scrabble.lastPlay);
    state = await send(first, 'scrabble:play', { placements }, s => s.scrabble.lastPlay);
    assert.equal(state.scrabble.canChallenge, false);
    const challengerView = await secondSees;
    assert.equal(challengerView.scrabble.canChallenge, true);
    assert.equal(challengerView.scrabble.lastPlay.score, preview.score);

    const firstReverted = event(first, 'roomState', s => !s.scrabble.lastPlay);
    state = await send(second, 'scrabble:challenge', {}, s => !s.scrabble.lastPlay);
    assert.equal(state.scrabble.firstMove, true, 'challenged tiles leave the board');
    assert.equal(state.scrabble.turn, (await firstReverted).scrabble.myIndex, 'casual mode: same player goes again');

    assert.match(await error(first, 'leaveRoom'), /playing/);
    assert.match(await error(host, 'setChallengeMode', { mode: 'hard' }), /between games/);

    // Resume with the saved token from a fresh connection takes over the seat.
    host.disconnect();
    const back = await client();
    state = await send(back, 'resumeRoom', { code, token }, s => s.isHost);
    assert.equal(state.isHost, true); assert.equal(state.scrabble.rack.length, 7);
    const expired = await client(); const gone = event(expired, 'sessionExpired');
    expired.emit('resumeRoom', { code, token: 'bogus' }); await gone;

    state = await send(back, 'returnToLobby', {}, s => s.status === 'lobby');
    assert.equal(state.scrabble, null);
    state = await send(watcher, 'setRole', { role: 'player' }, s => s.myRole === 'player');
    assert.equal(state.myRole, 'player');
    const left = event(watcher, 'roomLeft'); watcher.emit('leaveRoom'); await left;
    guest.emit('scrabble:play', null); guest.emit('leaveRoom', 'junk');
    await new Promise(r => setTimeout(r, 50));
    assert.equal(guest.connected, true, 'malformed requests are ignored');
  } finally { for (const s of sockets) s.disconnect(); await new Promise<void>(r => server.close(() => r())); }
});

test('rooms: offline host controls pass to a connected player, and empty rooms leave the directory', async () => {
  const http = createServer(); const server = new Server(http); setupOtherGames(server, { rng: seeded(5) });
  await new Promise<void>(r => http.listen(0, '127.0.0.1', r));
  const port = (http.address() as any).port;
  const sockets: any[] = [];
  async function client() {
    const s = connect(`http://127.0.0.1:${port}/games`, { transports: ['websocket'], reconnection: false });
    sockets.push(s); await event(s, 'connect'); return s;
  }
  const send = (s: any, command: string, data = {}, predicate = (_: any) => true) => { const r = event(s, 'roomState', predicate); s.emit(command, data); return r; };
  try {
    const host = await client();
    const { code } = await send(host, 'createRoom', { game: 'scrabble', name: 'Host' });
    const player = await client(); await send(player, 'joinRoom', { code, name: 'Player' });
    const watcher = await client(); await send(watcher, 'joinRoom', { code, name: 'Watcher' });
    await send(watcher, 'setRole', { role: 'spectator' }, s => s.myRole === 'spectator');
    await send(host, 'startGame', {}, s => s.status === 'playing');
    const hostGone = event(player, 'roomState', s => !s.hostOnline);
    host.disconnect();
    const playerView = await hostGone;
    assert.equal(playerView.canHost, true);
    const watcherView = await event(watcher, 'roomState', s => !s.hostOnline);
    assert.equal(watcherView.canHost, false, 'spectators cannot take over while a player is online');
    const denied = event(watcher, 'roomError'); watcher.emit('returnToLobby');
    assert.match((await denied).message, /host/);
    const state = await send(player, 'returnToLobby', {}, s => s.status === 'lobby');
    assert.equal(state.isHost, true, 'the player claimed the host role');

    const observer = connect(`http://127.0.0.1:${port}/games`, { transports: ['websocket'], reconnection: false });
    sockets.push(observer);
    const listed = await event(observer, 'rooms', list => list.some((r: any) => r.code === code));
    assert.equal(listed.find((r: any) => r.code === code).host, 'Player');
    const hidden = event(observer, 'rooms', list => !list.some((r: any) => r.code === code));
    player.disconnect(); watcher.disconnect();
    await hidden;
  } finally { for (const s of sockets) s.disconnect(); await new Promise<void>(r => server.close(() => r())); }
});
