import { useEffect, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { ChallengeMode, GameKind, RoomSummary, RoomView } from '../otherGamesTypes';
import Scrabble from './Scrabble';
import '../otherGames.css';

const SERVER_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:3001';
const SESSION_KEY = 'otherGamesSession';
const GAMES: Record<GameKind, { name: string; players: string }> = {
  scrabble: { name: 'Scrabble', players: '2–4 players' },
};
const CHALLENGE_MODES: Record<ChallengeMode, { name: string; detail: string }> = {
  casual: { name: 'Casual', detail: 'A challenged player takes their tiles back and redoes the turn.' },
  hard: { name: 'Hard', detail: 'A challenged player takes their tiles back and loses the turn.' },
};

export default function OtherGames() {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [room, setRoom] = useState<RoomView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errorTimer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    const s = io(`${SERVER_URL}/games`, { reconnection: true, reconnectionAttempts: Infinity, reconnectionDelay: 1500 });
    setSocket(s);
    const showError = (message: string, sticky = false) => {
      clearTimeout(errorTimer.current);
      setError(message);
      if (!sticky) errorTimer.current = setTimeout(() => setError(null), 4000);
    };
    const clear = () => { sessionStorage.removeItem(SESSION_KEY); setRoom(null); };
    s.on('connect', () => {
      setConnected(true);
      const saved = sessionStorage.getItem(SESSION_KEY);
      if (saved) { try { s.emit('resumeRoom', JSON.parse(saved)); } catch { sessionStorage.removeItem(SESSION_KEY); } }
    });
    s.on('disconnect', reason => {
      setConnected(false);
      // The server only disconnects us when this seat is opened somewhere else.
      if (reason === 'io server disconnect') { clear(); showError('This room was opened in another tab or window.', true); s.connect(); }
    });
    s.on('rooms', setRooms);
    s.on('roomSession', data => sessionStorage.setItem(SESSION_KEY, JSON.stringify(data)));
    s.on('roomState', (state: RoomView) => setRoom(state));
    s.on('roomLeft', () => { clear(); setError(null); });
    s.on('sessionExpired', () => { clear(); showError('Your previous room has closed.', true); });
    s.on('roomError', (data: { message: string }) => showError(data.message));
    return () => { clearTimeout(errorTimer.current); s.disconnect(); };
  }, []);

  return <div className="og-app">
    <h1>{room ? GAMES[room.game].name : 'Other games'}</h1>
    {socket && room && !connected && <div className="error">Disconnected — reconnecting to your room…</div>}
    {error && <div className="error" role="alert">{error}</div>}
    {!socket ? null : !room ? <Directory socket={socket} rooms={rooms} connected={connected} />
      : <>
        <RoomHeader socket={socket} room={room} />
        {room.status === 'lobby' ? <RoomLobby socket={socket} room={room} /> : <Scrabble socket={socket} room={room} />}
      </>}
  </div>;
}

function Directory({ socket, rooms, connected }: { socket: Socket; rooms: RoomSummary[]; connected: boolean }) {
  const [name, setName] = useState(() => localStorage.getItem('pokerName') || '');
  const [code, setCode] = useState(() => new URLSearchParams(location.search).get('room')?.toUpperCase() || '');
  const [game, setGame] = useState<GameKind>('scrabble');
  const [mode, setMode] = useState<ChallengeMode>('casual');
  const ready = connected && !!name.trim();
  const send = (event: string, data: object) => {
    localStorage.setItem('pokerName', name.trim());
    socket.emit(event, { ...data, name: name.trim() });
  };
  const status = (r: RoomSummary) => r.status === 'lobby' ? 'In lobby' : r.status === 'playing' ? 'Playing' : 'Finished';
  return <div className="og-panel">
    <h2>Start a room</h2>
    <label className="og-field">Your name
      <input maxLength={30} value={name} onChange={e => setName(e.target.value)} placeholder="Name shown to other players" />
    </label>
    <form onSubmit={e => { e.preventDefault(); send('createRoom', { game, challengeMode: mode }); }}>
      <label className="og-field">Game
        <select value={game} onChange={e => setGame(e.target.value as GameKind)}>
          {(Object.keys(GAMES) as GameKind[]).map(g => <option key={g} value={g}>{GAMES[g].name} · {GAMES[g].players}</option>)}
        </select>
      </label>
      <ChallengeModePicker value={mode} onChange={setMode} />
      <button className="btn btn-good" disabled={!ready}>Create room</button>
    </form>

    <h3>Join a room</h3>
    <form className="og-row" onSubmit={e => { e.preventDefault(); send('joinRoom', { code }); }}>
      <input aria-label="Room code" placeholder="Room code" value={code} maxLength={6} onChange={e => setCode(e.target.value.toUpperCase())} />
      <button className="btn" disabled={!ready || !code.trim()}>Join by code</button>
    </form>
    {!connected && <p className="og-muted">Connecting to the server…</p>}
    {connected && !name.trim() && <p className="og-muted">Enter your name to create or join a room.</p>}

    <h3>Open rooms</h3>
    {rooms.length === 0 && <p className="og-muted">No rooms yet. Create the first one.</p>}
    {rooms.map(r => <div className="og-room-row" key={r.code}>
      <div>
        <strong>{r.host}'s {GAMES[r.game].name} room</strong>
        <small>{r.code} · {r.players}/{r.maxPlayers} players · {status(r)}</small>
      </div>
      <button className="btn" disabled={!ready} onClick={() => send('joinRoom', { code: r.code })}>{r.status === 'lobby' && r.players < r.maxPlayers ? 'Join' : 'Watch'}</button>
    </div>)}
  </div>;
}

