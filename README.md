# Poker Tables

React/Vite client and an authoritative Node/Socket.IO poker server. Supports concurrent independent heads-up, multi-handed (9-seat or Unlimited tables), and virtual-card tables, plus an **Other games** tab with Scrabble rooms.

## Run locally

Install dependencies in both `server` and `client` with `npm install`, then run in separate terminals:

```sh
cd server
npm run dev
```

```sh
cd client
npm run dev
```

Open http://localhost:5173. The default **Heads-up** tab automatically joins one shared two-player table as Player 1 or Player 2, with no create/join form. The **Multiplayer** tab contains the table directory, private invites, host controls, seat requests, and ledger. An invite URL opens Multiplayer directly. Switching tabs keeps each connection and seat intact; each has its own saved reconnect credential.

## Default heads-up table

### Amount display

Open **Amount display** above the lobby or table and choose **Chips**, **Big blinds (BB)**, or **Cash (USD)**, then select **Save display**. Cash requires you to enter a positive dollar value for **1 BB**; no cash value is assumed. For example, with a 20-chip big blind and 1 BB worth $2, a 1,000-chip stack displays as 50 BB or $100.00.

The preference is personal, saved in this browser, and shared across the Heads-up and Multiplayer tabs. Stacks, bets, pots, payouts, hand results, action labels, and raise inputs use the selected unit. Raise inputs convert back to whole or half chips and obey the existing betting limits. Changing the table's big blind updates the conversion. Host chip adjustments and blind configuration remain explicitly labeled in chips; ledger downloads and previous-game ledgers retain their original chip amounts.

Run the display conversion tests with `npm test --prefix client`.

- The first two visitors take the available seats before a game starts. Other visitors see recovery controls.
- Enter password `123` to rejoin as Player 1 or Player 2. In secret/avatar mode the buttons use the assigned Gabe/Liana names.
- Reclaiming a seat preserves its chips, cards, betting turn, and avatar. The previous connection becomes a viewer and loses action privileges. A seated player cannot switch to the other seat.
- Either seated player can adjust lobby settings, configure avatars, pause/resume, and advance hands. Disconnects pause the current hand until both players return and someone resumes.
- Password `123` also resets the table, even during a hand: clear the hand and stats, restore starting chips, clear ready flags, and return to the lobby. Settings and avatar assignments remain. Connected players keep their seats; disconnected seats are released. An unseated reset caller takes an available seat if there is one.
- Reset and recovery apply only to this shared table. It is never listed in Multiplayer, and its reset cannot touch multiplayer games.

For Multiplayer, create a game, share its invite link or six-character code, and join from another tab/device.

## Multiplayer table flow

