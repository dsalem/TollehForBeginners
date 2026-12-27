# Tolleh — Backgammon for Beginners

Play against the computer, share a board locally, or create an online lobby and give a friend the six-character code. Choose **How to play** for the rules. Tap a highlighted checker to use the active die, drag it to a highlighted destination, or choose a move from the list. Tap the dice to swap their order before moving. **Undo** changes your draft. **Finish turn** commits it.

In computer games, **Get hint** suggests a continuation from your current draft. **Try** adds one checker move for you to review. Forced moves and passes play automatically. Open **Match review** to revisit mistakes and replay alternatives.

Tap your next legal move while a checker is moving to speed up the rest of the sequence. During review, blue dots show where your checkers started and landed. Yellow dots and numbered arrows show the recommended play. In full screen or on a phone in landscape, choose **Details** to see the analysis or **Skip review** to keep playing.

In a one-point match, hints and reviews use your chance of winning. A gammon or backgammon has no extra value. The same applies in longer matches when an ordinary win at the current cube value would finish the match for either player.

After the match, choose **Review mistakes** to see the board and dice just before each mistake. Use the arrows to step between mistakes, or pick a move under **All turns**. Replay the move and compare it with the recommended play. **Results** returns to the final score. If you made no mistakes, choose **Review game** to browse all turns.

Computer and online opponent turns play one move at a time. Use **Skip animation** to jump ahead or **Replay last turn** before rolling to see it again. Press Space to roll when the board is ready and no control has keyboard focus. Turn off **Pause to review mistakes** in a computer match for uninterrupted play. Feedback remains in **Match review**.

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
- Attach a persistent volume at `/data` and set `TOLLEH_STATS_DB=/data/stats.db`. Match storage uses Railway’s volume mount path automatically. Use `TOLLEH_DATA_DIR` to select a different match storage directory or test persistence locally.
- Set Vercel’s production `NEXT_PUBLIC_API_BASE_URL` to the service’s public HTTPS origin and rebuild when it changes. The browser derives the secure WebSocket address from the same origin.
- After closing a tab, open the same site in the same browser and choose **Resume match**. This restores the latest saved match, including a committed roll. Unsubmitted checker moves and waiting room invitations are not restored on the phone. Choosing **New game** and confirming that you want to leave removes the resume option. Disk snapshots expire seven days after the last saved action.

If a Railway trial ends and the service stops, select **Free** on [Railway’s Plans page](https://railway.com/workspace/plans), then redeploy the latest successful deployment of the existing service. Keep the volume and domain attached. Verify `/health`, start a game, finish a turn, and reload to test **Resume match**.

## Runtime notes

- Set `NEXT_PUBLIC_API_BASE_URL` before starting or building the frontend to use a different API. For a phone or second computer, use a server address reachable from that device.
- Without a configured match storage directory or Railway volume, games and lobbies live only in the API process and are lost on restart.
- The default Python dependencies include the built-in heuristic evaluator. When `gnubg_nn` is installed in the backend environment, ranking uses GNU Backgammon in an isolated process. A failed search falls back to the heuristic. `TOLLEH_ANALYSIS_PLIES` defaults to 2 for the native shortlist. Pruned moves use static scores. The computer uses a separate 1-ply search for ranked play.
- The client requests `GET /games/{id}/legal-moves?compact=true` for source/destination pairs. A null source means the bar and a null destination means bearing off. Omitting the parameter preserves the full response format. Online cube offers and replies require the participant's `player_id`, like rolls and moves.
