import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent } from 'react';
import { Socket } from 'socket.io-client';
import { HistoryEntry, Placement, PlayPreview, RoomView, ScrabbleView } from '../otherGamesTypes';

const SIZE = 15;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const PREMIUM: Record<string, { label: string; className: string; title: string }> = {
  T: { label: 'TW', className: 'tw', title: 'Triple word score' },
  D: { label: 'DW', className: 'dw', title: 'Double word score' },
  t: { label: 'TL', className: 'tl', title: 'Triple letter score' },
  d: { label: 'DL', className: 'dl', title: 'Double letter score' },
  '*': { label: '★', className: 'star', title: 'Centre star · double word score' },
};
/** Standard notation: columns A–O, rows 1–15. */
const squareName = (row: number, col: number) => `${String.fromCharCode(65 + col)}${row + 1}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function Tile({ letter, value, blank, tentative, size = 'board' }: { letter: string; value: number; blank?: boolean; tentative?: boolean; size?: 'board' | 'rack' }) {
  const isBlank = blank || letter === '?';
  return <span className={`sc-tile sc-tile-${size}${isBlank ? ' blank' : ''}${tentative ? ' tentative' : ''}`}>
    <span className="sc-tile-letter">{letter === '?' ? '' : letter}</span>
    {!isBlank && <span className="sc-tile-value">{value}</span>}
  </span>;
}

export function describeEntry(entry: HistoryEntry, game: ScrabbleView): string {
  const name = (i: number) => game.players[i]?.name ?? 'Player';
  switch (entry.type) {
    case 'order':
      return `Draw for first turn: ${entry.draws.map((letters, i) => `${name(i)} drew ${letters.map(l => l === '?' ? 'a blank' : l).join(', then ')}`).join('; ')}. ${name(entry.first)} goes first.`;
    case 'play':
      return `${name(entry.player)} played ${entry.words.length === 1 && !entry.bingo ? entry.words[0].word : `${entry.words.map(w => `${w.word} (${w.score})`).join(', ')}${entry.bingo ? ' + 50 bingo' : ''}`} for ${entry.score}.`;
    case 'exchange':
      return `${name(entry.player)} exchanged ${plural(entry.count, 'tile')}.`;
    case 'pass':
      return `${name(entry.player)} passed.`;
    case 'challenge':
      return `${name(entry.challenger)} challenged ${entry.words.join(', ')}. ${name(entry.player)} ${entry.mode === 'casual' ? 'takes the turn again' : 'loses the turn'}.`;
    case 'end':
      return entry.reason === 'out' ? `Game over: ${name(game.result?.outPlayer ?? 0)} went out.` : 'Game over: six scoreless turns in a row.';
  }
}

export default function Scrabble({ socket, room }: { socket: Socket; room: RoomView }) {
  const game = room.scrabble!;
  const me = game.myIndex;
  const isPlayer = me >= 0;
  const over = !!game.result;
  const myTurn = isPlayer && !over && game.turn === me;
  const canArrange = isPlayer && !over;

  const [order, setOrder] = useState<number[]>([]);
  const [placed, setPlaced] = useState<Placement[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [cursor, setCursor] = useState<{ row: number; col: number; across: boolean } | null>(null);
  const [exchange, setExchange] = useState<number[] | null>(null);
  const [blankFor, setBlankFor] = useState<{ tileId: number; row: number; col: number } | null>(null);
  const [preview, setPreview] = useState<PlayPreview | null>(null);
  const [confirmChallenge, setConfirmChallenge] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const previewRequest = useRef(0);

  const rackById = useMemo(() => new Map(game.rack.map(t => [t.id, t])), [game.rack]);
  const rackKey = game.rack.map(t => t.id).join(',');

  // Keep the player's own rack arrangement across updates: drop tiles that left, append new ones.
  useEffect(() => {
    const ids = game.rack.map(t => t.id);
    setOrder(previous => {
      const kept = previous.filter(id => ids.includes(id));
      return [...kept, ...ids.filter(id => !kept.includes(id))];
    });
  }, [rackKey]);

  // Tiles laid out locally disappear if they were played, or if someone else took the square.
  useEffect(() => {
    setPlaced(previous => {
      const next = previous.filter(p => rackById.has(p.tileId) && !game.board[p.row][p.col]);
      return next.length === previous.length ? previous : next;
    });
    if (selected !== null && !rackById.has(selected)) setSelected(null);
  }, [game.board, rackById]);

  useEffect(() => { setConfirmChallenge(false); setExchange(null); }, [game.moveNumber]);
  useEffect(() => { if (over) { setPlaced([]); setCursor(null); setSelected(null); } }, [over]);

  useEffect(() => {
    const id = ++previewRequest.current;
    if (!placed.length || !canArrange) { setPreview(null); return; }
    socket.emit('scrabble:preview', { placements: placed }, (result: PlayPreview) => {
      if (id === previewRequest.current) setPreview(result);
    });
  }, [placed, game.moveNumber, canArrange, socket]);

  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(null), 2500);
    return () => clearTimeout(timer);
  }, [hint]);

  const placedAt = (row: number, col: number) => placed.find(p => p.row === row && p.col === col);
  const filled = (row: number, col: number, extra?: [number, number]) =>
    !!game.board[row][col] || !!placedAt(row, col) || (!!extra && extra[0] === row && extra[1] === col);
  const rackTiles = order.map(id => rackById.get(id)).filter((t): t is NonNullable<typeof t> => !!t);
  const available = rackTiles.filter(t => !placed.some(p => p.tileId === t.id));
  const recent = new Set((game.lastPlay?.positions ?? []).map(([r, c]) => r * SIZE + c));

  function nextEmpty(row: number, col: number, across: boolean, extra?: [number, number]) {
    while (row < SIZE && col < SIZE && filled(row, col, extra)) { if (across) col++; else row++; }
    return row < SIZE && col < SIZE ? { row, col, across } : null;
  }

  function place(tileId: number, row: number, col: number, letter?: string) {
    const tile = rackById.get(tileId);
    if (!tile || !canArrange || game.board[row][col]) return;
    const chosen = letter ?? placed.find(p => p.tileId === tileId)?.letter;
    if (tile.letter === '?' && !chosen) { setBlankFor({ tileId, row, col }); return; }
    setPlaced(previous => [
      ...previous.filter(p => p.tileId !== tileId && !(p.row === row && p.col === col)),
      { tileId, row, col, ...(tile.letter === '?' ? { letter: chosen } : {}) },
    ]);
  }
  const unplace = (tileId: number) => setPlaced(previous => previous.filter(p => p.tileId !== tileId));
  const recall = () => { setPlaced([]); setCursor(null); setSelected(null); };

  function clickSquare(row: number, col: number) {
    if (!canArrange || exchange || game.board[row][col]) return;
    if (selected !== null) { place(selected, row, col); setSelected(null); return; }
    const mine = placedAt(row, col);
    if (mine) { unplace(mine.tileId); return; }
    setCursor(c => c && c.row === row && c.col === col ? { ...c, across: !c.across } : { row, col, across: c?.across ?? true });
  }

  function clickRackTile(id: number) {
    if (!isPlayer || over) return;
    if (exchange) { setExchange(exchange.includes(id) ? exchange.filter(x => x !== id) : [...exchange, id]); return; }
    setSelected(selected === id ? null : id);
  }

  function submit() {
    if (!myTurn || !placed.length) return;
    socket.emit('scrabble:play', { placements: placed });
    setCursor(null); setSelected(null);
  }

  function onBoardKey(e: KeyboardEvent<HTMLDivElement>) {
    if (!canArrange || exchange || blankFor || e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key;
    if (key === 'Enter') { e.preventDefault(); submit(); return; }
    if (key === 'Escape') { e.preventDefault(); recall(); return; }
    if (key === 'Backspace') {
      e.preventDefault();
      const last = placed[placed.length - 1];
      if (last) { unplace(last.tileId); setCursor({ row: last.row, col: last.col, across: cursor?.across ?? true }); }
      return;
    }
    if (key === ' ' && cursor) { e.preventDefault(); setCursor({ ...cursor, across: !cursor.across }); return; }
    const arrows: Record<string, [number, number]> = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
    if (arrows[key]) {
      e.preventDefault();
      const [dr, dc] = arrows[key];
      const from = cursor ?? { row: 7, col: 7, across: true };
      setCursor({ row: Math.min(SIZE - 1, Math.max(0, from.row + dr)), col: Math.min(SIZE - 1, Math.max(0, from.col + dc)), across: dc !== 0 });
      return;
    }
    if (!/^[a-zA-Z]$/.test(key)) return;
    e.preventDefault();
    const at = cursor && nextEmpty(cursor.row, cursor.col, cursor.across);
    if (!at) { setHint('Click an empty square to start typing there.'); return; }
    const letter = key.toUpperCase();
    // Shift+letter forces a blank; otherwise a blank is used only when the letter isn't on the rack.
    const tile = e.shiftKey ? available.find(t => t.letter === '?')
      : available.find(t => t.letter === letter) ?? available.find(t => t.letter === '?');
    if (!tile) { setHint(`No ${letter} or blank left on your rack.`); return; }
    setPlaced(previous => [...previous, { tileId: tile.id, row: at.row, col: at.col, ...(tile.letter === '?' ? { letter } : {}) }]);
    setCursor(nextEmpty(at.row + (at.across ? 0 : 1), at.col + (at.across ? 1 : 0), at.across, [at.row, at.col]));
  }

  const dragStart = (e: DragEvent, tileId: number) => {
    if (!canArrange || exchange) { e.preventDefault(); return; }
    e.dataTransfer.setData('text/plain', String(tileId));
    e.dataTransfer.effectAllowed = 'move';
  };
  const dragged = (e: DragEvent) => { const id = Number(e.dataTransfer.getData('text/plain')); return Number.isInteger(id) && rackById.has(id) ? id : null; };
  const dropOnRack = (e: DragEvent, before?: number) => {
    e.preventDefault(); e.stopPropagation();
    const id = dragged(e);
    if (id === null) return;
    unplace(id);
    if (before !== undefined && before !== id) setOrder(o => { const rest = o.filter(x => x !== id); rest.splice(rest.indexOf(before), 0, id); return rest; });
  };

  function shuffle() {
    setOrder(o => {
      const next = [...o];
      for (let i = next.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [next[i], next[j]] = [next[j], next[i]]; }
      return next;
    });
  }

  const current = game.players[game.turn];
  const last = game.lastPlay;
  const lastName = last ? game.players[last.player]?.name : '';
  const status = over ? 'Game over'
    : myTurn ? 'Your turn'
    : `${current?.name ?? 'Player'}'s turn${current && !current.connected ? ' (offline)' : ''}`;

  return <div className="sc-game">
    <section className="sc-scores" aria-label="Scores">
      <div className="sc-scores-head">
        <h3>Scores</h3>
        <span className="sc-bag" title="Tiles left in the bag">{plural(game.bagCount, 'tile')} in bag</span>
      </div>
      <ol className="sc-players">
        {game.players.map((p, i) => <li key={p.id} className={`sc-player${i === game.turn && !over ? ' turn' : ''}${game.result?.winners.includes(i) ? ' winner' : ''}`}>
          <span className="sc-player-name">{p.name}{i === me ? ' (you)' : ''}{!p.connected && <span className="sc-tag">offline</span>}</span>
          <span className="sc-player-tiles">{plural(p.tiles, 'tile')}</span>
          <strong className="sc-player-score">{p.score}</strong>
        </li>)}
      </ol>
      <p className="sc-meta">
        Challenges: <b>{game.challengeMode === 'casual' ? 'Casual — redo the turn' : 'Hard — lose the turn'}</b>
        {game.scorelessTurns > 0 && !over && <> · Scoreless turns: <b>{game.scorelessTurns}/6</b></>}
      </p>
    </section>

    <section className="sc-main" aria-label="Board">
      {game.result && <Result game={game} canHost={room.canHost} onLobby={() => socket.emit('returnToLobby')} />}
      {!over && <div className={`sc-status${myTurn ? ' mine' : ''}`} role="status">
        <strong>{status}</strong>
        <span>{!isPlayer ? 'You are watching this game.' : myTurn ? (game.firstMove ? 'Cover the centre star with two or more tiles.' : 'Place tiles, then Play.') : 'You can arrange tiles while you wait.'}</span>
      </div>}

      {last && <div className="sc-lastplay">
        <div>
          <strong>{lastName}</strong> played {last.words.map(w => w.word).join(', ')} for <strong>{last.score}</strong>{last.bingo ? ' (bingo!)' : ''}.
          {last.player === me && <span className="sc-muted"> Others can challenge until the next turn is played.</span>}
        </div>
        {game.canChallenge && (confirmChallenge ? <div className="sc-challenge-confirm">
          <span>{lastName} {game.challengeMode === 'casual' ? 'will take the tiles back and redo the turn.' : 'will take the tiles back and lose the turn.'}</span>
          <button className="btn btn-bad" onClick={() => { socket.emit('scrabble:challenge'); setConfirmChallenge(false); }}>Confirm challenge</button>
          <button className="btn" onClick={() => setConfirmChallenge(false)}>Cancel</button>
        </div> : <button className="btn btn-warn" onClick={() => setConfirmChallenge(true)}>Challenge</button>)}
      </div>}

      <div className="sc-board-wrap">
        <div className={`sc-board${canArrange ? ' interactive' : ''}`} tabIndex={canArrange ? 0 : -1} onKeyDown={onBoardKey}
          aria-label="Scrabble board. Click a square, then type letters to place tiles. Space or clicking the square again changes direction. Enter plays, Backspace takes back, Escape recalls all.">
          {game.board.map((cells, row) => cells.map((cell, col) => {
            const mine = placedAt(row, col);
            const premium = PREMIUM[game.layout[row][col]];
            const isCursor = !!cursor && cursor.row === row && cursor.col === col && !cell && !mine;
            const classes = ['sc-cell', premium && `sc-${premium.className}`, recent.has(row * SIZE + col) && 'recent', isCursor && 'cursor', mine && 'mine'].filter(Boolean).join(' ');
            const tile = mine ? rackById.get(mine.tileId) : undefined;
            return <div key={`${row}-${col}`} className={classes} title={`${squareName(row, col)}${premium ? ` · ${premium.title}` : ''}`}
              onClick={() => clickSquare(row, col)}
              onDragOver={e => { if (!cell && canArrange) e.preventDefault(); }}
              onDrop={e => { e.preventDefault(); const id = dragged(e); if (id !== null) place(id, row, col); }}>
              {cell ? <Tile letter={cell.letter} value={cell.value} blank={cell.blank} />
                : mine && tile ? <span draggable onDragStart={e => dragStart(e, tile.id)} className="sc-drag"><Tile letter={tile.letter === '?' ? mine.letter ?? '' : tile.letter} value={tile.value} blank={tile.letter === '?'} tentative /></span>
                : premium ? <span className="sc-premium" aria-hidden="true">{premium.label}</span> : null}
              {isCursor && <span className="sc-cursor" aria-hidden="true">{cursor!.across ? '▶' : '▼'}</span>}
            </div>;
          }))}
        </div>
      </div>

      {isPlayer && !over && <div className="sc-controls">
        <div className="sc-rack" onDragOver={e => e.preventDefault()} onDrop={e => dropOnRack(e)} aria-label="Your rack">
          {rackTiles.map(t => {
            const onBoard = placed.some(p => p.tileId === t.id);
            const picked = exchange ? exchange.includes(t.id) : selected === t.id;
            return <button key={t.id} type="button" className={`sc-rack-slot${onBoard ? ' used' : ''}${picked ? (exchange ? ' exchange' : ' selected') : ''}`}
              disabled={onBoard && !exchange} draggable={!onBoard && !exchange}
              aria-pressed={picked} aria-label={`${t.letter === '?' ? 'Blank' : t.letter}, ${t.value} points${onBoard ? ', on the board' : ''}`}
              onClick={() => clickRackTile(t.id)} onDragStart={e => dragStart(e, t.id)} onDragOver={e => e.preventDefault()} onDrop={e => dropOnRack(e, t.id)}>
              {!onBoard && <Tile letter={t.letter} value={t.value} size="rack" />}
            </button>;
          })}
        </div>
        <p className="sc-preview" aria-live="polite">
          {hint ?? (exchange ? (game.bagCount < 7 ? 'Exchanges need at least 7 tiles in the bag.' : `Choose tiles to swap (${exchange.length} selected).`)
            : selected !== null ? 'Now click an empty square.'
            : !placed.length ? (myTurn ? 'Tap a tile then a square, drag tiles, or click a square and type.' : '')
            : !preview ? 'Checking…'
            : preview.ok ? `${preview.words.map(w => `${w.word} ${w.score}`).join(' · ')}${preview.bingo ? ' · bingo +50' : ''} = ${preview.score} points`
            : preview.error)}
        </p>
        {exchange ? <div className="sc-buttons">
          <button className="btn btn-warn" disabled={!exchange.length || game.bagCount < 7} onClick={() => socket.emit('scrabble:exchange', { tileIds: exchange })}>Exchange {exchange.length || ''}</button>
          <button className="btn" onClick={() => setExchange(null)}>Cancel</button>
        </div> : <div className="sc-buttons">
          <button className="btn btn-good sc-play" disabled={!myTurn || !placed.length || preview?.ok === false} onClick={submit}>
            Play{preview?.ok ? ` · ${preview.score}` : ''}
          </button>
          <button className="btn" disabled={!placed.length} onClick={recall}>Recall</button>
          <button className="btn" onClick={shuffle}>Shuffle</button>
          <button className="btn btn-info" disabled={!myTurn || game.bagCount < 7} title={game.bagCount < 7 ? 'Needs at least 7 tiles in the bag' : undefined} onClick={() => { recall(); setExchange([]); }}>Exchange</button>
          <button className="btn" disabled={!myTurn} onClick={() => { if (window.confirm('Pass your turn without scoring?')) socket.emit('scrabble:pass'); }}>Pass</button>
        </div>}
      </div>}
    </section>

    <section className="sc-log" aria-label="Game log">
      <h3>Moves</h3>
      <ol reversed>
        {[...game.history].reverse().map((entry, i) => entry.type === 'play' && entry.withdrawn
          ? <li key={game.history.length - i} className="withdrawn"><s>{describeEntry(entry, game)}</s> <span>Withdrawn after a challenge.</span></li>
          : <li key={game.history.length - i} className={entry.type}>{describeEntry(entry, game)}</li>)}
      </ol>
      {room.canHost && !over && <button className="btn btn-bad sc-end" onClick={() => { if (window.confirm('End this game for everyone and return to the room lobby? Scores will not be kept.')) socket.emit('returnToLobby'); }}>End game</button>}
    </section>

    {blankFor && <BlankPicker onPick={letter => { place(blankFor.tileId, blankFor.row, blankFor.col, letter); setBlankFor(null); }} onCancel={() => setBlankFor(null)} />}
  </div>;
}