- Create a game in a category; the creator is the host. The category is fixed for that table. Multi-handed and virtual-card games offer 9-seat and Unlimited table sizes. Hosts can also change the size in Host controls; shrinking to 9 requires freeing higher seats and finishing the active hand.
- Unlimited tables grow by adding an empty seat as occupied/requested seats fill. There is no fixed seat or member limit for these tables. One 52-card deck deals at most 23 players per hand under the engine's current no-burn dealing rules; larger groups rotate clockwise with the dealer. Undealt players keep their stack and do not post blinds.
- Hosts can rename anyone, including themselves, viewers, and people awaiting approval, under Host controls → Player names. Names allow 1–30 characters and no control characters. Renames update names on seats, requests, host lists, and ledger labels; player IDs, cards, chips, and reconnect credentials stay the same. Custom names also override avatar labels.
- Heads-up joiners automatically take an available seat before a hand. Multi-handed joiners watch first and request a specific seat.
- The host approves/declines seat requests and sets each approved player's buy-in. On multi-handed tables, the host starts the game once at least two connected, funded players are sitting in.
- The host can add chips, remove chips, or set an exact stack (including zero) for any seated player. During a hand, chip changes and seat approvals queue until the hand finishes. Set stack targets the final balance; Remove subtracts from the final balance. Queued changes can be cancelled. A change that would leave the final stack below zero or above 1,000,000 is cancelled and logged. They never alter active-hand stacks or side-pot accounting.
- The default buy-in setting supplies the approval form's default amount; it does not overwrite approved multi-handed stacks. Use Add chips for existing stacks.
- Only the host can change shared settings, pause/resume, reset to the lobby, remove players, or control virtual-card dealing. Anyone seated can request the next hand once the previous hand ends.
- Leaving or removing a seated player is allowed between hands. The host role passes to another connected member when the host leaves, or to a remaining member if everyone else is offline.
- Use Sit out to hold your seat and chips without being dealt in or posting blinds. During your active hand this queues until the hand ends; you must still finish that hand. Sit back in makes you eligible for the next hand.
- Hosts can explicitly transfer control to any connected member without leaving.
- Cash out & stand up records your remaining stack and frees your seat between hands; you remain a viewer and can request another buy-in. Leaving or host removal also records a cash-out.
- Disconnects preserve seats. If a player still able to act disconnects, the hand pauses until they reconnect and the host resumes. Folded and all-in players disconnecting do not block play. A different player cannot claim the disconnected seat.
- Resets preserve table membership and stacks; they return players to the lobby. Add chips as needed before readying again.
- The table shows the main pot and every numbered side pot, including each amount and eligible-player count. Unmatched wagers are separate. At showdown, each pot shows its winners and payouts, and the breakdown stays visible until the next deal. Folded contributions remain in their correct pot rather than creating extra side pots.
- Private cards stay hidden from other players and spectators, except non-folded hands at showdown.

## Other games

The **Other games** tab hosts rooms for non-poker games. They run on their own Socket.IO namespace (`/games`) and never touch poker tables. Scrabble is the first game.

- Enter your name, choose a game and challenge mode, and select **Create room**. Share the six-character code or use **Copy invite link**; a `?room=CODE` link opens this tab with the code filled in. Rooms with someone online are listed under Open rooms.
- The first four people to join are players; anyone else watches. In the lobby, members can switch between playing and watching while player seats are free. The host picks the challenge mode and starts the game once 2–4 connected players are in.
- Players can't leave mid-game; the host can **End game** to return everyone to the lobby. If the host goes offline, any connected player can use the host controls and becomes host.
- As with poker tables, reconnect credentials live in sessionStorage and rooms live in server memory. A room expires 24 hours after its last update once nobody is online.

### Scrabble rules

Standard English Scrabble: a 15×15 board with the usual premium squares, 100 tiles including 2 blanks, and racks of 7.

- **Turn order:** each player draws a tile and the letter nearest A goes first; a blank beats everything and ties redraw. Play then follows seating order.
- **Placement:** the first word covers the centre star with at least two tiles. Every play is one unbroken line in a single row or column and, after the first, connects to tiles on the board.
- **Scoring:** letter premiums apply before word premiums, and only under newly placed tiles. Every cross word formed also scores. Blanks score 0 and keep their chosen letter. Using all seven tiles adds 50.
- **Exchanges and passes:** exchange 1–7 tiles only while at least 7 remain in the bag. Passing is always allowed.
- **Challenges:** every word is accepted when played. After a play, any other player can press **Challenge** until the next player plays, exchanges or passes. Challenges always succeed: the tiles go back to the player's rack and the tiles they drew go back to the bag. In **Casual** mode the player redoes the turn. In **Hard** mode they lose the turn, which counts as a scoreless turn.
- **End of game:** the game ends when a player uses their last tile with the bag empty, or after six scoreless turns in a row. Each player subtracts their unplayed tile values; a player who went out adds everyone else's. A game-ending play can still be challenged. A tie goes to the higher score before these adjustments.

