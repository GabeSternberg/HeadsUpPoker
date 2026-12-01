/**
 * "Other games" rooms, served on their own Socket.IO namespace (/games) so they never touch
 * poker tables. A room has a host, players and spectators; the host starts the game.
 * Scrabble is the first (and currently only) game.
 */
import { randomBytes, randomUUID } from 'crypto';
import { Server, Socket } from 'socket.io';
import {
  ChallengeMode, MAX_PLAYERS, MIN_PLAYERS, Rng, ScrabbleGame,
  challengeLastPlay, createScrabbleGame, evaluatePlay, exchangeTiles, passTurn, playWord, scrabbleView,
} from './scrabble';

export const GAME_KINDS = ['scrabble'] as const;
export type GameKind = typeof GAME_KINDS[number];
type Role = 'player' | 'spectator';

interface Member { id: string; token: string; socketId: string; name: string; role: Role }
interface Room {
  code: string; game: GameKind; host: string; members: Map<string, Member>;
  challengeMode: ChallengeMode; scrabble: ScrabbleGame | null; updated: number;
}

const MAX_ROOMS = 200;
const MAX_MEMBERS = 30;
const EXPIRY_MS = 24 * 60 * 60 * 1000;
const isChallengeMode = (value: unknown): value is ChallengeMode => value === 'casual' || value === 'hard';
function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name && name.length <= 30 && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
}

