# Tolleh — Backgammon for Beginners

Play against the computer, share a board locally, or create an online lobby and give a friend the six-character code. Choose **How to play** for the rules. Tap a highlighted checker to use the active die, drag it to a highlighted destination, or choose a move from the list. Tap the dice to swap their order before moving. **Undo** takes back one checker move at a time. After your last move, **Done** appears to the left of **Undo**. Choose **Done** on the board or **Finish turn** in the panel to commit your turn.

The pip counters by the trays show each side’s remaining distance, including 25 pips per checker on the bar. They follow the position as you move, undo or review a turn, including in full screen.

In computer games, **Get hint** suggests a continuation from your current draft. **Try** adds one checker move for you to review. Forced moves and passes play automatically. Open **Match review** to revisit mistakes and replay alternatives.

Tap your next legal move while a checker is moving to speed up the rest of the sequence. During review, blue dots show where your checkers started and landed. Yellow dots and numbered arrows show the recommended play. In full screen or on a phone in landscape, choose **Details** to see the analysis or **Skip review** to keep playing.

In a one-point match, hints and reviews use your chance of winning. A gammon or backgammon has no extra value. The same applies in longer matches when an ordinary win at the current cube value would finish the match for either player.

After the match, choose **Review mistakes** to see the board and dice just before each mistake. Use the arrows to step between mistakes, or pick a move under **All turns**. Replay the move and compare it with the recommended play. **Results** returns to the final score. If you made no mistakes, choose **Review game** to browse all turns.

Computer and online opponent turns play one move at a time. Use **Skip animation** to jump ahead or **Replay last turn** before rolling to see it again. Press Space to roll when the board is ready and no control has keyboard focus. Turn off **Pause to review mistakes** in a computer match for uninterrupted play. Feedback remains in **Match review**.

## Friends and rated matches

1. Open **Friends & ratings** on the new game screen. Choose **Create account** or sign in. You can still play as a guest. Usernames use 3–20 letters (A–Z), digits or underscores and ignore capitalization. Save your password because there is no password reset. Sign-in lasts up to 30 days. Sign out on shared devices.
2. Enter a friend's username and choose **Add friend**. They can accept the request under **Friends & ratings**. Both players then see each other on their friend lists.
3. Choose the match length and **Challenge**. Keep the waiting tab open. Only the invited player can join. The invite appears on their new game screen and in **Friends** for five minutes. They can join directly or decline. You can cancel before they join.
4. After the match, check the change in both ratings. **Friends** shows your wins, losses and cumulative points against each friend, with your points first. Open **All opponents** to see everyone you've played in a rated match. You can add an opponent there even if you originally played by code.

Every account starts at 1,200 Elo. A completed online match between two signed-in players counts once, including matches started with a code. The server uses Elo with K = 32. At equal ratings, the winner gains 16 and the loser loses 16. An upset is worth more. A gammon affects match points, while the final match winner determines Elo. Individual games within a match, unfinished matches, guest games, computer games and local games do not change Elo.

The **Device record** still counts matches on this browser. Resetting it leaves account ratings and opponent records intact. The separate performance rating (PR) in match review measures checker play.

## Resigning a game

On your turn, choose **Menu → Resign game** or use **Resign game** in the turn panel. A single gives your opponent the current cube value. A double (gammon) gives twice that value. Only a single is offered once you’ve borne off a checker or a single would decide the match.

Check the points before confirming. Your opponent can accept or decline. The computer accepts a match win and can decline if playing on looks worth more. A decline preserves the turn and dice. Acceptance discards uncommitted moves and starts the next game unless the match is over.

At any difficulty, the computer can offer to resign before rolling. It waits for a certain loss or a GNU Backgammon estimate of at most 0.5% chance to win. If hits are still possible, it waits until you’ve started bearing off and checks whether a hit could turn the game around. It offers a single when that wins you the match or the gammon is already saved or very unlikely. It offers a double when a gammon is at least 99.5% certain and a backgammon cannot add points. Otherwise it plays on.

Choose **View board** to inspect the position, **Accept** to take the points, or **Decline** to play on. The computer won’t repeat a declined offer in that game. It may still offer a gammon after a declined single.

If you resign after rolling, the exposed roll stays in the dice report and advances the verification index. It has no checker turn, performance rating or luck score.

## Doubling cube

In a match to 3, 5, 7 or 9 points, the board rail shows the current stake and who owns the cube. Before rolling, choose **Double** or **Redouble** to preview the new stake. Confirm the offer or cancel it. The opening roll has already been made, so the first chance to double comes on the next turn.