To place tiles, tap a rack tile and then a square, drag tiles, or click a square and type. Click the square again or press Space to switch between across and down. Shift+letter uses a blank, Backspace takes back the last tile, Enter plays and Escape recalls everything. A live preview shows the words and score before you play, and you can arrange tiles while waiting for your turn.

## Validation

```sh
npm run build --prefix server
npm run build --prefix client
npm test --prefix server
```

Tests require both packages' dependencies installed. Socket tests open a local loopback listener. Coverage includes table isolation, host permissions, seat approvals, deferred top-ups, reconnect credentials, malformed requests, card privacy, two-player blind order in multi-handed games, and chip conservation with unequal multiway all-ins.

The Scrabble suite checks the tile set and board layout, turn-order draws, placement rules, premium and cross-word scoring, blanks, bingos, exchanges, casual and hard challenges, end-of-game adjustments and tie-breaks, tile conservation across seeded games, and room flows over sockets (private racks, spectators, reconnects, host takeover).

The nine-handed suite checks every dealer position and street, the big blind's option, short blinds, individual and cumulative short all-ins, reopening thresholds, uncalled refunds, automatic all-in runouts, exact main/side-pot payouts, odd-chip splits clockwise from the dealer, fractional wagers, bust-out blind progression, and hand-ranking tie breakers. It also runs 3,000 seeded nine-player games against a separate payout calculation and exercises a full nine-client game through reconnects, a mid-hand kick, deferred chip changes, and the next hand.

Gameplay uses the full configured big blind as the preflop bring-in even when a blind is short. Unmatched wagers are returned when the betting closes. A player cannot raise when no other funded live player can call. Short all-ins reopen raising only when that particular player faces a full raise since their last action. Split pots allocate odd chips one at a time clockwise from the dealer, using half-chip units when those are in play. Removing a player cancels unapplied chip changes for that seat.

## Deployment configuration

The client reads `VITE_SERVER_URL` for the backend URL (default `http://localhost:3001`). The server reads `PORT` (default `3001`) and `CLIENT_URL` for the allowed deployed frontend origin. Build/start the server with `npm run build` / `npm start`; build the client with `npm run build` and serve `client/dist`.

Tables and reconnect credentials currently live in memory in one server process. Keep a single backend instance with this implementation. Server restarts/redeploys clear tables; shared durable storage and coordination are required before supporting multiple backend instances. Disconnected/abandoned tables expire after 24 hours without a state update; tables with connected members are retained.

Public games appear in the table directory. Private games are hidden and require a random 128-bit access key as well as the game code. Copy invite link includes the key in the URL fragment; you can also enter the key manually. Anyone with the private invite can join/watch and share it onward. Reconnect credentials are stored in sessionStorage and never included in the directory or invite URLs. The legacy shared admin-password reset is removed.

## Session ledger

The ledger records each seat buy-in, applied host top-up, host stack adjustments, cash-out on standing/leaving/removal, and heads-up starting-stack adjustments. Queued chip changes are recorded only when applied. Host reductions appear as cash-outs; increases appear as buy-ins, with the adjustment reason preserved. It uses a separate player ID, so repeated buy-ins by a member aggregate while two players with the same name remain distinct. Entries survive hands, reconnects and lobby resets. Virtual-card tables do not maintain chip ledgers.

All table members can view and download the session ledger as JSON. A final snapshot is saved in the departing player's browser session, including the last cash-out, and appears in the directory as Previous game. These are chip-accounting records, not payment transfers. Server ledgers are in memory and disappear when the table is deleted or the server restarts; download a copy for longer-term records.

## Next priorities

- Durable table/session storage so games survive backend deploys and restarts.
- Disconnect grace periods, automatic check/fold, and host recovery if someone never returns. Currently an active hand can remain paused indefinitely.
- Seat-request cancellation and private invite-key rotation.
- Durable ledger storage across server restarts and completed-session results.
- Broader poker-rules regression coverage (short all-in raises, split/odd-chip pots, and disconnections at every betting phase).