function Result({ game, canHost, onLobby }: { game: ScrabbleView; canHost: boolean; onLobby: () => void }) {
  const r = game.result!;
  const names = r.winners.map(i => game.players[i].name);
  return <div className="sc-result" role="status">
    <h2>{names.length > 1 ? `Tie: ${names.join(' & ')}` : `${names[0]} wins!`}</h2>
    <p>{r.reason === 'out' ? `${game.players[r.outPlayer!].name} used their last tile and adds everyone's unplayed tiles.` : 'Six scoreless turns in a row. Everyone subtracts their unplayed tiles.'}</p>
    <div className="sc-result-table"><table>
      <thead><tr><th>Player</th><th>Score</th><th>Unplayed tiles</th><th>Adjustment</th><th>Final</th></tr></thead>
      <tbody>{game.players.map((p, i) => <tr key={p.id} className={r.winners.includes(i) ? 'winner' : ''}>
        <td>{p.name}</td><td>{r.scoresBeforeAdjustment[i]}</td>
        <td>{r.tilesLeft[i].map(l => l === '?' ? '□' : l).join(' ') || '—'}</td>
        <td>{r.adjustments[i] > 0 ? `+${r.adjustments[i]}` : r.adjustments[i]}</td><td><strong>{r.finalScores[i]}</strong></td>
      </tr>)}</tbody>
    </table></div>
    {r.finalScores.filter(s => s === Math.max(...r.finalScores)).length > r.winners.length && <p className="sc-muted">Tied on final score, so the higher score before adjustments wins.</p>}
    {canHost ? <button className="btn btn-good" onClick={onLobby}>Back to room lobby</button> : <p className="sc-muted">The host can return everyone to the lobby for another game.</p>}
  </div>;
}

function BlankPicker({ onPick, onCancel }: { onPick: (letter: string) => void; onCancel: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  return <div className="sc-modal" role="dialog" aria-modal="true" aria-labelledby="sc-blank-title"
    onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
      else if (/^[a-zA-Z]$/.test(e.key)) { e.preventDefault(); onPick(e.key.toUpperCase()); }
    }}>
    <div className="sc-modal-card">
      <h3 id="sc-blank-title">Choose a letter for the blank</h3>
      <p>It keeps this letter for the rest of the game and scores 0 points.</p>
      <div className="sc-letter-grid">
        {LETTERS.map((l, i) => <button key={l} ref={i === 0 ? first : undefined} className="sc-letter" onClick={() => onPick(l)}>{l}</button>)}
      </div>
      <button className="btn" onClick={onCancel}>Cancel</button>
    </div>
  </div>;
}