function ChallengeModePicker({ value, onChange, disabled }: { value: ChallengeMode; onChange: (mode: ChallengeMode) => void; disabled?: boolean }) {
  return <fieldset className="og-modes" disabled={disabled}>
    <legend>Challenge mode</legend>
    {(Object.keys(CHALLENGE_MODES) as ChallengeMode[]).map(m => <label key={m} className={`og-mode${value === m ? ' active' : ''}`}>
      <input type="radio" name="challenge-mode" value={m} checked={value === m} onChange={() => onChange(m)} />
      <span><strong>{CHALLENGE_MODES[m].name}</strong><small>{CHALLENGE_MODES[m].detail}</small></span>
    </label>)}
  </fieldset>;
}

function RoomHeader({ socket, room }: { socket: Socket; room: RoomView }) {
  const [copied, setCopied] = useState(false);
  const me = room.members.find(m => m.id === room.myId);
  const playing = room.status === 'playing' && !!room.scrabble && room.scrabble.myIndex >= 0;
  return <div className="og-panel og-room-header">
    <div className="og-row">
      <strong>{GAMES[room.game].name} room <span className="table-code">{room.code}</span></strong>
      <span className="og-muted">Host: <b>{room.hostName}</b>{room.isHost ? ' (you)' : room.hostOnline ? '' : ' (offline)'}</span>
      {me && <span className="og-muted">You: <b>{me.name}</b> · {me.role === 'player' ? 'player' : 'spectator'}</span>}
    </div>
    <div className="og-row">
      <button className="btn btn-info" onClick={async () => {
        try { await navigator.clipboard.writeText(`${location.origin}${location.pathname}?room=${room.code}`); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); }
      }}>{copied ? 'Link copied' : 'Copy invite link'}</button>
      <button className="btn" disabled={playing} title={playing ? 'Finish the game, or ask the host to end it, before leaving.' : undefined}
        onClick={() => socket.emit('leaveRoom')}>Leave room</button>
    </div>
    {room.canHost && !room.isHost && <p className="og-muted">The host is offline, so you can use the host controls.</p>}
  </div>;
}

function RoomLobby({ socket, room }: { socket: Socket; room: RoomView }) {
  const players = room.members.filter(m => m.role === 'player');
  const spectators = room.members.filter(m => m.role === 'spectator');
  const me = room.members.find(m => m.id === room.myId)!;
  const offline = players.filter(p => !p.connected);
  const canStart = players.length >= room.minPlayers && players.length <= room.maxPlayers && offline.length === 0;
  const why = players.length < room.minPlayers ? `Need at least ${room.minPlayers} players.`
    : offline.length ? `Waiting for ${offline.map(p => p.name).join(', ')} to reconnect.` : '';
  const member = (m: RoomView['members'][number]) => <li key={m.id}>
    <span>{m.name}{m.id === room.myId ? ' (you)' : ''}</span>
    {m.isHost && <span className="og-tag host">Host</span>}
    {!m.connected && <span className="og-tag">Offline</span>}
  </li>;
  return <div className="og-panel og-lobby">
    <div className="og-lobby-grid">
      <section>
        <h3>Players <span className="og-count">{players.length}/{room.maxPlayers}</span></h3>
        {players.length ? <ul className="og-members">{players.map(member)}</ul> : <p className="og-muted">No players yet.</p>}
        <h3>Watching <span className="og-count">{spectators.length}</span></h3>
        {spectators.length ? <ul className="og-members">{spectators.map(member)}</ul> : <p className="og-muted">No spectators.</p>}
        {me.role === 'player'
          ? <button className="btn" onClick={() => socket.emit('setRole', { role: 'spectator' })}>Watch instead</button>
          : <button className="btn btn-good" disabled={players.length >= room.maxPlayers} onClick={() => socket.emit('setRole', { role: 'player' })}>
            {players.length >= room.maxPlayers ? 'Player seats are full' : 'Join as a player'}
          </button>}
      </section>
      <section>
        {room.canHost
          ? <ChallengeModePicker value={room.challengeMode} onChange={mode => socket.emit('setChallengeMode', { mode })} />
          : <p><span className="og-muted">Challenge mode:</span> <b>{CHALLENGE_MODES[room.challengeMode].name}</b> — {CHALLENGE_MODES[room.challengeMode].detail}</p>}
        <details className="og-rules">
          <summary>How this Scrabble works</summary>
          <ul>
            <li>Standard rules: 100 tiles, 15×15 board, racks of 7, first word covers the centre star, 50-point bonus for using all 7 tiles.</li>
            <li>Every word is accepted when played. After a play, any other player can press <b>Challenge</b> until the next turn is played. A challenge always succeeds.</li>
            <li>The game ends when someone uses their last tile with the bag empty, or after six scoreless turns in a row. Unplayed tiles are subtracted; a player who goes out adds them.</li>
          </ul>
        </details>
        {room.canHost
          ? <><button className="btn btn-good og-start" disabled={!canStart} onClick={() => socket.emit('startGame')}>Start game</button>{why && <p className="og-muted">{why}</p>}</>
          : <p className="og-muted">Waiting for {room.hostName} to start the game. {why}</p>}
      </section>
    </div>
  </div>;
}