- **Take** doubles the stake and gives the receiver control of the next redouble. The player who offered still rolls next.
- **Pass** concedes the game at the old stake. No extra roll is drawn. Choose **View board** to see the position before deciding, then reopen the offer.
- The first game after either player reaches one point from victory is the **Crawford game**. The cube is locked for that game. Afterward, doubling is available again to a player who needs more than the current stake to win the match. See the [USBGF ruling guide, sections 4.4.8–4.4.9](https://usbgf.org/wp-content/uploads/2024/06/ruling-guide-2025-01.pdf#page=66).

The computer can double, redouble, take or pass. It evaluates the board, score and current stake before rolling. All levels use the same cube evaluator. If GNU Backgammon is unavailable, the game uses a simpler estimate of the chance of winning the match.

### Reviewing cube decisions

After a match to 3 or more, choose **Review** next to **Cube decisions**. The board shows the original position, score and cube before the roll. The arrows step through offers, takes, passes and missed doubles, starting at the first error. The list also includes routine rolls and the other player's decisions. A pass ends the game without a checker move, so it is listed by game number.

Each percentage is the estimated chance of winning the match for the player deciding. The engine compares rolling with doubling against the opponent's best response, then grades the actual take or pass separately. Near ties count as either choice working. The basic evaluator gives recommendations without percentages. Cube decisions are separate from checker PR and dice luck.

The game records only legal opportunities. Opening rolls, the Crawford game and turns when a player cannot double are skipped. Matches started before cube history was saved may have only a partial review.

## Computer difficulty

The browser remembers your last **Opponent level** selection, even after you reload or sign out. A new browser or one with storage disabled starts at Beginner.

The computer ranks complete legal plays after rolling. Different move orders that leave the same board count as one play. Every level uses the same dice and engine ranking.

| Opponent | How it chooses a play |
| --- | --- |
| Beginner | Equal chances among the five best plays |
| Intermediate | 50% best, 30% second, 20% third |
| Advanced | 80% best, 20% second |
| Expert | Always the highest-ranked play |

With fewer choices, the remaining weights keep their proportions. With two options, for example, the chance of picking the best is 50% for Beginner, 62.5% for Intermediate, 80% for Advanced and 100% for Expert. All levels take a forced play or pass when blocked.

## Checking dice and luck

The results screen compares **Dice luck** and **Lost on moves** for both players. Each number adds up changes in estimated win chance, in percentage points. Suppose you had a 40% chance before rolling, the best play with your roll gave you 55%, and your actual move left you at 50%. The dice helped by 15 points and your choice cost 5. If you have to pass, the roll can hurt but the forced play costs nothing.

For each position the server compares the best achievable win chance on the actual roll with the average best chance across 36 ordered outcomes. Opening rolls include the chance of starting and exclude ties. Both sides use the same static evaluation, including computer turns. The gap between their dice totals shows who was luckier. The gap between their move losses shows who gave up fewer chances. **Key turns and calculation** links to the largest dice swing and each side’s costliest move. Choose **Luck** on that turn to see the three estimates.

GNU Backgammon uses the score and cube from the start of each turn and estimates match chances with the cube held fixed. Earlier saved matches without those values, and installations using the basic evaluator, show game win chances instead. The comparison excludes cube decisions. Totals can exceed 100 and may differ from the deeper move review. They estimate which factor mattered more, without establishing what would have happened with different rolls.

**Level of play** shows your performance rating (PR) next to the computer’s. Both use the same move analysis. Each PR equals 1,000 times the average equity lost per analyzed turn. Lower is better. Advanced requires more than 8 and at most 12. Beginner means more than 25. The computer can earn a different level from the difficulty you selected. **Review mistakes** focuses on your own moves. Use **All turns** to compare the computer’s play with the recommended move.

Choose **Dice report** by the score or **Dice** on the board rail, including in full screen. The report counts each regular roll once, even on forced passes. It shows doubles, the average sum of the two dice and counts of each face. Opening rolls appear in the log separately because each side contributes one die and ties are rerolled. Expect variation in short matches.

During play, select any completed roll in the report to see the odds. When the match ends, open **Dice report**, choose a roll, then choose **Luck** to see what was possible from the original board. Each opportunity counts all legal rolls that allow it, even if several different moves work. A hit on a specific point includes hitting and moving on. There are 36 ordered outcomes, or 30 non-tied outcomes for the player who won an opening roll. One roll can allow several different plays.

### Verifying a match

New games started on the updated site use the same process at every difficulty. Before your device contributes randomness, the server returns a SHA-256 commitment to a fresh 32-byte secret. Your device saves that commitment, contributes 32 random bytes and remembers the first roll it sees for each turn. Online, the guest sees the host contribution and commitment before adding another 32 bytes. The server reveals its secret only after the entire match ends. The browser checks both starting inputs, the recorded rolls, opening winners and turn order. Older matches or a missing starting record show verification as unavailable.

For a separate check, save the starting commitment and device values from the report during play. After the match, use **Download proof** before leaving the results screen. Run the standalone verifier with Python 3.12 or newer, replacing the file name and the last argument with your own values.

```sh
python scripts/verify_dice.py match.json --commitment YOUR_SAVED_COMMITMENT
```

Compare the device values and roll log against your own records. Without a separately saved commitment, the script checks internal consistency only. A successful check shows that the rolls follow the committed inputs. It cannot certify how a device obtained its randomness or rule out a deliberately abandoned match.

The version 1 proof uses the lowercase hex device value, or `host:guest` for online matches. For each zero-based turn index, start attempt at zero. Compute HMAC-SHA256 with the raw server secret as key and UTF-8 `tolleh:v1:{client_seed}:{index}:{attempt}` as the message. Discard bytes 252–255. Map the first two remaining bytes to faces with `1 + byte % 6`. Increment the attempt and repeat only if fewer than two bytes remain or an opening pair ties. On openings, White takes the first die and Black the second. The higher die starts and appears first in the log. Regular rolls retain their original order even if the player swaps the dice on screen. Passes advance the index. A new game in the match starts at the next index.

## Project Structure

```text
.
├─ frontend/      # Next.js (TypeScript) app
├─ backend/       # FastAPI app
└─ shared-docs/   # Shared documentation
```

## Prerequisites

- Node.js 20+
- Python 3.12+
- Docker + Docker Compose (optional, for containerized run)

## Local Development (Without Docker)

### 1) Run backend

```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# macOS/Linux:
# source .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Health check:

```bash
curl http://localhost:8000/health
```

### 2) Run frontend

In a new terminal:

```bash
cd frontend
npm install
npm run dev
```

Open: [http://localhost:3000](http://localhost:3000)

## Run with Docker Compose

From repository root:

```bash
docker compose up --build
```

The `tolleh-data` volume keeps accounts, results and match snapshots when the backend container is replaced.

Services:
- Frontend: [http://localhost:3000](http://localhost:3000)
- Backend: [http://localhost:8000](http://localhost:8000)
- Health: [http://localhost:8000/health](http://localhost:8000/health)

Stop services:

```bash
docker compose down
```

## Checks

From the repository root with the backend environment active, run the API and engine tests, then build the frontend.

```bash
python -m pytest backend/tests -q
cd frontend
npm run build
```

With Node 22.6 or later, run the checker playback and saved match tests from the repository root with `node --experimental-strip-types --test frontend/tests/*.test.mjs`.

## Hosted play

The frontend runs on Vercel. The Python game server runs independently on Railway. Keep a single replica and one Uvicorn worker so online players share the same board and WebSocket connections.

- Deploy `backend/` as the Railway service root using its Dockerfile. The image tests the native GNU Backgammon engine while building. The server listens on `PORT` (default 8000). Set the health check to `/health` and enable sleeping when idle.
- Attach a persistent volume at `/data` and set `TOLLEH_STATS_DB=/data/stats.db`. The API creates tables for accounts, sessions, friends and results in this SQLite file on startup. Keep it on persistent storage and include it in backups. Match snapshots use Railway’s volume mount path automatically. Use `TOLLEH_DATA_DIR` to select a different match storage directory or test persistence locally.
- Set Vercel’s production `NEXT_PUBLIC_API_BASE_URL` to the service’s public HTTPS origin and rebuild when it changes. The browser derives the secure WebSocket address from the same origin.
- After closing a tab, open the same site in the same browser and choose **Resume match**. This restores the latest saved match, including a committed roll. Unsubmitted checker moves and waiting room invitations are not restored on the phone. Choosing **New game** and confirming that you want to leave removes the resume option. Disk snapshots expire seven days after the last saved action.

If a Railway trial ends and the service stops, select **Free** on [Railway’s Plans page](https://railway.com/workspace/plans), then redeploy the latest successful deployment of the existing service. Keep the volume and domain attached. Verify `/health`, start a game, finish a turn, and reload to test **Resume match**.

## Runtime notes

- Set `NEXT_PUBLIC_API_BASE_URL` before starting or building the frontend to use a different API. For a phone or second computer, use a server address reachable from that device.
- Without a configured match storage directory or Railway volume, games and lobbies live only in the API process and are lost on restart. Pending friend challenges always expire on restart. Once joined, these matches use the same snapshots as code matches. A signed-in player needs the original account and saved browser seat to resume.
- The default Python dependencies include the built-in heuristic evaluator. When `gnubg_nn` is installed in the backend environment, ranking uses GNU Backgammon in an isolated process. A failed search falls back to the heuristic. `TOLLEH_ANALYSIS_PLIES` defaults to 2 for the native shortlist. Pruned moves use static scores. The computer uses a separate 1-ply search for ranked play.
- The client requests `GET /games/{id}/legal-moves?compact=true` for source/destination pairs. A null source means the bar and a null destination means bearing off. Omitting the parameter preserves the full response format. Online cube offers and replies require the participant's `player_id`, like rolls and moves.