export function setupOtherGames(io: Server, options: { rng?: Rng } = {}): void {
  const nsp = io.of('/games');
  const rooms = new Map<string, Room>();
  const online = (m: Member) => nsp.sockets.has(m.socketId);
  const inProgress = (r: Room) => !!r.scrabble && !r.scrabble.result;
  const status = (r: Room) => !r.scrabble ? 'lobby' : r.scrabble.result ? 'finished' : 'playing';
  const players = (r: Room) => [...r.members.values()].filter(m => m.role === 'player');
  const gameIndex = (r: Room, m: Member) => r.scrabble ? r.scrabble.players.findIndex(p => p.id === m.id) : -1;
  // An offline host can't block the room: a connected player (or anyone, if no player is online) may take over.
  const canHost = (r: Room, m: Member) => {
    const host = r.members.get(r.host);
    if (host === m) return true;
    if (host && online(host)) return false;
    return m.role === 'player' || !players(r).some(online);
  };

  // Rooms with nobody online stay resumable but are hidden from the directory.
  function summary() {
    return [...rooms.values()].filter(r => [...r.members.values()].some(online)).map(r => ({
      code: r.code, game: r.game, host: r.members.get(r.host)?.name ?? 'Host',
      players: r.scrabble ? r.scrabble.players.length : players(r).length, maxPlayers: MAX_PLAYERS, status: status(r),
    }));
  }
  const directory = () => nsp.emit('rooms', summary());

  function view(r: Room, m: Member) {
    const host = r.members.get(r.host);
    const index = gameIndex(r, m);
    const game = r.scrabble && scrabbleView(r.scrabble, index);
    const memberById = new Map([...r.members.values()].map(member => [member.id, member]));
    return {
      code: r.code, game: r.game, status: status(r), challengeMode: r.challengeMode,
      myId: m.id, myRole: m.role, isHost: r.host === m.token, canHost: canHost(r, m),
      hostName: host?.name ?? 'Host', hostOnline: !!host && online(host),
      minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS,
      members: [...r.members.values()].map(member => ({ id: member.id, name: member.name, role: member.role, connected: online(member), isHost: member.token === r.host })),
      scrabble: game && { ...game, players: game.players.map(p => ({ ...p, connected: !!memberById.get(p.id) && online(memberById.get(p.id)!) })) },
    };
  }

  function broadcast(r: Room) {
    r.updated = Date.now();
    for (const m of r.members.values()) if (online(m)) nsp.to(m.socketId).emit('roomState', view(r, m));
    directory();
  }

  const cleanup = setInterval(() => {
    for (const [code, r] of rooms) if (Date.now() - r.updated > EXPIRY_MS && ![...r.members.values()].some(online)) rooms.delete(code);
  }, 60_000);
  cleanup.unref();
  io.engine.on('close', () => clearInterval(cleanup));

  nsp.on('connection', (socket: Socket) => {
    let room: Room | undefined;
    let member: Member | undefined;
    const error = (message: string) => { socket.emit('roomError', { message }); };
    socket.emit('rooms', summary());

    function attach(r: Room, m: Member) {
      room = r; member = m; m.socketId = socket.id;
      socket.emit('roomSession', { code: r.code, token: m.token });
      broadcast(r);
    }
    // Every room handler checks membership and payload shape before touching state.
    function on(event: string, handler: (data: any, r: Room, m: Member) => void) {
      socket.on(event, (data: unknown = {}) => {
        if (!room || !member || member.socketId !== socket.id || !room.members.has(member.token)) return;
        if (!data || typeof data !== 'object') return error('Invalid request.');
        handler(data, room, member);
      });
    }
    function hostOnly(r: Room, m: Member) {
      if (!canHost(r, m)) { error('Only the host can do that.'); return false; }
      if (r.host !== m.token) r.host = m.token; // claim an offline host's role
      return true;
    }
    function newMember(name: string, role: Role): Member {
      return { id: randomUUID(), token: randomBytes(24).toString('hex'), socketId: socket.id, name, role };
    }

    socket.on('createRoom', (data: any = {}) => {
      if (room || !data || typeof data !== 'object') return;
      if (!GAME_KINDS.includes(data.game)) return error('Choose a game.');
      const name = cleanName(data.name);
      if (!name) return error('Enter a name from 1 to 30 characters.');
      if (rooms.size >= MAX_ROOMS) return error('Room limit reached. Please join an existing room.');
      let code: string;
      do { code = randomBytes(3).toString('hex').toUpperCase(); } while (rooms.has(code));
      const m = newMember(name, 'player');
      const r: Room = {
        code, game: data.game, host: m.token, members: new Map([[m.token, m]]),
        challengeMode: isChallengeMode(data.challengeMode) ? data.challengeMode : 'casual', scrabble: null, updated: Date.now(),
      };
      rooms.set(code, r);
      attach(r, m);
    });

    socket.on('joinRoom', (data: any = {}) => {
      if (room || !data || typeof data !== 'object' || typeof data.code !== 'string') return;
      const r = rooms.get(data.code.trim().toUpperCase());
      if (!r) return error('Room not found. Check the code or create a new room.');
      const name = cleanName(data.name);
      if (!name) return error('Enter a name from 1 to 30 characters.');
      if (r.members.size >= MAX_MEMBERS) return error('This room is full.');
      const seatFree = !r.scrabble && players(r).length < MAX_PLAYERS;
      const m = newMember(name, seatFree ? 'player' : 'spectator');
      r.members.set(m.token, m);
      attach(r, m);
    });

    socket.on('resumeRoom', (data: any = {}) => {
      if (room || !data || typeof data !== 'object') return;
      const r = typeof data.code === 'string' ? rooms.get(data.code) : undefined;
      const m = r && typeof data.token === 'string' ? r.members.get(data.token) : undefined;
      if (!r || !m) { socket.emit('sessionExpired'); return; }
      const previous = nsp.sockets.get(m.socketId);
      if (previous && previous.id !== socket.id) previous.disconnect(true);
      attach(r, m);
    });

    on('leaveRoom', (_data, r, m) => {
      if (inProgress(r) && gameIndex(r, m) >= 0) return error('You are playing in this game. Finish it, or ask the host to end it, before leaving.');
      r.members.delete(m.token);
      if (r.host === m.token) r.host = ([...r.members.values()].find(online) ?? r.members.values().next().value)?.token ?? '';
      room = undefined; member = undefined;
      socket.emit('roomLeft');
      if (!r.members.size) { rooms.delete(r.code); directory(); } else broadcast(r);
    });

    on('setChallengeMode', (data, r, m) => {
      if (!hostOnly(r, m)) return;
      if (inProgress(r)) return error('Change the challenge mode between games.');
      if (!isChallengeMode(data.mode)) return error('Choose casual or hard.');
      r.challengeMode = data.mode;
      broadcast(r);
    });

    on('setRole', (data, r, m) => {
      if (data.role !== 'player' && data.role !== 'spectator') return error('Choose player or spectator.');
      if (inProgress(r)) return error('You can switch between playing and watching between games.');
      if (data.role === 'player' && m.role !== 'player' && players(r).length >= MAX_PLAYERS) return error(`This game allows at most ${MAX_PLAYERS} players.`);
      m.role = data.role;
      broadcast(r);
    });

    on('startGame', (_data, r, m) => {
      if (!hostOnly(r, m)) return;
      if (inProgress(r)) return error('A game is already in progress.');
      const seated = players(r);
      if (seated.length < MIN_PLAYERS || seated.length > MAX_PLAYERS) return error(`Scrabble needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players.`);
      if (!seated.every(online)) return error('Every player must be connected to start.');
      r.scrabble = createScrabbleGame(seated.map(p => ({ id: p.id, name: p.name })), r.challengeMode, options.rng);
      broadcast(r);
    });

    on('returnToLobby', (_data, r, m) => {
      if (!hostOnly(r, m)) return;
      r.scrabble = null;
      broadcast(r);
    });

    socket.on('scrabble:preview', (data: any, ack: unknown) => {
      if (typeof ack !== 'function') return;
      if (!room?.scrabble || !member || !data || typeof data !== 'object') return ack({ ok: false, error: 'No game in progress.' });
      ack(evaluatePlay(room.scrabble, gameIndex(room, member), data.placements));
    });

    function scrabbleAction(event: string, act: (game: ScrabbleGame, index: number, data: any) => { ok: boolean; error?: string }) {
      on(event, (data, r, m) => {
        if (!r.scrabble) return error('No game in progress.');
        const result = act(r.scrabble, gameIndex(r, m), data);
        if (!result.ok) return error(result.error ?? 'That move is not allowed.');
        broadcast(r);
      });
    }
    scrabbleAction('scrabble:play', (game, index, data) => playWord(game, index, data.placements));
    scrabbleAction('scrabble:exchange', (game, index, data) => exchangeTiles(game, index, data.tileIds));
    scrabbleAction('scrabble:pass', (game, index) => passTurn(game, index));
    scrabbleAction('scrabble:challenge', (game, index) => challengeLastPlay(game, index));

    socket.on('disconnect', () => {
      if (room && member?.socketId === socket.id && room.members.has(member.token)) broadcast(room);
    });
  });
}
