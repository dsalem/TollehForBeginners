"use client";
import "./extras.css";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";

const BackgammonPixiBoard = dynamic(() => import("./components/BackgammonPixiBoard"), {
  ssr: false,
  loading: () => <div className="loading-board">Setting up the board…</div>,
});
import StartGameOverlay from "./components/StartGameOverlay";
import { GameHistory, useFinishedReview } from "./components/GameHistory";
import type { HistoryRecord } from "./lib/gameHistory";
import { RolloutButton, RolloutSummary } from "./components/Rollouts";
import Rematch, { type ReadyRematch } from "./components/Rematch";
import TableSettings from "./components/TableSettings";
import { useRiskPreview, GameBreak, GameRecap } from "./components/Coach";
import { atGameBreak, canBlockOpponent, goodPlay } from "./lib/coaching";
import { defaults, enableSounds, loadPreferences, pieces, savePreferences, tableSound } from "./lib/tableSettings";
import { recordLearningMatch, recordCubeReview, type LearningStart } from "./lib/learning";
const LearningCenter = dynamic(() => import("./components/LearningCenter"), { ssr: false });
import MistakeCard from "./components/MistakeCard";
import GameOverBanner from "./components/GameOverBanner";
import GameMenu from "./components/GameMenu";
import { FinishTurnButton, UndoButton } from "./components/TurnActionButton";
import DoublingCube, { CubeRail } from "./components/DoublingCube";
import { CubeReviewButton, CubeReviewPanel, useCubeReview } from "./components/CubeReview";
import { cubeLabel } from "./lib/cubeReview";
import DiceReport from "./components/DiceReport";
import LuckAnalysis from "./components/LuckAnalysis";
import MatchLuck from "./components/MatchLuck";
import type { MatchLuck as LuckSummary } from "./lib/matchLuck";
import { deviceSeed, diceRecord, type DiceStart } from "./lib/diceRecord";
import { useDiceReport } from "./lib/useDiceReport";
import { perfFromMoveHistory } from "./lib/perfRating";
import MistakeHistory, { type MistakeHistoryEntry } from "./components/MistakeHistory";
import ReviewTurnPicker, { type ReviewScope } from "./components/ReviewTurnPicker";
import {
  adaptBoardForRenderer,
  computePipCount,
  type BoardState,
  type DiceRoll,
  type PlayerColor,
  type SingleCheckerMovePayload,
  type TurnMoveResponse,
} from "./lib/boardAdapter";
import {
  type Flight,
  applyMoveToBoard,
  canStepComputer,
  cloneBoard,
  isOpponentTurn,
  opponent,
  planTurn,
} from "./lib/turnPlayback";
import RollButton from "./components/RollButton";
import { matchStorage, type SavedMatch } from "./lib/savedMatch";
import { useSocial, type User } from "./lib/useSocial";
import { loadDifficulty, saveDifficulty, type ComputerDifficulty } from "./lib/difficulty";
import {
  defaultStats,
  loadStats,
  recordOutcome,
  resetStats,
  saveStats,
  type GameStats,
} from "./lib/stats";

import type {
  GameStateResponse, LegalMovesResponse, MoveAnalysisResponse, PostMoveAnalysisResponse,
} from "./lib/gameTypes";
import { boardHash, legalTurns as generateTurns } from "./lib/offlineRules";
import { advanceOffline, startOffline, analyzeOffline, type OfflineMode, type OfflineGame } from "./lib/offlineMatch";
import { offlineSave } from "./lib/offlineSave";
import { useOfflineReady } from "./lib/useOfflineReady";

type CreateLobbyResponse = {
  lobby_code: string;
  player_id: string;
  player_color: PlayerColor;
  game_id: string | null;
  status: string;
};

type LobbyStatusResponse = {
  lobby_code: string;
  dice?: DiceStart | null;
  game_id: string | null;
  host_joined: boolean;
  guest_joined: boolean;
  status: string;
};

type JoinLobbyResponse = {
  account_bound?: boolean;
  lobby_code: string;
  game_id: string;
  player_id: string;
  player_color: PlayerColor;
  status: string;
};

type SourceSelection = { kind: "point"; point: number } | { kind: "bar" };

const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_BASE_URL?.trim() || "http://localhost:8000"
).replace(/\/+$/, "");
const WS_BASE_URL = API_BASE_URL.replace(/^http/i, "ws");
const API_HOST = new URL(API_BASE_URL).hostname;
const savedMatch = matchStorage(API_BASE_URL);
const MATCH_UNAVAILABLE = "This match is no longer available. Please start a new game.";

function onlineMatch(joined: JoinLobbyResponse): SavedMatch {
  return {
    gameId: joined.game_id,
    online: {
      playerId: joined.player_id,
      color: joined.player_color,
      lobbyCode: joined.lobby_code,
    },
  };
}

function moveToLabel(move: SingleCheckerMovePayload): string {
  const source = move.from_bar ? "BAR" : `P${move.from_point ?? "?"}`;
  const destination = move.to_borne_off ? "OFF" : `P${move.to_point ?? "?"}`;
  return `${source} → ${destination}`;
}

function turnMoveToLabel(turnMove: TurnMoveResponse): string {
  if (turnMove.moves.length === 0) {
    return "No legal moves (pass)";
  }

  return turnMove.moves.map((move) => moveToLabel(move)).join(", ");
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function formatHistoryTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString();
}

function moveKey(move: SingleCheckerMovePayload): string {
  const source = move.from_bar ? "BAR" : `P${move.from_point ?? "?"}`;
  const destination = move.to_borne_off ? "OFF" : `P${move.to_point ?? "?"}`;
  return `${source}->${destination}`;
}

function sameMove(left: SingleCheckerMovePayload, right: SingleCheckerMovePayload): boolean {
  return (
    left.from_point === right.from_point &&
    left.to_point === right.to_point &&
    left.from_bar === right.from_bar &&
    left.to_borne_off === right.to_borne_off
  );
}

function isPrefix(
  candidate: SingleCheckerMovePayload[],
  prefix: SingleCheckerMovePayload[],
): boolean {
  if (prefix.length > candidate.length) {
    return false;
  }

  for (let i = 0; i < prefix.length; i += 1) {
    if (!sameMove(candidate[i], prefix[i])) {
      return false;
    }
  }
  return true;
}

function sameTurnMoveIgnoringOrder(
  left: TurnMoveResponse | null,
  right: TurnMoveResponse | null,
): boolean {
  if (!left || !right) {
    return false;
  }
  if (left.moves.length !== right.moves.length) {
    return false;
  }

  const leftKeys = left.moves.map((move) => moveKey(move)).sort();
  const rightKeys = right.moves.map((move) => moveKey(move)).sort();
  return leftKeys.every((key, index) => key === rightKeys[index]);
}

function pipIndexesForDie(value: number): number[] {
  switch (value) {
    case 1:
      return [5];
    case 2:
      return [1, 9];
    case 3:
      return [1, 5, 9];
    case 4:
      return [1, 3, 7, 9];
    case 5:
      return [1, 3, 5, 7, 9];
    case 6:
      return [1, 3, 4, 6, 7, 9];
    default:
      return [];
  }
}

function renderDie(value: number, keyPrefix: string) {
  const activePips = new Set(pipIndexesForDie(value));
  return (
    <div className="die" aria-label={`die-${value}`}>
      {Array.from({ length: 9 }, (_, i) => i + 1).map((cell) => (
        <span
          key={`${keyPrefix}-${cell}`}
          className={`pip ${activePips.has(cell) ? "pip-on" : "pip-off"}`}
        />
      ))}
    </div>
  );
}

function computeAutoMoveFromSource(
  player: PlayerColor,
  source: SourceSelection,
  dieValue: number,
): SingleCheckerMovePayload {
  if (source.kind === "bar") {
    return {
      from_point: null,
      to_point: player === "WHITE" ? 25 - dieValue : dieValue,
      from_bar: true,
      to_borne_off: false,
    };
  }

  const destination = player === "WHITE" ? source.point - dieValue : source.point + dieValue;
  if (destination >= 1 && destination <= 24) {
    return {
      from_point: source.point,
      to_point: destination,
      from_bar: false,
      to_borne_off: false,
    };
  }

  return {
    from_point: source.point,
    to_point: null,
    from_bar: false,
    to_borne_off: true,
  };
}

function extractErrorMessage(detail: unknown): string {
  if (typeof detail === "string") {
    return detail;
  }

  if (detail && typeof detail === "object") {
    const maybeMessage = (detail as { message?: unknown }).message;
    if (typeof maybeMessage === "string") {
      return maybeMessage;
    }
  }

  return "Request failed. Please try again.";
}

function extractLegalMoveHints(detail: unknown): string[] {
  if (!detail || typeof detail !== "object") {
    return [];
  }

  const legalMoves = (detail as { legal_moves?: unknown }).legal_moves;
  if (!Array.isArray(legalMoves)) {
    return [];
  }

  return legalMoves
    .map((turnMove) => {
      const moves = (turnMove as { moves?: unknown }).moves;
      if (!Array.isArray(moves)) {
        return null;
      }

      const labels = moves
        .map((move) => {
          if (!move || typeof move !== "object") {
            return null;
          }
          return moveToLabel(move as SingleCheckerMovePayload);
        })
        .filter((label): label is string => Boolean(label));

      if (labels.length === 0) {
        return null;
      }

      return labels.join(", ");
    })
    .filter((hint): hint is string => Boolean(hint));
}

// Give native move ranking a generous ceiling. Post-match rollouts run
// separately. An idle Railway Free service can also need time to
// wake up on any request, including one made after a break mid-game.
const ANALYSIS_BLOCKING_PATTERNS: RegExp[] = [
  /\/games\/[^/]+\/computer-review$/,
  /\/games\/[^/]+\/cube-review$/,
  /\/games\/[^/]+\/match-luck$/,
  /\/games\/[^/]+\/move$/,
  /\/games\/[^/]+\/computer\/step$/,
  /\/games\/[^/]+\/analysis$/,
];

function timeoutForPath(path: string): number {
  if (API_HOST.endsWith(".railway.app")) return 60000;
  return ANALYSIS_BLOCKING_PATTERNS.some((re) => re.test(path.split("?")[0])) ? 60000 : 12000;
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutForPath(path));
  let response: Response;
  try {
    const headers = new Headers(init?.headers);
    if (init?.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    if (/\.ngrok(?:-free)?\.(?:dev|app|io)$/.test(API_HOST)) {
      headers.set("ngrok-skip-browser-warning", "true");
    }
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
      headers,
    });
  } catch (caught) {
    if (caught instanceof DOMException && caught.name === "AbortError") {
      const seconds = Math.round(timeoutForPath(path) / 1000);
      throw new Error(
        `Request timed out after ${seconds}s. The server may be slow or unreachable — retrying may help.`,
      );
    }
    if (caught instanceof TypeError)
      throw new Error("Can’t reach the game server. Check your connection and try again.");
    throw caught;
  } finally {
    window.clearTimeout(timeout);
  }

  const hasJson = response.headers.get("content-type")?.includes("application/json");
  const body = hasJson ? await response.json() : null;

  if (!response.ok) {
    const gameId = /^\/games\/([^/?]+)/.exec(path)?.[1];
    if (
      response.status === 404 &&
      gameId &&
      (path === `/games/${gameId}` || body?.detail === `Game '${gameId}' was not found.`)
    ) {
      savedMatch.forget(gameId);
      throw Object.assign(new Error(MATCH_UNAVAILABLE), { status: 404 });
    }
    const error = new Error(extractErrorMessage(body?.detail ?? body)) as Error & {
      detail?: unknown;
      status: number;
    };
    error.status = response.status;
    error.detail = body?.detail ?? body;
    throw error;
  }

  if (!body) throw new Error("Unexpected server response. Please retry.");
  return body as T;
}

export default function Home() {
  const offlineReady = useOfflineReady();
  const [disconnected, setDisconnected] = useState(false);
  const [offlineResume, setOfflineResume] = useState<OfflineGame | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  useEffect(() => {
    const update = () => setDisconnected(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  function persist(next: OfflineGame) {
    // After a conflict this tab's history has diverged. Only an explicit
    // resume or a fresh match can safely re-enable saving.
    if (!saveFailed || next.offline.revision === 0) setSaveFailed(!offlineSave.commit(next));
    return next;
  }
  const guide = useRef<HTMLDialogElement>(null);
  const [learning, setLearning] = useState<LearningStart | null>(null);
  const [preferences, setPreferences] = useState(defaults);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [praise, setPraise] = useState<string | null>(null);
  const [seenResult, setSeenResult] = useState("");
  useEffect(() => setPreferences(loadPreferences()), []);
  useEffect(() => {
    if (!preferences.sound) return;
    window.addEventListener("pointerdown", enableSounds);
    window.addEventListener("keydown", enableSounds);
    return () => {
      window.removeEventListener("pointerdown", enableSounds);
      window.removeEventListener("keydown", enableSounds);
    };
  }, [preferences.sound]);
  useEffect(() => {
    if (!praise) return;
    const timer = window.setTimeout(() => setPraise(null), 3500);
    return () => window.clearTimeout(timer);
  }, [praise]);
  const [game, setGame] = useState<GameStateResponse | null>(null);
  const [archived, setArchived] = useState<HistoryRecord | null>(null);
  const [openRollout, setOpenRollout] = useState<number | null>(null);
  const openedResult = useRef<string | null>(null);
  const lastResult = game?.game_results?.at(-1);
  const resultKey = game?.game_id + "/" + lastResult?.game_number;
  const gameBreak = game && seenResult !== resultKey && atGameBreak(game, lastResult) ? lastResult : null;
  const ledger = useMemo(() => diceRecord(API_BASE_URL), []);
  const hostStart = useRef<DiceStart | null>(null);
  const dice = useDiceReport(game, ledger);
  const [reportOpen, setReportOpen] = useState(false);
  const [confirmingDouble, setConfirmingDouble] = useState(false);
  const [gameMenu, setGameMenu] = useState<"menu" | "resign" | null>(null);
  const [luck, setLuck] = useState<LuckSummary | "failed" | null>(null);
  const [luckRetry, setLuckRetry] = useState(0);
  const completedId = game?.winner ? game.game_id : null;
  const luckId = !game?.offline && game?.move_history.length ? completedId : null;
  const cubeReview = useCubeReview(game && !game.offline && game.match_length > 1 ? completedId : null, apiRequest);
  useEffect(() => {
    setLuck(null);
    if (!luckId) return;
    let cancelled = false;
    void apiRequest<LuckSummary>(`/games/${luckId}/match-luck`)
      .then((summary) => {
        if (!cancelled) setLuck(summary);
      })
      .catch(() => {
        if (!cancelled) setLuck("failed");
      });
    return () => { cancelled = true; };
  }, [luckId, luckRetry]);
  // New games already carry these grades. Older saves can be missing some
  // or all of them. Recover only the missing turns without blocking results.
  const missingGradesId =
    game?.winner && !game.offline && game.mode === "VS_COMPUTER" &&
    game.move_history.some((turn) => turn.player === "BLACK" && !turn.analysis_result)
      ? game.game_id : null;
  const [gradeStatus, setGradeStatus] = useState<"loading" | "partial" | "failed">("loading");
  const [gradeRetry, setGradeRetry] = useState(0);
  useEffect(() => {
    if (!missingGradesId) return;
    let cancelled = false;
    setGradeStatus("loading");
    void apiRequest<Record<number, PostMoveAnalysisResponse>>(`/games/${missingGradesId}/computer-review`)
      .then((reviews) => {
        if (cancelled) return;
        setGame((current) => current?.game_id === missingGradesId ? {
          ...current,
          move_history: current.move_history.map((turn, index) =>
            turn.player === "BLACK" && !turn.analysis_result && reviews[index]
              ? { ...turn, analysis_result: reviews[index] }
              : turn
          ),
        } : current);
        setGradeStatus("partial");
      })
      .catch(() => {
        if (!cancelled) setGradeStatus("failed");
      });
    return () => { cancelled = true; };
  }, [missingGradesId, gradeRetry]);
  const [selectedSource, setSelectedSource] = useState<SourceSelection | null>(null);
  // Validate rapid taps against the complete draft while drawing the queue
  // one checker at a time. Drags already moved on screen with the pointer.
  const [draftFlights, setDraftFlights] = useState<(Flight & { queuedByTap?: boolean })[]>([]);
  const [pendingMoves, setPendingMoves] = useState<SingleCheckerMovePayload[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [legalMoveHints, setLegalMoveHints] = useState<string[]>([]);
  const [analysis, setAnalysis] = useState<MoveAnalysisResponse | null>(null);
  const [legal, setLegal] = useState<{ key: string; moves: TurnMoveResponse[] } | null>(null);
  const [legalFailed, setLegalFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [postMoveFeedback, setPostMoveFeedback] = useState<PostMoveAnalysisResponse | null>(null);
  const [pauseReview, setPauseReview] = useState(true);
  const [awaitingReviewAck, setAwaitingReviewAck] = useState(false);
  const [mistakeCardDismissed, setMistakeCardDismissed] = useState(false);
  const [arrowsVisible, setArrowsVisible] = useState(true);
  const [answerShown, setAnswerShown] = useState(false);
  const [replay, setReplay] = useState<{
    before: BoardState;
    turn: TurnMoveResponse;
    id: string;
  } | null>(null);
  const replayNumber = useRef(0);
  const [progress, setProgress] = useState({ id: "", index: 0 });
  const [watched, setWatched] = useState("");
  const [rolling, setRolling] = useState(false);
  const rollPending = useRef(false);

  useEffect(() => {
    setMistakeCardDismissed(false);
    setArrowsVisible(true);
    setReplay(null);
  }, [postMoveFeedback]);
  const [computerDifficulty, setComputerDifficulty] = useState<ComputerDifficulty>("BEGINNER");
  useEffect(() => { setComputerDifficulty(loadDifficulty()); }, []);
  const [matchLength, setMatchLength] = useState<1 | 3 | 5 | 7 | 9>(1);
  const [joinCodeInput, setJoinCodeInput] = useState("");
  const [onlineLobbyCode, setOnlineLobbyCode] = useState<string | null>(null);
  const [onlinePlayerId, setOnlinePlayerId] = useState<string | null>(null);
  const [onlinePlayerColor, setOnlinePlayerColor] = useState<PlayerColor | null>(null);
  const [isWaitingForOnlineOpponent, setIsWaitingForOnlineOpponent] = useState(false);
  const [challenged, setChallenged] = useState<User | null>(null);
  const social = useSocial(API_BASE_URL, apiRequest, !disconnected && !game && !isWaitingForOnlineOpponent, ledger);
  const onlineRequest = social.online;
  const [resume, setResume] = useState<SavedMatch | null>(null);
  useEffect(() => {
    if (game) {
      // On short screens the setup button can be a full scroll below the top.
      // Start the match with both rows of checkers and the controls in view.
      window.scrollTo(0, 0);
      setResume(null);
      setOfflineResume(null);
      return;
    }
    const refresh = (event?: StorageEvent) => {
      if (!event?.key || event.key === savedMatch.key) setResume(savedMatch.load());
      if (!event?.key || event.key === offlineSave.key) setOfflineResume(offlineSave.load());
    };
    refresh();
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [game?.game_id]);

  // Local win/loss tracker. Hydrated from localStorage after mount so we
  // don't bleed window-only access into SSR (Next.js would crash on
  // `localStorage` during the initial render otherwise).
  const [gameStats, setGameStats] = useState<GameStats>(defaultStats);
  useEffect(() => {
    setGameStats(loadStats());
  }, []);
  // Record each match exactly once when the backend reports a winner.
  useEffect(() => {
    if (!game?.winner || !game.game_id) return;
    if (!game.offline) savedMatch.forget(game.game_id);
    if (openedResult.current === game.game_id) return;
    setGameStats((prev) => {
      const next = recordOutcome({
        stats: prev,
        gameId: game.game_id,
        mode: game.mode,
        winner: game.winner as "WHITE" | "BLACK",
        localPlayerColor: onlinePlayerColor,
      });
      if (next !== prev) saveStats(next);
      return next;
    });
  }, [game?.game_id, game?.winner, game?.mode, onlinePlayerColor]);
  const handleResetStats = () => {
    if (typeof window !== "undefined" && !window.confirm("Reset the record on this device? Your Elo and opponent records will stay the same.")) {
      return;
    }
    setGameStats(resetStats());
  };
  const [diceOrder, setDiceOrder] = useState<[number, number] | null>(null);
  const [selectedHistoryIndex, setSelectedHistoryIndex] = useState<number | null>(null);
  const [reviewScope, setReviewScope] = useState<ReviewScope | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  // History is shared by computer polling and online broadcasts. Derive
  // playback in the same render as the update, before the final board can
  // flash on screen. A duplicate snapshot must not play a turn twice.
  const entry = game?.move_history.at(-1);
  const turnId =
    game && entry ? `${game.game_id}/${entry.timestamp}/${game.move_history.length}` : "";
  const remote = Boolean(
    game &&
    !archived &&
    entry &&
    turnId !== watched &&
    isOpponentTurn(game.mode, onlinePlayerColor, entry.player) &&
    entry.move_played.moves.length,
  );
  const playbackId = remote ? turnId : replay?.id;
  const playingTurn = remote ? entry?.move_played : replay?.turn;
  const before = remote ? entry?.board_before : replay?.before;
  const flights = useMemo(
    () => (before && playingTurn ? planTurn(before, playingTurn) : []),
    [before, playingTurn],
  );
  const step = playbackId === progress.id ? progress.index : 0;
  const historyFlight = flights[step] ?? null;
  const flight = historyFlight ?? draftFlights[0] ?? null;
  // Speed up the current checker and every tap behind it, including the last
  // one. Forced turns, replays and a fresh tap start at normal speed.
  const fastForward = !historyFlight && draftFlights.some((move) => move.queuedByTap);
  const watching = remote && !!historyFlight;
  const cubeDecision = watching ? null : cubeReview.current;
  // Explicit history browsing and an automatic mistake pause both use the
  // pre-move snapshot. The live draft stays untouched until review closes.
  const reviewIndex = reviewScope ? selectedHistoryIndex
    : awaitingReviewAck && game && !game.winner ? game.move_history.length - 1 : null;
  const reviewedEntry = !watching && reviewIndex !== null ? game?.move_history[reviewIndex] : null;
  const reviewTurnNumber = reviewedEntry && reviewIndex !== null ? reviewIndex + 1 : undefined;
  const blindReview = !!reviewedEntry && awaitingReviewAck && !reviewScope &&
    game?.mode === "VS_COMPUTER" && !answerShown;
  const paused = Boolean(reviewedEntry || gameBreak || learning);
  useEffect(() => {
    if (!reviewedEntry && !cubeDecision) return;
    const shell = document.querySelector(".board-shell");
    if (!shell?.classList.contains("board-shell-fullscreen")) {
      shell?.scrollIntoView({ block: "start" });
    }
  }, [reviewedEntry, cubeDecision]);
  const finishPlayback = () => {
    if (remote) setWatched(turnId);
    setReplay(null);
  };
  const landChecker = () => {
    if (preferences.sound && flight) tableSound(flight.hit && !flight.reverse ? "hit" : "land");
    if (!historyFlight) {
      setDraftFlights((queue) => queue.slice(1));
      return;
    }
    if (playbackId && step + 1 < flights.length) setProgress({ id: playbackId, index: step + 1 });
    else finishPlayback();
  };

  // Keep every intermediate position, including moves made by dragging.
  // Undo can then replay the last leg with the precise original stack heights.
  const draftSteps = useMemo(
    () =>
      game ? planTurn(game.board_state, { player: game.current_turn, moves: pendingMoves }) : [],
    [game, pendingMoves],
  );
  const interactionBoard = draftSteps.at(-1)?.after ?? game?.board_state ?? null;
  const restingBoard = cubeDecision?.board_before ?? reviewedEntry?.board_before ?? interactionBoard;
  const pipCounts = useMemo(() => {
    // Count the moving checker at its source until it actually lands.
    const visible = flight?.reverse ? flight.after : (flight?.before ?? restingBoard);
    if (!visible) return null;
    return { WHITE: computePipCount(visible, "WHITE"), BLACK: computePipCount(visible, "BLACK") };
  }, [restingBoard, flight]);

  const currentDice = watching ? entry!.dice_roll : (game?.current_dice_roll ?? null);
  const soundRoll = game && currentDice && !paused && !watching
    ? [game.game_id, game.turn_number, game.move_history.length, game.score.WHITE, game.score.BLACK].join("/")
    : null;
  const lastSound = useRef<string | null>(null);
  useEffect(() => {
    if (soundRoll && soundRoll !== lastSound.current) {
      lastSound.current = soundRoll;
      if (preferences.sound) tableSound("roll");
    }
  }, [soundRoll, preferences.sound]);
  const isDouble = Boolean(currentDice && currentDice.die_1 === currentDice.die_2);
  const defaultDiceOrder = useMemo<[number, number] | null>(() => {
    if (!currentDice) {
      return null;
    }
    if (currentDice.die_1 === currentDice.die_2) {
      return [currentDice.die_1, currentDice.die_2];
    }
    return currentDice.die_1 >= currentDice.die_2
      ? [currentDice.die_1, currentDice.die_2]
      : [currentDice.die_2, currentDice.die_1];
  }, [currentDice]);
  const effectiveDiceOrder = diceOrder ?? defaultDiceOrder;
  const activeDieValue = useMemo(() => {
    if (historyFlight || !currentDice) return null;
    if (currentDice.die_1 === currentDice.die_2) {
      return currentDice.die_1;
    }

    const order = effectiveDiceOrder ?? [currentDice.die_1, currentDice.die_2];
    if (pendingMoves.length >= 2) {
      return null;
    }
    return pendingMoves.length === 0 ? order[0] : order[1];
  }, [historyFlight, currentDice, effectiveDiceOrder, pendingMoves.length]);
  const shouldHideNextRollDuringReview =
    awaitingReviewAck && game?.mode === "VS_COMPUTER" && game.current_turn === "BLACK";
  const displayedDice = useMemo(
    () =>
      shouldHideNextRollDuringReview || !currentDice || !effectiveDiceOrder
        ? null
        : { die_1: effectiveDiceOrder[0], die_2: effectiveDiceOrder[1] },
    [shouldHideNextRollDuringReview, currentDice, effectiveDiceOrder],
  );
  const isOnlineGame = game?.mode === "ONLINE_MULTIPLAYER";
  const isRated = !!(game?.players?.WHITE && game.players.BLACK);
  const playRequest = isOnlineGame ? onlineRequest : apiRequest;
  const isOnlineMyTurn =
    !isOnlineGame || (onlinePlayerColor !== null && game.current_turn === onlinePlayerColor);
  const isComputerTurnActive = !watching && !paused && canStepComputer(game);
  const isTurnLocked =
    paused ||
    watching ||
    isComputerTurnActive ||
    !isOnlineMyTurn ||
    Boolean(game?.winner || game?.cube_offered_by || game?.resignation_offer);
  const rollKey =
    game && currentDice && !isTurnLocked
      ? [
          game.game_id,
          game.score.WHITE,
          game.score.BLACK,
          game.turn_number,
          game.current_turn,
          currentDice.die_1,
          currentDice.die_2,
        ].join("/")
      : null;
  const legalReady = Boolean(rollKey && legal?.key === rollKey);
  const legalTurns = useMemo(() => (legalReady && legal ? legal.moves : []), [legalReady, legal]);
  const cubeOfferedToMe = Boolean(
    game &&
    game.cube_offered_by &&
    (!isOnlineGame || onlinePlayerColor === opponent(game.cube_offered_by)),
  );
  const canSwapDiceOrder = Boolean(
    currentDice &&
    !isDouble &&
    pendingMoves.length === 0 &&
    !isTurnLocked &&
    !awaitingReviewAck &&
    !isBusy,
  );
  const latestTurn = game ? (game.turn_history[game.turn_history.length - 1] ?? null) : null;
  const hasBetterPostMove = useMemo(
    () =>
      Boolean(
        postMoveFeedback &&
        !mistakeCardDismissed &&
        postMoveFeedback.classification !== "GOOD" &&
        postMoveFeedback.equity_loss > 0 &&
        !sameTurnMoveIgnoringOrder(postMoveFeedback.best_move, postMoveFeedback.your_move),
      ),
    [postMoveFeedback, mistakeCardDismissed],
  );
  const selectedHistoryEntry = useMemo(() => {
    if (!game?.move_history || game.move_history.length === 0) {
      return null;
    }
    if (selectedHistoryIndex === null) {
      return game.move_history[game.move_history.length - 1];
    }
    return game.move_history[selectedHistoryIndex] ?? null;
  }, [game?.move_history, selectedHistoryIndex]);

  const mistakeHistoryEntries = useMemo<MistakeHistoryEntry[]>(() => {
    if (!game?.move_history) return [];
    const entries: MistakeHistoryEntry[] = [];
    game.move_history.forEach((entry, index) => {
      if (game.mode === "VS_COMPUTER" && entry.player === "BLACK") return;
      const analysis = entry.analysis_result;
      if (!analysis || analysis.classification === "GOOD") return;
      entries.push({
        index,
        player: entry.player,
        moveLabel: turnMoveToLabel(entry.move_played),
        classification: analysis.classification,
        equityLoss: analysis.equity_loss,
        timestamp: entry.timestamp,
      });
    });
    return entries.reverse();
  }, [game?.mode, game?.move_history]);

  const reviewMistakes = useMemo(
    () => mistakeHistoryEntries
      .filter((item) => !isOnlineGame || item.player === onlinePlayerColor)
      .map((item) => item.index)
      .reverse(),
    [mistakeHistoryEntries, isOnlineGame, onlinePlayerColor],
  );

  const reviewTurn = (index: number, scope: ReviewScope) => {
    if (!game || watching || isBusy || draftFlights.length || game.resignation_offer || game.cube_offered_by) return;
    if (!game.winner && canStepComputer(game) && !awaitingReviewAck) return;
    const turn = game.move_history[index];
    if (!turn) return;
    setOpenRollout(null);
    cubeReview.select(null);
    setReplay(null);
    setReviewScope(scope);
    setSelectedHistoryIndex(index);
    setPostMoveFeedback(turn.analysis_result);
    setMistakeCardDismissed(false);
    setArrowsVisible(true);
  };

  const reviewCube = (index: number) => {
    if (!game?.winner || watching || !cubeReview.decisions[index]) return;
    setReplay(null);
    setReviewScope(null);
    setPostMoveFeedback(null);
    cubeReview.select(index);
  };

  const handleSelectMistake = (index: number) => {
    reviewTurn(index, reviewMistakes.includes(index) ? "mistakes" : "turns");
  };

  const startReplay = (move: TurnMoveResponse, source = selectedHistoryEntry) => {
    if (!source || !move.moves.length || watching) return;
    if (reviewedEntry) {
      document.querySelector(".pixi-board-shell")?.scrollIntoView({ block: "nearest" });
    }
    setReplay({ before: source.board_before, turn: move, id: `replay/${++replayNumber.current}` });
  };

  const legalTurnMoveLists = useMemo(
    () =>
      legalTurns.map((turn) =>
        turn.moves.map((move) => ({
          from_point: move.from_point,
          to_point: move.to_point,
          from_bar: move.from_bar,
          to_borne_off: move.to_borne_off,
        })),
      ),
    [legalTurns],
  );

  const compatibleLegalTurns = useMemo(
    () => legalTurnMoveLists.filter((candidate) => isPrefix(candidate, pendingMoves)),
    [legalTurnMoveLists, pendingMoves],
  );

  // The /legal-moves endpoint returns every PERMUTATION of half-moves as a
  // distinct turn — playing die-A then die-B and die-B then die-A are
  // separate entries even when they reach the same final position. For
  // forced-move detection we care about distinct OUTCOMES, not sequences,
  // so we collapse turns by the board state they produce. If there's only
  // one unique outcome, the move is forced regardless of how many ways
  // there are to reach it.
  const uniqueLegalOutcomes = useMemo(() => {
    if (!game || !game.board_state || legalTurns.length === 0) {
      return { count: 0, representative: null as TurnMoveResponse | null };
    }
    const seen = new Map<string, TurnMoveResponse>();
    for (const turn of legalTurns) {
      const board = cloneBoard(game.board_state);
      let ok = true;
      for (const move of turn.moves) {
        if (!applyMoveToBoard(board, turn.player, move)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const key = boardHash(board);
      if (!seen.has(key)) seen.set(key, turn);
      // Once two distinct outcomes exist we know the turn is not forced.
      if (seen.size > 1) break;
    }
    const list = Array.from(seen.values());
    return { count: list.length, representative: list[0] ?? null };
  }, [legalTurns, game]);

  const allowedNextMoves = useMemo(() => {
    const nextMoves = new Map<string, SingleCheckerMovePayload>();
    const stepIndex = pendingMoves.length;
    for (const candidate of compatibleLegalTurns) {
      const next = candidate[stepIndex];
      if (!next) {
        continue;
      }
      nextMoves.set(moveKey(next), next);
    }
    return Array.from(nextMoves.values());
  }, [compatibleLegalTurns, pendingMoves.length]);
  const isDraftComplete = useMemo(
    () =>
      pendingMoves.length > 0 &&
      compatibleLegalTurns.some((candidate) => candidate.length === pendingMoves.length),
    [compatibleLegalTurns, pendingMoves.length],
  );
  const isForcedPassTurn = Boolean(
    game?.current_dice_roll &&
    legalReady &&
    !isTurnLocked &&
    (legalTurns.length === 0 || (pendingMoves.length === 0 && allowedNextMoves.length === 0)),
  );

  const allowedSourcePoints = useMemo(() => {
    const points = new Set<number>();
    for (const move of allowedNextMoves) {
      if (!move.from_bar && move.from_point !== null) {
        points.add(move.from_point);
      }
    }
    return points;
  }, [allowedNextMoves]);

  const barAllowedAsSource = useMemo(
    () => allowedNextMoves.some((move) => move.from_bar),
    [allowedNextMoves],
  );
  const rendererBoard = useMemo(
    () =>
      adaptBoardForRenderer({
        board: flight?.lifted ?? restingBoard,
        dice: cubeDecision ? null : playingTurn?.dice_roll ?? reviewedEntry?.dice_roll ?? displayedDice,
        activeDie: reviewedEntry || cubeDecision ? null : activeDieValue,
        allowedSourcePoints: reviewedEntry ? new Set() : allowedSourcePoints,
        allowedNextMoves: reviewedEntry ? [] : allowedNextMoves,
        selectedSource: reviewedEntry ? null : selectedSource,
        bestMove: hasBetterPostMove && !blindReview ? (postMoveFeedback?.best_move ?? null) : null,
        yourMove: hasBetterPostMove ? (postMoveFeedback?.your_move ?? null) : null,
      }),
    [
      restingBoard,
      cubeDecision,
      reviewedEntry,
      blindReview,
      flight,
      playingTurn,
      displayedDice,
      activeDieValue,
      allowedSourcePoints,
      allowedNextMoves,
      selectedSource,
      hasBetterPostMove,
      postMoveFeedback,
    ],
  );

  const resetMoveBuilder = () => {
    setDraftFlights([]);
    setSelectedSource(null);
    setPendingMoves([]);
  };

  const resetOnlineSession = () => {
    hostStart.current = null;
    setChallenged(null);
    setOnlineLobbyCode(null);
    setOnlinePlayerId(null);
    setOnlinePlayerColor(null);
    setIsWaitingForOnlineOpponent(false);
    setJoinCodeInput("");
  };

  const handleResume = async () => {
    if (!resume || isBusy) return;
    setIsBusy(true);
    setError(null);
    try {
      const restored = await apiRequest<GameStateResponse>(`/games/${resume.gameId}`);
      if (
        restored.game_id !== resume.gameId ||
        (restored.mode === "ONLINE_MULTIPLAYER") !== !!resume.online
      ) {
        throw new Error("Couldn’t restore this match.");
      }
      if (resume.online) {
        const seat = restored.players?.[resume.online.color];
        if (seat && social.user?.id !== seat.id) {
          throw new Error(`Sign in as @${seat.username} under Friends to resume this match.`);
        }
        setOnlinePlayerId(resume.online.playerId);
        setOnlinePlayerColor(resume.online.color);
        setOnlineLobbyCode(resume.online.lobbyCode);
      }
      setGame(restored);
    } catch (caught) {
      setResume(savedMatch.load());
      setError(caught instanceof Error ? caught.message : "Couldn’t restore this match.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleResumeOffline = () => {
    const saved = offlineSave.load();
    setOfflineResume(saved);
    if (!saved) {
      setError("This offline match is no longer available.");
      return;
    }
    setSaveFailed(false);
    setError(null);
    resetOnlineSession();
    setGame(saved);
  };

  const handleSwapDiceOrder = () => {
    if (!currentDice || currentDice.die_1 === currentDice.die_2) {
      return;
    }
    if (pendingMoves.length > 0) {
      setError("Swap dice order before making the first move of the turn.");
      return;
    }
    setDiceOrder((previous) => {
      const current = previous ?? defaultDiceOrder ?? [currentDice.die_1, currentDice.die_2];
      return [current[1], current[0]];
    });
    setSelectedSource(null);
    setError(null);
    setLegalMoveHints([]);
  };

  // One lookup per playable roll, even when HTTP and WebSocket both report it.
  // Only a successful response can trigger automatic play or a forced pass.
  useEffect(() => {
    setLegal(null);
    setLegalFailed(false);
    if (!rollKey || !game || !currentDice) return;
    let cancelled = false;
    const player = game.current_turn;
    if (game.offline) {
      setLegal({ key: rollKey, moves: generateTurns(game.board_state, player, currentDice) });
      return;
    }
    void apiRequest<LegalMovesResponse>(`/games/${game.game_id}/legal-moves?compact=true`)
      .then((result) => {
        if (cancelled) return;
        const moves =
          "sequences" in result
            ? result.sequences.map((sequence) => ({
                player,
                dice_roll: currentDice,
                moves: sequence.map(([from_point, to_point]) => ({
                  player,
                  from_point,
                  to_point,
                  from_bar: from_point === null,
                  to_borne_off: to_point === null,
                })),
              }))
            : result.moves;
        if (!Array.isArray(moves)) throw new Error("Invalid move list");
        setLegal({ key: rollKey, moves });
      })
      .catch(() => {
        if (!cancelled) setLegalFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [rollKey, retry]);

  const handleCreateGame = async (mode: OfflineMode, offline: boolean) => {
    if (isBusy) return;
    if (offline && offlineSave.load() && !window.confirm("Replace your saved offline match with a new game?")) return;
    setIsBusy(true);
    setError(null);
    setLegalMoveHints([]);
    setAnalysis(null);
    setAnalysisError(null);
    setPostMoveFeedback(null);
    setAwaitingReviewAck(false);
    resetMoveBuilder();
    resetOnlineSession();

    try {
      if (offline) {
        setGame(persist(startOffline(mode, matchLength, computerDifficulty)));
        return;
      }
      const payload: {
        mode: OfflineMode;
        computer_difficulty?: ComputerDifficulty;
        match_length: number;
      } = {
        mode,
        match_length: matchLength,
      };
      if (mode === "VS_COMPUTER") {
        payload.computer_difficulty = computerDifficulty;
      }

      const start = await social.prepareDice();
      const created = await apiRequest<GameStateResponse>("/games", {
        method: "POST",
        body: JSON.stringify({...payload, dice: start}),
      });
      ledger.pin(created.game_id, start);
      savedMatch.save({ gameId: created.game_id });
      setGame(created);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Could not create game.";
      setError(offline ? message : message + " You can start a new game with Play offline.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleCreateOnlineLobby = async (friend?: User) => {
    setIsBusy(true);
    setError(null);
    setLegalMoveHints([]);
    setAnalysis(null);
    setAnalysisError(null);
    setPostMoveFeedback(null);
    setAwaitingReviewAck(false);
    resetMoveBuilder();
    resetOnlineSession();
    setGame(null);

    try {
      const start = await social.prepareDice();
      const created = await onlineRequest<CreateLobbyResponse>("/lobbies", {
        method: "POST",
        body: JSON.stringify({ match_length: matchLength, dice: start, friend_id: friend?.id }),
      });
      hostStart.current = start;
      setChallenged(friend ?? null);
      setOnlineLobbyCode(created.lobby_code);
      setOnlinePlayerId(created.player_id);
      setOnlinePlayerColor(created.player_color);
      setIsWaitingForOnlineOpponent(true);
      setJoinCodeInput(created.lobby_code);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Could not create online lobby.";
      setError(message);
    } finally {
      setIsBusy(false);
    }
  };

  const handleJoinOnlineLobby = async (inviteCode?: string, rematch?: ReadyRematch) => {
    if (isBusy) return;
    const code = inviteCode ?? joinCodeInput.trim().toUpperCase();
    if (!code) {
      setError("Enter a game code to join.");
      return;
    }

    setIsBusy(true);
    setError(null);
    setLegalMoveHints([]);
    setAnalysis(null);
    setAnalysisError(null);
    setPostMoveFeedback(null);
    setAwaitingReviewAck(false);
    resetMoveBuilder();

    try {
      const existing = onlineLobbyCode === code ? onlinePlayerId : null;
      const lobby = existing || rematch ? null : await onlineRequest<LobbyStatusResponse>(`/lobbies/${code}`);
      const resuming = !!lobby?.game_id;
      const guestSeed = lobby?.dice && !resuming ? deviceSeed() : undefined;
      const joined: JoinLobbyResponse = rematch ?? await onlineRequest<JoinLobbyResponse>(`/lobbies/${code}/join`, {
        method: "POST",
        body: JSON.stringify(
          existing ? { player_id: existing } : {guest_seed: guestSeed},
        ),
      });
      // Save the assigned seat before the next request. A disconnect here
      // must not leave the guest unable to rejoin a now-full lobby.
      if (lobby?.dice && guestSeed) {
        ledger.pin(joined.game_id, {
          commitment: lobby.dice.commitment,
          client_seed: lobby.dice.client_seed + ":" + guestSeed,
        });
      }
      if (!resuming) savedMatch.save(onlineMatch(joined), rematch ? isRated : joined.account_bound);
      const joinedGame = await apiRequest<GameStateResponse>(`/games/${joined.game_id}`);
      openedResult.current = joinedGame.winner ? joinedGame.game_id : null;
      if (resuming && !joinedGame.winner) savedMatch.save(onlineMatch(joined), joined.account_bound);
      if (resuming || rematch) ledger.restoreHost(code, joined.game_id, joinedGame.dice_proof?.client_seed);
      setReviewScope(null);
      setReplay(null);
      setGame(joinedGame);
      setOnlineLobbyCode(joined.lobby_code);
      setOnlinePlayerId(joined.player_id);
      setOnlinePlayerColor(joined.player_color);
      setIsWaitingForOnlineOpponent(false);
      setJoinCodeInput(joined.lobby_code);
    } catch (caught) {
      setResume(savedMatch.load());
      const message = caught instanceof Error ? caught.message : "Could not join online game.";
      setError(message);
    } finally {
      setIsBusy(false);
    }
  };

  const handleRollDice = async () => {
    if (rollPending.current || isBusy || flight || currentDice) return;
    if (!game) {
      setError("Create a game first.");
      return;
    }
    if (isTurnLocked) {
      setError(
        isOnlineGame
          ? "Wait for your turn in online game."
          : "Wait for the computer turn to finish.",
      );
      return;
    }
    if (awaitingReviewAck) {
      setError("Review the post-move analysis and click Continue before the next roll.");
      return;
    }

    setIsBusy(true);
    setError(null);
    setLegalMoveHints([]);
    setAnalysis(null);
    setAnalysisError(null);
    setPostMoveFeedback(null);
    setAwaitingReviewAck(false);
    resetMoveBuilder();

    rollPending.current = true;
    setRolling(true);
    try {
      if (game.offline) {
        setGame(persist(advanceOffline(game, { type: "roll" })));
        return;
      }
      const rollPath =
        game.mode === "ONLINE_MULTIPLAYER"
          ? `/games/${game.game_id}/roll?player_id=${encodeURIComponent(onlinePlayerId ?? "")}`
          : `/games/${game.game_id}/roll`;
      try {
        const roll = await playRequest<{ dice_roll: DiceRoll; player: PlayerColor }>(rollPath, {
          method: "POST",
        });
        setGame((previous) =>
          previous?.game_id === game.game_id &&
          previous.turn_number === game.turn_number &&
          previous.current_turn === roll.player &&
          !previous.current_dice_roll
            ? { ...previous, current_dice_roll: roll.dice_roll, post_move_analysis: null }
            : previous,
        );
      } catch (rollErr) {
        if (!(rollErr instanceof Error && /already.*rolled/i.test(rollErr.message))) throw rollErr;
        setGame(await apiRequest<GameStateResponse>(`/games/${game.game_id}`));
      }
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Could not roll dice.";
      setError(message);
    } finally {
      rollPending.current = false;
      setRolling(false);
      setIsBusy(false);
    }
  };

  const participant = isOnlineGame ? `?player_id=${encodeURIComponent(onlinePlayerId ?? "")}` : "";
  const handleResignation = async (multiplier: 1 | 2, accept?: boolean) => {
    if (!game || isBusy) return;
    const responding = accept !== undefined;
    setIsBusy(true);
    try {
      const updated = game.offline
        ? persist(advanceOffline(game, accept === undefined
          ? { type: "resign", multiplier } : { type: "answerResignation", accept }))
        : await playRequest<GameStateResponse>(
            `/games/${game.game_id}/resign/${responding ? "respond" : "offer"}${participant}`,
            {
              method: "POST",
              body: JSON.stringify({
                player: responding ? opponent(game.current_turn) : game.current_turn,
                multiplier, accept,
                game_number: game.opening_turns?.length ?? 1,
                turn_index: game.turn_history.length,
              }),
            },
          );
      setGameMenu(null);
      setGame(updated);
    } finally {
      setIsBusy(false);
    }
  };
  const handleOfferDouble = async () => {
    if (!game || !canOfferDouble) {
      return;
    }
    setIsBusy(true);
    setError(null);
    try {
      const path = `/games/${game.game_id}/cube/offer${participant}`;
      const updated = game.offline
        ? persist(advanceOffline(game, { type: "double" }))
        : await playRequest<GameStateResponse>(path, {
            method: "POST",
            body: JSON.stringify({ player: game.current_turn }),
          });
      setConfirmingDouble(false);
      setGame(updated);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not offer double.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleRespondDouble = async (action: "accept" | "reject") => {
    if (!game?.cube_offered_by) return;
    setIsBusy(true);
    setError(null);
    try {
      const updated = game.offline
        ? persist(advanceOffline(game, { type: "answerDouble", accept: action === "accept" }))
        : await playRequest<GameStateResponse>(
            `/games/${game.game_id}/cube/respond${participant}`,
            {
              method: "POST",
              body: JSON.stringify({ player: opponent(game.cube_offered_by), action }),
            },
          );
      setGame(updated);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not respond to cube.");
    } finally {
      setIsBusy(false);
    }
  };

  useEffect(() => {
    if (!game?.move_history || game.move_history.length === 0) {
      setSelectedHistoryIndex(null);
      return;
    }
    setSelectedHistoryIndex(game.move_history.length - 1);
  }, [game?.game_id, game?.move_history?.length]);

  const queueNextMove = (nextMove: SingleCheckerMovePayload, dragged = false) => {
    if (!game || !interactionBoard) {
      return false;
    }
    const isLegalNext = allowedNextMoves.some((move) => sameMove(move, nextMove));
    if (!isLegalNext) {
      return false;
    }

    const [nextFlight] = planTurn(interactionBoard, {
      player: game.current_turn,
      moves: [nextMove],
    });
    if (!nextFlight) return false;
    if (dragged && preferences.sound) tableSound(nextFlight.hit ? "hit" : "land");
    if (!dragged) {
      setDraftFlights((queue) => [...queue, { ...nextFlight, queuedByTap: queue.length > 0 }]);
    }

    setError(null);
    setLegalMoveHints([]);
    wasAutoPlayedRef.current = false;
    setPendingMoves((previous) => [...previous, nextMove]);
    setSelectedSource(null);
    return true;
  };

  const tryAutoMoveFromSource = (
    source: SourceSelection,
  ): { applied: boolean; errorMessage: string | null } => {
    if (!game || !interactionBoard) {
      return { applied: false, errorMessage: null };
    }
    if (activeDieValue === null) {
      return { applied: false, errorMessage: null };
    }

    // Try the first/active die's move from this source.
    const autoMove = computeAutoMoveFromSource(game.current_turn, source, activeDieValue);
    const applied = queueNextMove(autoMove);
    if (applied) {
      return { applied: true, errorMessage: null };
    }

    // First die didn't produce a legal move from here — fall back to the
    // other die and swap dice order so the indicator stays in sync.
    if (!isDouble && pendingMoves.length === 0) {
      const currentOrder = effectiveDiceOrder ?? [currentDice?.die_1 ?? 0, currentDice?.die_2 ?? 0];
      const fallbackDieValue = currentOrder[1];
      if (fallbackDieValue >= 1 && fallbackDieValue <= 6) {
        const fallbackMove = computeAutoMoveFromSource(game.current_turn, source, fallbackDieValue);
        const fallbackApplied = queueNextMove(fallbackMove);
        if (fallbackApplied) {
          setDiceOrder([currentOrder[1], currentOrder[0]]);
          return { applied: true, errorMessage: null };
        }
      }
      return {
        applied: false,
        errorMessage: `No legal move from this checker with die ${activeDieValue} or the alternate die. Pick another checker.`,
      };
    }
    return { applied: false, errorMessage: null };
  };

  const selectPointAsSource = (pointNumber: number) => {
    if (!game) {
      setError(`Tapped point ${pointNumber} but no active game.`);
      return;
    }
    if (!interactionBoard) {
      setError(`Tapped point ${pointNumber} but board state hasn't loaded yet.`);
      return;
    }
    if (isTurnLocked) {
      setError(
        isOnlineGame
          ? "Wait for your turn in online game."
          : "Wait for the computer turn to finish.",
      );
      return;
    }
    if (!allowedSourcePoints.has(pointNumber)) {
      setError(
        barAllowedAsSource
          ? "Move a checker off the bar first."
          : "Choose a highlighted checker or use the move list.",
      );
      return;
    }

    const point = interactionBoard.points[pointNumber - 1];
    if (!point || point.owner !== game.current_turn || point.checker_count <= 0) {
      setError("Select a source point that has one of your checkers.");
      return;
    }

    const source: SourceSelection = { kind: "point", point: pointNumber };
    const autoResult = tryAutoMoveFromSource(source);
    if (autoResult.applied) {
      return;
    }

    setError(autoResult.errorMessage);
    setLegalMoveHints([]);
    setSelectedSource(source);
  };

  const selectBarAsSource = () => {
    if (!game || !interactionBoard) {
      return;
    }
    if (isTurnLocked) {
      setError(
        isOnlineGame
          ? "Wait for your turn in online game."
          : "Wait for the computer turn to finish.",
      );
      return;
    }
    if (!barAllowedAsSource) {
      setError("Bar is not a legal source for the current dice and draft.");
      return;
    }

    if (interactionBoard.bar_counts[game.current_turn] <= 0) {
      setError(`No ${game.current_turn} checkers are on the bar.`);
      return;
    }

    const source: SourceSelection = { kind: "bar" };
    const autoResult = tryAutoMoveFromSource(source);
    if (autoResult.applied) {
      return;
    }

    setError(autoResult.errorMessage);
    setLegalMoveHints([]);
    setSelectedSource(source);
  };

  const addDestinationPoint = (toPoint: number) => {
    if (!selectedSource || !game || !interactionBoard) {
      setError("Select a source first.");
      return;
    }

    if (selectedSource.kind === "point" && selectedSource.point === toPoint) {
      setSelectedSource(null);
      return;
    }

    const nextMove: SingleCheckerMovePayload = {
      from_point: selectedSource.kind === "point" ? selectedSource.point : null,
      to_point: toPoint,
      from_bar: selectedSource.kind === "bar",
      to_borne_off: false,
    };
    const queued = queueNextMove(nextMove);
    if (!queued) {
      setError("That destination is not legal for the selected source.");
      return;
    }
  };

  const addDestinationBorneOff = () => {
    if (!selectedSource || !game || !interactionBoard) {
      setError("Select a source first.");
      return;
    }

    if (selectedSource.kind === "bar") {
      setError("You cannot bear off directly from the bar.");
      return;
    }

    const nextMove: SingleCheckerMovePayload = {
      from_point: selectedSource.point,
      to_point: null,
      from_bar: false,
      to_borne_off: true,
    };
    const queued = queueNextMove(nextMove);
    if (!queued) {
      setError("That bear-off move is not legal for the selected source.");
      return;
    }
  };

  const handleSubmitMove = async () => {
    if (!game) {
      setError("Create a game first.");
      return;
    }
    if (isTurnLocked) {
      setError(
        isOnlineGame
          ? "Wait for your turn in online game."
          : "Wait for the computer turn to finish.",
      );
      return;
    }

    if (!game.current_dice_roll) {
      setError("Roll dice before submitting a move.");
      return;
    }

    if (pendingMoves.length === 0 && !isForcedPassTurn) {
      setError("Build at least one move before submitting.");
      return;
    }

    setIsBusy(true);
    setError(null);
    setLegalMoveHints([]);
    setAnalysisError(null);

    try {
      const payload = {
        player: game.current_turn,
        dice_roll: game.current_dice_roll,
        moves: isForcedPassTurn ? [] : pendingMoves,
      };

      const movePath =
        game.mode === "ONLINE_MULTIPLAYER"
          ? `/games/${game.game_id}/move?player_id=${encodeURIComponent(onlinePlayerId ?? "")}`
          : `/games/${game.game_id}/move`;
      const updated = game.offline
        ? persist(advanceOffline(game, { type: "move", moves: payload.moves }))
        : await playRequest<GameStateResponse>(movePath, {
            method: "POST",
            body: JSON.stringify(payload),
          });

      setGame(updated);
      setAnalysis(null);
      const played = updated.move_history.at(-1);
      setAnswerShown(false);
      if (played && game.mode === "VS_COMPUTER" && !updated.winner && !wasAutoPlayedRef.current)
        setPraise(goodPlay(played.analysis_result));
      const analysis =
        game.mode === "VS_COMPUTER" && !pauseReview ? null : (updated.post_move_analysis ?? null);
      setPostMoveFeedback(analysis);
      const isCorrectMove = Boolean(
        analysis &&
        (sameTurnMoveIgnoringOrder(analysis.best_move, analysis.your_move) ||
          analysis.equity_loss <= 1e-9),
      );
      setAwaitingReviewAck(
        Boolean(
          analysis && analysis.classification !== "GOOD" && !isCorrectMove && !updated.winner,
        ),
      );
      resetMoveBuilder();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Could not submit move.";
      setError(message);

      const detail =
        caught instanceof Error && "detail" in caught
          ? (caught as Error & { detail?: unknown }).detail
          : null;
      setLegalMoveHints(extractLegalMoveHints(detail));
    } finally {
      setIsBusy(false);
    }
  };

  // Auto-pass when no legal moves are available, and auto-play when there's
  // exactly one legal turn (genuinely forced). Both fire after a short delay
  // so the player sees the dice/board first instead of an instant skip.
  const autoActionRef = useRef<number | null>(null);
  // True only when this turn's pendingMoves were filled by auto-play (the
  // single-forced-turn branch below). The auto-submit effect uses this to
  // make sure it only fires for genuinely-forced moves, never on a draft
  // the user assembled themselves — they tap Finish turn for those.
  const wasAutoPlayedRef = useRef(false);
  // Reset the auto-played flag whenever a new turn / dice roll arrives.
  useEffect(() => {
    wasAutoPlayedRef.current = false;
  }, [game?.game_id, game?.current_turn, game?.current_dice_roll]);

  useEffect(() => {
    if (autoActionRef.current !== null) {
      window.clearTimeout(autoActionRef.current);
      autoActionRef.current = null;
    }
    if (!game || flight || isBusy || isTurnLocked || awaitingReviewAck || gameMenu) return;
    if (!game.current_dice_roll || !legalReady || error || hasBetterPostMove) return;
    if (pendingMoves.length > 0) return;
    if (game.winner) return;

    // The backend can return either:
    //   (a) `legalTurns: []`            → no legal turn at all
    //   (b) `legalTurns: [{moves: []}]` → single "pass" turn with zero
    //       sub-moves (this is what comes back when you're stuck on the
    //       bar with both entry points blocked, like dancing on doubles)
    // Both mean "must pass". The old code only handled (a); (b) fell into
    // the auto-play branch which set pendingMoves to []. That left the
    // submit effect waiting forever on `pendingMoves.length > 0`, so the
    // user had to tap PASS manually. Detect both and submit empty.
    const onlyHasEmptyPass =
      uniqueLegalOutcomes.count === 1 &&
      (uniqueLegalOutcomes.representative?.moves.length ?? 0) === 0;
    if (legalTurns.length === 0 || onlyHasEmptyPass) {
      // Auto-pass: no legal moves at all. Mark as auto-played so the submit
      // effect picks it up.
      wasAutoPlayedRef.current = true;
      autoActionRef.current = window.setTimeout(() => {
        autoActionRef.current = null;
        void handleSubmitMove();
      }, 350);
      return;
    }
    if (uniqueLegalOutcomes.count === 1 && uniqueLegalOutcomes.representative) {
      // Auto-play: every legal turn results in the same final board (often
      // multiple permutations of the same plays, common with bar-entries
      // and bear-offs). Pick any representative sequence and fill it.
      const onlyTurn = uniqueLegalOutcomes.representative;
      autoActionRef.current = window.setTimeout(() => {
        autoActionRef.current = null;
        wasAutoPlayedRef.current = true;
        setDraftFlights(planTurn(game.board_state, onlyTurn));
        setPendingMoves(
          onlyTurn.moves.map((m) => ({
            from_point: m.from_point,
            to_point: m.to_point,
            from_bar: m.from_bar,
            to_borne_off: m.to_borne_off,
          })),
        );
      }, 350);
    }
  }, [
    flight,
    legalTurns,
    legalReady,
    error,
    hasBetterPostMove,
    uniqueLegalOutcomes,
    game,
    gameMenu,
    isBusy,
    isTurnLocked,
    awaitingReviewAck,
    pendingMoves.length,
  ]);

  // Once auto-play has filled pendingMoves to match the unique legal turn,
  // submit it. Gated on `wasAutoPlayedRef` so a draft the user built
  // themselves never auto-submits — they tap Finish turn manually.
  useEffect(() => {
    if (flight || isBusy || isTurnLocked || awaitingReviewAck || error || gameMenu) return;
    if (pendingMoves.length === 0) return;
    if (!isDraftComplete) return;
    if (!wasAutoPlayedRef.current) return;
    if (uniqueLegalOutcomes.count !== 1) return;
    void handleSubmitMove();
  }, [
    flight,
    pendingMoves,
    isDraftComplete,
    uniqueLegalOutcomes.count,
    gameMenu,
    isBusy,
    isTurnLocked,
    awaitingReviewAck,
  ]);
  useEffect(() => {
    return () => {
      if (autoActionRef.current !== null) {
        window.clearTimeout(autoActionRef.current);
      }
    };
  }, []);

  const handleAnalyzePosition = async () => {
    if (!game) {
      setAnalysisError("Create a game first.");
      return;
    }
    if (isTurnLocked) {
      setAnalysisError(
        isOnlineGame
          ? "Wait for your turn in online game."
          : "Wait for the computer turn to finish.",
      );
      return;
    }

    if (!game.current_dice_roll) {
      setAnalysisError("Roll dice first to analyze move options.");
      return;
    }

    setIsBusy(true);
    setAnalysisError(null);

    try {
      const result = game.offline
        ? analyzeOffline({ board_before: game.board_state, player: game.current_turn, dice_roll: game.current_dice_roll }).analysis
        : await apiRequest<MoveAnalysisResponse>(`/games/${game.game_id}/analysis`, {
            method: "POST",
            body: JSON.stringify({}),
          });
      setAnalysis(result);
      setArrowsVisible(true);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Could not analyze this position.";
      setAnalysisError(message);
    } finally {
      setIsBusy(false);
    }
  };

  useEffect(() => {
    if (!onlineLobbyCode || !isWaitingForOnlineOpponent || game) {
      return;
    }

    let cancelled = false;
    let polling = false;
    const interval = window.setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const status = await onlineRequest<LobbyStatusResponse>(`/lobbies/${onlineLobbyCode}`);
        if (!cancelled) setError(null);
        if (cancelled || !status.game_id) {
          return;
        }

        const joinResult = await onlineRequest<JoinLobbyResponse>(`/lobbies/${onlineLobbyCode}/join`, {
          method: "POST",
          body: JSON.stringify({ player_id: onlinePlayerId }),
        });
        const joinedGame = await apiRequest<GameStateResponse>(`/games/${joinResult.game_id}`);
        if (cancelled) {
          return;
        }
        const start = hostStart.current;
        if (start) {
          const guest = joinedGame.dice_proof?.client_seed.split(":")[1] ?? "";
          ledger.pin(joinedGame.game_id, {
            commitment: start.commitment, client_seed: start.client_seed + ":" + guest,
          });
        }
        savedMatch.save(onlineMatch(joinResult), joinResult.account_bound);
        setGame(joinedGame);
        setOnlinePlayerId(joinResult.player_id);
        setOnlinePlayerColor(joinResult.player_color);
        setIsWaitingForOnlineOpponent(false);
      } catch (e) {
        if (cancelled) return;
        const status = (e as { status?: number }).status;
        if (status === 404 || status === 401 || status === 403) {
          resetOnlineSession();
          setError(status === 404 && challenged ? "Challenge declined or expired."
            : e instanceof Error ? e.message : "Lobby unavailable.");
        } else {
          setError("Couldn’t check the lobby. Retrying…");
        }
      } finally {
        polling = false;
      }
    }, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [game, isWaitingForOnlineOpponent, onlineLobbyCode, onlinePlayerId, ledger, onlineRequest, challenged]);

  useEffect(() => {
    if (!game || game.mode !== "ONLINE_MULTIPLAYER" || game.winner) {
      return;
    }

    const gameId = game.game_id;
    let socket: WebSocket | null = null;
    let timer: number | undefined;
    let delay = 1000;
    const receive = (event: MessageEvent) => {
      try {
        const payload = JSON.parse(event.data) as { type?: string; game?: GameStateResponse };
        if (payload.type === "game_state" && payload.game?.game_id === gameId) {
          delay = 1000;
          const updated = payload.game;
          setGame(updated);
          setReviewScope(null);
          setReplay(null);
          // Only show the post-move analysis to the player who actually made
          // the move. The opponent shouldn't see the popup or be blocked by
          // an awaitingReviewAck that was meant for someone else.
          const analysis = updated.post_move_analysis ?? null;
          const analysisIsForLocalPlayer = Boolean(
            analysis &&
            onlinePlayerColor !== null &&
            analysis.your_move?.player === onlinePlayerColor,
          );
          if (analysisIsForLocalPlayer) {
            setPostMoveFeedback(analysis);
          } else {
            setPostMoveFeedback(null);
            setAwaitingReviewAck(false);
          }
        }
      } catch {
        // Ignore malformed messages.
      }
    };

    // The server sends the current position on every connection, including
    // after a phone wakes up or switches between Wi-Fi and mobile data.
    const disconnect = () => {
      window.clearTimeout(timer);
      if (!socket) return;
      socket.onclose = null;
      socket.onmessage = null;
      socket.close();
      socket = null;
    };
    const connect = () => {
      if (document.hidden || !navigator.onLine) {
        disconnect();
        return;
      }
      if (socket) return;
      window.clearTimeout(timer);
      socket = new WebSocket(`${WS_BASE_URL}/ws/games/${gameId}`);
      socket.onmessage = receive;
      socket.onclose = (event) => {
        socket = null;
        if (event.code === 4404) {
          savedMatch.forget(gameId);
          setError(MATCH_UNAVAILABLE);
          return;
        }
        timer = window.setTimeout(connect, delay);
        delay = Math.min(delay * 2, 30000);
      };
    };
    connect();
    window.addEventListener("online", connect);
    window.addEventListener("offline", disconnect);
    document.addEventListener("visibilitychange", connect);
    return () => {
      window.removeEventListener("online", connect);
      window.removeEventListener("offline", disconnect);
      document.removeEventListener("visibilitychange", connect);
      disconnect();
    };
  }, [game?.game_id, game?.mode, game?.winner, onlinePlayerColor]);

  // Set to true when the computer-step polling has bailed out after too
  // many consecutive failures. The polling effect refuses to run while this
  // is true; the user has to tap the Retry button (or change games) to
  // reset it. Avoids the "519 retries" spinner-of-death case.
  const [computerStepFailed, setComputerStepFailed] = useState(false);
  const computerStepRetry = () => {
    setComputerStepFailed(false);
    setError(null);
  };
  // Reset on new game so a fresh game doesn't inherit a stuck-failed state.
  useEffect(() => {
    setComputerStepFailed(false);
  }, [game?.game_id]);

  useEffect(() => {
    if (!game || !isComputerTurnActive || awaitingReviewAck) {
      return;
    }
    if (computerStepFailed) {
      // We've given up; await user retry.
      return;
    }
    if (game.offline) {
      const step = window.setTimeout(() => {
        try {
          setGame(persist(advanceOffline(game, { type: "computer" })));
        } catch (caught) {
          setComputerStepFailed(true);
          setError(caught instanceof Error ? caught.message : "Couldn’t play the computer turn.");
        }
      }, game.current_dice_roll ? 650 : 410);
      return () => window.clearTimeout(step);
    }

    let cancelled = false;
    let consecutiveFailures = 0;
    let timer: number;
    const FAILURE_TOLERANCE = 2;
    const FAILURE_GIVE_UP = 6;
    const tick = async () => {
      try {
        const updated = await apiRequest<GameStateResponse>(
          `/games/${game.game_id}/computer/step`,
          { method: "POST" },
        );
        if (!cancelled) {
          consecutiveFailures = 0;
          setGame(updated);
          setError(null);
          if (!canStepComputer(updated)) return;
        }
      } catch (caught) {
        if (cancelled) return;
        consecutiveFailures += 1;
        const baseMessage =
          caught instanceof Error ? caught.message : "Computer turn failed to progress.";
        if (consecutiveFailures >= FAILURE_GIVE_UP) {
          // Give up — stop the loop and let the user retry on demand.
          cancelled = true;
          window.clearTimeout(timer);
          setComputerStepFailed(true);
          setError(
            `Computer is unreachable. ${baseMessage} Tap Retry once your connection / backend is back.`,
          );
        } else if (consecutiveFailures >= FAILURE_TOLERANCE) {
          setError(
            `Computer move stalled (${consecutiveFailures} retries). ${baseMessage} Still retrying…`,
          );
        }
      }
      // Wait for the response before scheduling another step. A slow
      // analysis must never leave overlapping writes to the same game.
      if (!cancelled) timer = window.setTimeout(tick, consecutiveFailures ? 1200 : 410);
    };
    void tick();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [game?.game_id, game?.offline?.revision, isComputerTurnActive, awaitingReviewAck, computerStepFailed]);

  useEffect(() => {
    resetMoveBuilder();
    setDiceOrder(null);
    setGameMenu(null);
    setError(null);
    setLegalMoveHints([]);
  }, [game?.game_id, game?.turn_number, game?.current_turn, game?.score.WHITE, game?.score.BLACK]);

  useEffect(() => {
    if (!game?.resignations?.length) return;
    setAnalysis(null);
    setAnalysisError(null);
    setPostMoveFeedback(null);
    setAwaitingReviewAck(false);
  }, [game?.resignations?.length]);

  const handleUndoDraftMove = () => {
    if (!canUndo) return;
    const last = draftSteps.at(-1);
    if (last) {
      setDraftFlights((queue) => [...queue, { ...last, reverse: true }]);
      setSelectedSource(null);
      setPendingMoves((previous) => previous.slice(0, -1));
      setError(null);
      setLegalMoveHints([]);
      // Once the user touches the draft, this turn is no longer
      // "auto-played" — they have to tap Finish turn themselves.
      wasAutoPlayedRef.current = false;
      return;
    }
    if (selectedSource) {
      setSelectedSource(null);
      setError(null);
    }
  };

  // The engine returns one order per final position. Match by board so a
  // hint after a partial move also works when the player used the other die.
  const hint = useMemo(() => {
    if (!game || !analysis || !legalReady || isDraftComplete) return null;
    const rank = new Map(analysis.candidates.map((c, i) => [boardHash(c.resulting_board), i]));
    let best = Infinity;
    let choice: TurnMoveResponse | null = null;
    for (const turn of legalTurns) {
      if (!isPrefix(turn.moves, pendingMoves)) continue;
      const board = cloneBoard(game.board_state);
      for (const move of turn.moves) applyMoveToBoard(board, turn.player, move);
      const index = rank.get(boardHash(board));
      if (index !== undefined && index < best) {
        best = index;
        choice = { ...turn, moves: turn.moves.slice(pendingMoves.length) };
        if (best === 0) break;
      }
    }
    return choice;
  }, [analysis, game, legalReady, legalTurns, pendingMoves, isDraftComplete]);

  const hintReason = useMemo(() => {
    if (!hint || !interactionBoard) return null;
    const board = cloneBoard(interactionBoard);
    const other = opponent(hint.player);
    for (const step of hint.moves) applyMoveToBoard(board, hint.player, step);
    if (board.bar_counts[other] > interactionBoard.bar_counts[other]) {
      return "This sends a checker to the bar. Your opponent must bring it back before moving another checker.";
    }
    const made = board.points.findIndex(
      (point, i) =>
        point.owner === hint.player &&
        point.checker_count >= 2 &&
        interactionBoard.points[i].checker_count < 2 &&
        canBlockOpponent(board, hint.player, i),
    );
    if (made >= 0)
      return `Two checkers secure point ${made + 1}, blocking your opponent from landing there.`;
    if (hint.moves.some((m) => m.to_borne_off))
      return "This takes checkers off the board, bringing you closer to finishing.";
    if (hint.moves.some((m) => m.from_bar))
      return board.bar_counts[hint.player] ? "Keep entering checkers until the bar is clear."
        : "Getting off the bar unlocks your other checkers.";
    return null;
  }, [hint, interactionBoard]);

  const canTap =
    !isTurnLocked && !isBusy && !awaitingReviewAck && !historyFlight && !hasBetterPostMove;
  const canAct = canTap && !flight;
  const canRoll = !!game && canAct && !currentDice;
  const canOfferDouble = Boolean(
    canRoll && game && game.match_length > 1 && !game.is_crawford && !game.cube_block_reason &&
    (!game.cube_owner || game.cube_owner === game.current_turn),
  );
  useEffect(() => {
    if (!canOfferDouble && !isBusy) setConfirmingDouble(false);
  }, [canOfferDouble, isBusy]);
  const activePlayer = watching ? entry!.player
    : (cubeDecision?.player ?? reviewedEntry?.player ?? game?.winner ?? game?.current_turn);
  const deferResignation = game?.resignation_offer &&
    (awaitingReviewAck || hasBetterPostMove || historyFlight || reportOpen);
  useEffect(() => {
    if (!canRoll) return;
    const rollOnSpace = (event: KeyboardEvent) => {
      if (
        event.code !== "Space" ||
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        document.querySelector("dialog[open]") ||
        (event.target !== document.body && event.target !== document.documentElement)
      )
        return;
      event.preventDefault();
      void handleRollDice();
    };
    window.addEventListener("keydown", rollOnSpace);
    return () => window.removeEventListener("keydown", rollOnSpace);
  });

  const canSubmit = canAct && legalReady && (isDraftComplete || isForcedPassTurn);
  const canUndo =
    canTap && (!flight || flight.reverse === true) && Boolean(draftSteps.length || selectedSource);
  const canHint =
    canAct && legalReady && !isDraftComplete && !isForcedPassTurn && game?.mode === "VS_COMPUTER";
  const returnToSetup = () => {
    setArchived(null);
    setOpenRollout(null);
    setPraise(null);
    setLearning(null);
    setGameMenu(null);
    setReportOpen(false);
    setGame(null);
    setReviewScope(null);
    setReplay(null);
    setPostMoveFeedback(null);
    setAnalysis(null);
    setAnalysisError(null);
    setAwaitingReviewAck(false);
    resetMoveBuilder();
    resetOnlineSession();
    setError(null);
  };
  const leave = () => {
    if (isBusy || (game && !game.winner && !window.confirm("Leave this match and return to setup?"))) return;
    if (game && !game.offline) savedMatch.forget(game.game_id);
    returnToSetup();
  };
  const saveAndLeave = () => {
    if (pendingMoves.length &&
      !window.confirm("Leave with this roll? Unfinished moves will be undone.")) return;
    returnToSetup();
  };
  const seat = onlinePlayerColor && game?.players?.[onlinePlayerColor];
  useEffect(() => {
    // A session can expire mid-match or be signed out from another tab.
    // Keep the saved seat so its owner can sign in again and resume.
    if (!isBusy && seat && !game?.winner && seat.id !== social.user?.id) {
      returnToSetup();
      setError(`Sign in as @${seat.username} under Friends to resume this match.`);
    }
  }, [seat, game?.winner, social.user?.id, isBusy]);
  const cancelWaiting = async () => {
    if (!challenged) return leave();
    setIsBusy(true);
    try {
      await onlineRequest(`/lobbies/${onlineLobbyCode}/invite`, { method: "DELETE" });
      resetOnlineSession();
      setError(null);
    } catch (e) {
      // If acceptance won the race, polling will take us into the match.
      if ((e as { status?: number }).status === 404) resetOnlineSession();
      else setError(e instanceof Error ? e.message : "Couldn’t cancel the challenge.");
    } finally {
      setIsBusy(false);
    }
  };
  const closeReview = () => {
    setOpenRollout(null);
    cubeReview.select(null);
    if (reviewScope) {
      setReviewScope(null);
      setPostMoveFeedback(null);
    }
    setAwaitingReviewAck(false);
    setMistakeCardDismissed(true);
    setReplay(null);
    setArrowsVisible(true);
    setError(null);
  };
  const playStep = (move: SingleCheckerMovePayload, dragged = false) => {
    if (!canTap || !game || !effectiveDiceOrder) return;
    if (!queueNextMove(move, dragged) || !canSwapDiceOrder) return;
    const source: SourceSelection = move.from_bar
      ? { kind: "bar" }
      : { kind: "point", point: move.from_point! };
    if (
      !sameMove(move, computeAutoMoveFromSource(game.current_turn, source, effectiveDiceOrder[0]))
    ) {
      setDiceOrder([effectiveDiceOrder[1], effectiveDiceOrder[0]]);
    }
  };
  const playerName = (color: PlayerColor) => {
    if (game?.mode === "VS_COMPUTER") return color === "WHITE" ? "You" : "Computer";
    if (isOnlineGame) {
      if (color === onlinePlayerColor) return "You";
      const player = game?.players?.[color];
      return player ? "@" + player.username : "Opponent";
    }
    return color === "WHITE" ? "White" : "Black";
  };
  const reviewPlayer = game?.mode === "VS_COMPUTER" ? "WHITE" : isOnlineGame ? onlinePlayerColor : null;
  const { tracker, review, saveStatus } = useFinishedReview(
    API_BASE_URL, apiRequest, social.user?.id, game, reviewPlayer, archived,
  );
  const openSavedGame = (record: HistoryRecord) => {
    if (game || isBusy || !record.game.winner) return;
    openedResult.current = record.game.game_id;
    resetOnlineSession();
    if (record.game.mode === "ONLINE_MULTIPLAYER") setOnlinePlayerColor(record.color);
    setArchived(record);
    setError(null);
    setGame(record.game);
  };
  useEffect(() => {
    if (!game?.winner || !reviewPlayer || watching || openedResult.current === game.game_id) return;
    const id = social.user?.id;
    if (isOnlineGame && game.players?.[reviewPlayer]?.id !== id) return;
    recordLearningMatch(game, reviewPlayer, id);
    if (cubeReview.report?.next_offset === null && !cubeReview.failed)
      recordCubeReview(game.game_id, cubeReview.decisions, reviewPlayer, id);
  }, [completedId, watching, reviewPlayer, cubeReview.report, cubeReview.failed, social.user?.id]);
  const lastResignation = game?.resignations?.at(-1);
  const cubeReviewButton = game?.winner && !game.offline && game.match_length > 1 ? (
    <CubeReviewButton review={cubeReview} player={reviewPlayer} open={reviewCube} />
  ) : null;
  const renderLuck = (index: number, label?: ReactNode) => {
    const turn = game?.move_history[index];
    if (!game || !turn || game.offline) return null;
    return (
      <LuckAnalysis
        key={index}
        turn={index + 1}
        player={playerName(turn.player)}
        dice={turn.dice_roll}
        chances={luck && luck !== "failed" ? luck.turns[index] : undefined}
        basis={luck && luck !== "failed" ? luck.basis : undefined}
        path={`/games/${game.game_id}/luck/${index}`}
        request={apiRequest}
      >
        {label}
      </LuckAnalysis>
    );
  };

  const learningDialog = learning && (
    <LearningCenter key={social.user?.id ?? "guest"} apiBase={game?.offline || disconnected ? null : API_BASE_URL} start={learning}
      userId={social.user?.id} onClose={() => {
        if (blindReview) setAnswerShown(true);
        setLearning(null);
      }} />
  );
  const settingsDialog = settingsOpen && (
    <TableSettings value={preferences} close={() => setSettingsOpen(false)}
      change={value => { setPreferences(value); savePreferences(value); }} />
  );
  const recap = game && game.match_length > 1 && game.game_results?.length
    ? <GameRecap games={game.game_results} name={playerName} /> : null;
  const retryIndex = reviewMistakes.reduce<number | null>((worst, i) =>
    worst === null || (game?.move_history[i].analysis_result?.equity_loss ?? 0) >
      (game?.move_history[worst].analysis_result?.equity_loss ?? 0) ? i : worst, null);
  const riskBody = game && currentDice && game.mode === "VS_COMPUTER" &&
    preferences.risk && !isTurnLocked && !hasBetterPostMove && pendingMoves.length > 0 &&
    !wasAutoPlayedRef.current && interactionBoard?.borne_off_counts.WHITE !== 15 ? JSON.stringify({
        board_state: game.board_state, player: game.current_turn, dice_roll: currentDice, moves: pendingMoves,
      }) : "";
  const risk = useRiskPreview({ body: riskBody, request: apiRequest, complete: isDraftComplete,
    offlineBoard: game?.offline ? interactionBoard : null });
  const savedSeat = useMemo(() => game && !game.winner && !game.offline &&
    savedMatch.load()?.gameId === game.game_id, [game?.game_id, game?.winner, game?.offline]);
  const canSave = isRated || (game?.offline ? !saveFailed : !!savedSeat);
  return (
    <main className={game ? "page playing" : "page"}>
      {!game && learningDialog}
      {!game && settingsDialog}
      <header className="mast">
        <div className="brand">
          <svg viewBox="0 0 36 36" width="36" height="36" aria-hidden>
            <rect x="1" y="1" width="34" height="34" rx="8" fill="#e6bd79" />
            <path d="M6 6h7L9.5 26zM15 30h7l-3.5-20zM24 6h7l-3.5 20z" fill="#123531" />
          </svg>
          Tolleh <span>Backgammon</span>
        </div>
        <div className="row">
          <button className="quiet settings-trigger" aria-label="Table settings" title="Table settings"
            onClick={() => setSettingsOpen(true)}>
            <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" strokeWidth="1.8"
              fill="none" strokeLinecap="round" aria-hidden>
              <path d="M3 6h3m6 0h9M3 18h9m6 0h3"/><circle cx="9" cy="6" r="3"/><circle cx="15" cy="18" r="3"/>
            </svg>
          </button>
          <button className="quiet" onClick={() => guide.current?.showModal()}>
            How to play
          </button>
          {game && (
            <button className="quiet" disabled={isBusy} onClick={canSave && !game.winner ? saveAndLeave : leave}>
              {canSave && !game.winner ? "Save & leave" : "New game"}
            </button>
          )}
        </div>
      </header>
      <dialog className="paper guide" ref={guide} aria-labelledby="rules">
        <form method="dialog">
          <button aria-label="Close rules">×</button>
        </form>
        <h1 id="rules">How to play</h1>
        {!game && <button className="primary" onClick={() => {
          guide.current?.close();
          setLearning("tutorial");
        }}>Try the interactive tutorial</button>}
        <p>
          <b>Race home.</b> Get all 15 checkers off the board first. White moves from point 24
          toward 1, Black from 1 toward 24.
        </p>
        <p>
          <b>Count pips.</b> The numbers in the right-hand trays show how far each side has left
          to move. Lower means closer to home. A checker on the bar counts as 25 pips.
        </p>
        <p>
          <b>Use the dice.</b> The higher opening roll starts and uses both dice. Tap a highlighted
          checker for the active die, drag it to a lit point, or choose a move from the list. Tap
          the dice to swap them before moving. Doubles give four moves.
        </p>
        <p>
          <b>Protect your checkers.</b> Two or more on one point block your opponent. Land on a lone
          opposing checker to send it to the bar. Checkers on the bar must re-enter first.
        </p>
        <p>
          <b>Bear off.</b> Once all your checkers reach your last six points, move them off. A
          bigger die can take off your farthest checker.
        </p>
        <p>
          <b>Double before rolling.</b> In longer matches, either player can offer the centered
          cube. Take to double the stakes and own the next redouble, or pass to give up the game
          at its current value. A gammon scores twice the stakes and a backgammon scores three times.
        </p>
        <p>
          <b>Crawford game.</b> The first time a player is one point from winning the match,
          the cube is locked for one game. You can’t double if a single win already wins you the match.
        </p>
        <p>
          <b>Resign a game.</b> On your turn, open Menu and choose Resign game. A single gives
          your opponent the cube value. A double (gammon) gives twice that if you haven’t borne
          off a checker and a single wouldn’t end the match. If your opponent declines, play continues.
          When the computer offers to resign, accept to collect the points or decline to play on.
        </p>
        <p>
          <b>Play offline.</b> Open Tolleh while connected and wait for “Available offline.”
          Choose Computer or Local and turn on Play offline before starting. Finish your turn
          to save your moves. You can resume on this device with the same dice.
        </p>
        <p>
          <b>Review a finished match.</b> Go to Game history in the lobby to reopen the
          latest 20 matches saved in this browser. After a server match, rollouts compare
          up to five decisions while you play again. Choose a turn in Rollout analysis
          or use All turns to request a deeper comparison. Check back within seven days.
        </p>
        <p>
          <b>Review the cube.</b> After a server match, choose Cube decisions to see missed doubles,
          takes and passes on the board before the roll. Use the list to see every opportunity.
        </p>
        <p>
          <b>Check the dice.</b> Open the Dice report to compare rolls. Offline games roll on
          your device. In server matches, select a completed turn
          to see its odds. After the match, your device checks the rolls against the starting
          commitment. Choose Luck while reviewing a position for the same odds.
        </p>
        <form method="dialog">
          <button className="primary">Got it</button>
        </form>
      </dialog>
      {!game ? (
        <StartGameOverlay
          history={<GameHistory key={social.user?.id ?? "guest"} tracker={tracker}
            disabled={isBusy || (!disconnected && social.loading)} openGame={openSavedGame} />}
          onLearn={() => setLearning("home")}
          onDaily={() => setLearning("daily")}
          social={social}
          challenged={challenged}
          onInvite={handleCreateOnlineLobby}
          onAcceptInvite={handleJoinOnlineLobby}
          error={error}
          onResume={resume ? handleResume : undefined}
          disconnected={disconnected}
          offlineReady={offlineReady}
          onResumeOffline={offlineResume ? handleResumeOffline : undefined}
          clearError={() => setError(null)}
          waitingCode={isWaitingForOnlineOpponent ? onlineLobbyCode : null}
          onCancel={cancelWaiting}
          isBusy={isBusy}
          matchLength={matchLength}
          setMatchLength={setMatchLength}
          computerDifficulty={computerDifficulty}
          setComputerDifficulty={(level) => {
            setComputerDifficulty(level);
            saveDifficulty(level);
          }}
          joinCodeInput={joinCodeInput}
          setJoinCodeInput={setJoinCodeInput}
          onPlayComputer={(offline) => handleCreateGame("VS_COMPUTER", offline)}
          onPlayLocal={(offline) => handleCreateGame("LOCAL", offline)}
          onCreateOnline={handleCreateOnlineLobby}
          onJoinOnline={handleJoinOnlineLobby}
          stats={gameStats}
          onResetStats={handleResetStats}
        />
      ) : (
        <div className="match">
          {game.offline && saveFailed && (
            <p role="alert">Saving stopped. Check storage or other open tabs. New moves will be lost if you leave.</p>
          )}
          <div className="scoreline">
            {(["WHITE", "BLACK"] as const).map((color) => (
              <div key={color} className={activePlayer === color ? "on-turn" : ""}>
                <i className={color} style={{ background: pieces[preferences.pieces][color] }} />
                <span>
                  {playerName(color)}
                  {isRated && <small className="player-elo">
                    {game.rating_result?.[color].after ?? game.players?.[color]?.rating} Elo
                  </small>}
                </span>
                {(!reviewedEntry || reviewedEntry.score_before) &&
                  <b>{(reviewedEntry?.score_before ?? (cubeDecision ?? game).score)[color]}</b>}
                <small>{pipCounts?.[color]} {pipCounts?.[color] === 1 ? "pip" : "pips"}</small>
              </div>
            ))}
            <span>
              {cubeDecision ? (
                <>Game {cubeDecision.game_number} · Cube ×{cubeDecision.cube_value} · Before the roll</>
              ) : reviewedEntry ? (
                <>Before turn {reviewTurnNumber} · {playerName(reviewedEntry.player)}</>
              ) : (
                <>
                  First to {game.match_length}
                  {game.match_length > 1 && (game.is_crawford
                    ? " · Crawford · No doubling"
                    : ` · Cube ×${game.cube_value} · ${game.cube_owner ? playerName(game.cube_owner) : "Centered"}`)}
                </>
              )}
            </span>
            <span className="mode-name">
              {game.offline && "Offline · "}
              {game.mode === "VS_COMPUTER"
                ? game.computer_difficulty?.toLowerCase()
                : isRated ? "Rated online" : isOnlineGame
                  ? onlineLobbyCode ? `Online · ${onlineLobbyCode}` : "Online"
                  : "Local"}
            </span>
            <button className="dice-summary" onClick={() => setReportOpen(true)}>
              {dice.status === "failed" ? "Verification failed" : "Dice report"}
            </button>
          </div>
          <div className="table">
            <div className="board-shell">
              {learningDialog}
              {settingsDialog}
              {gameBreak && !watching && !reviewedEntry && (
                <GameBreak result={gameBreak} name={playerName} crawford={game.is_crawford}
                  next={() => setSeenResult(resultKey)} />
              )}
              {!game.winner && !deferResignation && !gameBreak && !reviewedEntry && (
                <GameMenu
                  key={game.game_id}
                  game={game}
                  screen={gameMenu}
                  canResign={canAct}
                  waiting={!!game.resignation_offer && isOnlineGame && isOnlineMyTurn}
                  draft={pendingMoves.length > 0}
                  busy={isBusy}
                  name={playerName}
                  onScreen={setGameMenu}
                  onLeave={canSave ? saveAndLeave : leave}
                  saved={canSave}
                  onSettings={() => { setGameMenu(null); setSettingsOpen(true); }}
                  onDecision={handleResignation}
                />
              )}
              {reportOpen && (
                <DiceReport
                  {...dice}
                  rolls={shouldHideNextRollDuringReview && game.current_dice_roll ? dice.rolls.slice(0, -1) : dice.rolls}
                  live={!!game.current_dice_roll && !shouldHideNextRollDuringReview}
                  names={{WHITE: playerName("WHITE"), BLACK: playerName("BLACK")}}
                  renderLuck={renderLuck}
                  onClose={() => setReportOpen(false)}
                  onReview={game.winner && !watching ? (index) => reviewTurn(index, "turns") : undefined}
                />
              )}
              <BackgammonPixiBoard
                settings={preferences}
                notice={<>
                  {risk && <div className="rail-risk">{risk}</div>}
                  {praise && !reviewedEntry && !gameBreak && !game.winner &&
                    <div className="board-praise" role="status"><strong>Good move!</strong> {praise}</div>}
                </>}
                onDiceReport={() => setReportOpen(true)}
                board={rendererBoard}
                pipCounts={pipCounts}
                canSwapDice={canAct && canSwapDiceOrder}
                canRoll={canRoll}
                canSubmit={canSubmit}
                canUndo={canUndo}
                cube={cubeDecision ? (
                  <CubeRail value={cubeDecision.cube_value} owner={cubeDecision.cube_owner && playerName(cubeDecision.cube_owner)} />
                ) : game.match_length > 1 && !reviewedEntry && !game.winner && (
                  <DoublingCube
                    key={game.game_id}
                    game={game}
                    name={playerName}
                    canOffer={canOfferDouble}
                    confirming={confirmingDouble && !game.cube_offered_by}
                    incoming={cubeOfferedToMe && !watching && !awaitingReviewAck}
                    busy={isBusy}
                    error={error}
                    onConfirm={setConfirmingDouble}
                    onOffer={handleOfferDouble}
                    onRespond={handleRespondDouble}
                  />
                )}
                canAnalyze={canHint}
                submitLabel={isForcedPassTurn ? "PASS" : "DONE"}
                bestArrows={
                  hasBetterPostMove && !mistakeCardDismissed
                    ? (postMoveFeedback?.best_move ?? null)
                    : reviewedEntry ? null : hint
                }
                arrowsVisible={!blindReview && !cubeDecision && arrowsVisible && !(reviewedEntry && replay)}
                flight={flight}
                fastForward={fastForward}
                onLand={landChecker}
                rolling={rolling}
                rollId={
                  game.current_dice_roll && !historyFlight && !paused
                    ? `${game.game_id}/${dice.rolls.length}`
                    : null
                }
                flipBoard={isOnlineGame && onlinePlayerColor === "BLACK"}
                isOpeningRoll={Boolean(
                  game && !reviewedEntry &&
                  game.current_dice_roll &&
                  dice.rolls.at(-1)?.opening &&
                  pendingMoves.length === 0 &&
                  game.current_dice_roll.die_1 !== game.current_dice_roll.die_2,
                )}
                reviewTurnNumber={reviewTurnNumber}
                reviewGameNumber={cubeDecision?.game_number}
                scoreWhite={(cubeDecision ?? game).score.WHITE}
                scoreBlack={(cubeDecision ?? game).score.BLACK}
                matchLength={game?.match_length}
                joinCode={
                  game?.mode === "ONLINE_MULTIPLAYER" && onlineLobbyCode ? onlineLobbyCode : null
                }
                draggableMoves={canAct && legalReady && !isDraftComplete ? allowedNextMoves : null}
                mover={cubeDecision?.player ?? reviewedEntry?.player ?? game.current_turn}
                onDropMove={(move) => playStep(move, true)}
                onPointClick={(pointNumber) => {
                  if (!canTap || !legalReady || isDraftComplete) return;
                  if (selectedSource) {
                    addDestinationPoint(pointNumber);
                    return;
                  }
                  selectPointAsSource(pointNumber);
                }}
                onBarClick={() => {
                  if (!canTap || !legalReady || isDraftComplete) return;
                  if (selectedSource?.kind === "bar") {
                    setSelectedSource(null);
                    return;
                  }
                  selectBarAsSource();
                }}
                onBearOffClick={() => {
                  if (canTap && selectedSource) addDestinationBorneOff();
                }}
                onSwapDice={handleSwapDiceOrder}
                onAction={(action) => {
                  if (action === "roll") {
                    void handleRollDice();
                    return;
                  }
                  if (action === "done" || action === "pass") {
                    void handleSubmitMove();
                    return;
                  }
                  if (action === "undo") {
                    handleUndoDraftMove();
                    return;
                  }
                  if (action === "menu") {
                    if (reviewedEntry || cubeDecision) closeReview();
                    else if (game.winner || game.resignation_offer) leave();
                    else if (!isBusy) setGameMenu("menu");
                  }
                  if (action === "hint" && canHint)
                    analysis ? setAnalysis(null) : void handleAnalyzePosition();
                }}
              />
              {cubeDecision ? (
                <CubeReviewPanel
                  review={cubeReview} player={reviewPlayer} name={playerName}
                  close={closeReview} length={game.match_length}
                  onTurn={(index) => reviewTurn(index, "turns")}
                />
              ) : reviewedEntry || (postMoveFeedback && !mistakeCardDismissed && !game.winner) ? (
                <MistakeCard
                  key={reviewedEntry ? selectedHistoryIndex : "live"}
                  feedback={postMoveFeedback}
                  inPlay={!game.winner}
                  onReveal={blindReview ? () => setAnswerShown(true) : undefined}
                  onRetry={reviewedEntry && reviewedEntry.move_played.moves.length &&
                    (game.winner || game.mode === "VS_COMPUTER")
                    ? () => { setReplay(null); setLearning(reviewedEntry); } : undefined}
                  turnPicker={
                    reviewedEntry && reviewScope && selectedHistoryIndex !== null ? (
                      <>
                        <ReviewTurnPicker
                          turns={game.move_history}
                          mistakes={reviewMistakes}
                          index={selectedHistoryIndex}
                          scope={reviewScope}
                          onSelect={reviewTurn}
                          onCube={reviewCube}
                          cubeLabels={cubeReview.decisions.map((d) => cubeLabel(d, playerName(d.player)))}
                        />
                        {game.winner && renderLuck(selectedHistoryIndex)}
                        {review && <RolloutButton review={review} turn={reviewedEntry} index={selectedHistoryIndex}
                          name={playerName(reviewedEntry.player)} autoOpen={openRollout === selectedHistoryIndex}
                          replay={move => startReplay(move, reviewedEntry)} />}
                      </>
                    ) : null
                  }
                  formatMove={(m) => turnMoveToLabel(m as TurnMoveResponse)}
                  onDismiss={closeReview}
                  onReplayBest={
                    hasBetterPostMove && postMoveFeedback?.best_move
                      ? () => startReplay(postMoveFeedback.best_move as TurnMoveResponse, reviewedEntry ?? selectedHistoryEntry)
                      : undefined
                  }
                  onReplayYour={
                    reviewedEntry
                      ? reviewedEntry.move_played.moves.length
                        ? () => startReplay(reviewedEntry.move_played, reviewedEntry)
                        : undefined
                      : postMoveFeedback?.your_move
                        ? () => startReplay(postMoveFeedback.your_move)
                        : undefined
                  }
                  onContinue={closeReview}
                  arrowsVisible={!blindReview && arrowsVisible}
                  onToggleArrows={hasBetterPostMove ? () => setArrowsVisible((v) => !v) : undefined}
                />
              ) : null}
              {game?.winner && !watching && !reviewedEntry && !cubeDecision
                ? (() => {
                    const perf = perfFromMoveHistory(game.move_history ?? []);
                    return (
                      <GameOverBanner
                        onProgress={() => setLearning("progress")}
                        onPractice={retryIndex !== null ? () => setLearning(game.move_history[retryIndex]) : undefined}
                        recap={<>
                          {saveStatus === "failed"
                            ? <p role="alert">Couldn’t save this match. Check browser storage before leaving.</p>
                            : <small>{saveStatus === "saving" ? "Saving match…" : "Saved in Game history on this device"}</small>}
                          {review && <RolloutSummary review={review} game={game} select={index => {
                            reviewTurn(index, "turns");
                            setOpenRollout(index);
                          }} />}
                          {recap}
                        </>}
                        rematch={isOnlineGame && onlinePlayerId ? (
                          <>
                            <Rematch key={game.game_id} social={social} gameId={game.game_id} playerId={onlinePlayerId}
                              onJoin={handleJoinOnlineLobby} />
                            {error && <p role="alert">{error}</p>}
                          </>
                        ) : null}
                        winner={game.winner}
                        opponentName={onlinePlayerColor ? playerName(opponent(onlinePlayerColor)) : undefined}
                        ratingResult={game.rating_result}
                        resignation={lastResignation && lastResignation.game_number === game.opening_turns?.length
                          ? `${playerName(lastResignation.player)} resigned a ${lastResignation.multiplier === 1 ? "single" : "gammon"} · ${playerName(game.winner)} +${lastResignation.points}`
                          : undefined}
                        localPlayerColor={
                          game.mode === "ONLINE_MULTIPLAYER"
                            ? onlinePlayerColor
                            : game.mode === "VS_COMPUTER"
                              ? "WHITE"
                              : null
                        }
                        scoreWhite={game.score?.WHITE ?? 0}
                        scoreBlack={game.score?.BLACK ?? 0}
                        matchLength={game.match_length ?? 1}
                        pipWhite={pipCounts?.WHITE ?? 0}
                        pipBlack={pipCounts?.BLACK ?? 0}
                        perfWhite={perf.white}
                        perfBlack={perf.black}
                        cubeReview={cubeReviewButton}
                        difficulty={game.mode === "VS_COMPUTER" ? game.computer_difficulty ?? "BEGINNER" : null}
                        ratingNote={game.offline ? "Offline estimates use the basic evaluator." : missingGradesId && (
                          gradeStatus === "loading" ? "Analyzing earlier computer turns…" :
                          gradeStatus === "partial" ? "Older turns without a saved match score are excluded." :
                          <>Some computer turns are missing. <button onClick={() => setGradeRetry((n) => n + 1)}>Retry</button></>
                        )}
                        luck={game.offline ? null : game.move_history.length > 0 ? (
                          <MatchLuck
                            openings={game.opening_turns}
                            analysis={luck}
                            hasResignations={!!game.resignations?.length}
                            history={game.move_history}
                            first={onlinePlayerColor ?? "WHITE"}
                            names={{WHITE: playerName("WHITE"), BLACK: playerName("BLACK")}}
                            winner={game.winner}
                            onTurn={(index) => reviewTurn(index, "turns")}
                            onRetry={() => setLuckRetry((n) => n + 1)}
                          />
                        ) : <p>No checker turns to rate.</p>}
                        mistakeCount={reviewMistakes.length}
                        diceStatus={dice.status}
                        onDiceReport={() => setReportOpen(true)}
                        onReview={
                          game.move_history.length
                            ? () => reviewTurn(reviewMistakes[0] ?? 0, reviewMistakes.length ? "mistakes" : "turns")
                            : undefined
                        }
                        onContinue={leave}
                      />
                    );
                  })()
                : null}
            </div>
            <aside className="turn paper">
              <div aria-live="polite">
                <span className="eyebrow">
                  Turn {watching ? game.move_history.length : game.turn_number} ·{" "}
                  {activePlayer?.toLowerCase()}
                </span>
                <h2>
                  {watching
                    ? game.mode === "VS_COMPUTER"
                      ? "Computer moves"
                      : `${onlinePlayerColor ? playerName(opponent(onlinePlayerColor)) : "Opponent"} moves`
                    : game.winner
                      ? "Match over"
                      : hasBetterPostMove
                        ? "Move review"
                        : game.resignation_offer
                          ? "Resignation offered"
                          : game.cube_offered_by
                            ? "Double offered"
                          : isComputerTurnActive
                            ? "Computer’s turn"
                            : !isOnlineMyTurn
                              ? playerName(game.current_turn) + "’s turn"
                              : game.mode === "LOCAL"
                                ? playerName(game.current_turn) + "’s turn"
                                : "Your turn"}
                </h2>
              </div>
              {error && (
                <div role="alert">
                  {error}
                  {legalMoveHints.length > 0 && <p>{legalMoveHints.slice(0, 3).join(" · ")}</p>}
                  {computerStepFailed && <button onClick={computerStepRetry}>Retry</button>}
                </div>
              )}
              {watching && playingTurn ? (
                <div className="watching">
                  <div className="row dice">
                    {renderDie(playingTurn.dice_roll.die_1, "first")}
                    {renderDie(playingTurn.dice_roll.die_2, "second")}
                  </div>
                  <ol>
                    {playingTurn.moves.map((move, i) => (
                      <li key={i} aria-current={i === step ? "step" : undefined}>
                        <span>{i < step ? "✓" : i + 1}</span>
                        {moveToLabel(move)}
                      </li>
                    ))}
                  </ol>
                  <button onClick={finishPlayback}>Skip animation</button>
                </div>
              ) : hasBetterPostMove ? (
                <button className="primary" onClick={closeReview}>
                  {awaitingReviewAck ? "Continue" : "Back to play"}
                </button>
              ) : (
                !game.winner &&
                !game.resignation_offer &&
                !game.cube_offered_by && (
                  <>
                    {displayedDice && (
                      <div className="row dice">
                        {[displayedDice.die_1, displayedDice.die_2].map((value, i) => (
                          <span
                            key={i}
                            className={
                              !isDraftComplete && activeDieValue === value
                                ? "active-die"
                                : "rest-die"
                            }
                          >
                            {renderDie(value, String(i))}
                          </span>
                        ))}
                        {canAct && canSwapDiceOrder && (
                          <button onClick={handleSwapDiceOrder}>Swap dice</button>
                        )}
                        {isDouble && <span>{pendingMoves.length} of 4</span>}
                      </div>
                    )}
                    {isTurnLocked ? (
                      <p>
                        {isComputerTurnActive
                          ? "The computer is choosing a move…"
                          : "Waiting for your opponent…"}
                      </p>
                    ) : !currentDice ? (
                      <>
                        <RollButton rolling={rolling} disabled={!canRoll} onRoll={handleRollDice} />
                        {canOfferDouble && (
                          <button onClick={() => setConfirmingDouble(true)} aria-haspopup="dialog">
                            Offer {game.cube_value === 1 ? "double" : "redouble"} to {game.cube_value * 2}
                          </button>
                        )}
                      </>
                    ) : legalFailed ? (
                      <>
                        <p role="alert">Couldn’t load your moves. Your turn is safe.</p>
                        <button onClick={() => setRetry((n) => n + 1)}>Retry moves</button>
                      </>
                    ) : !legalReady ? (
                      <p>Finding legal moves…</p>
                    ) : (
                      <>
                        <div className="row draft-actions">
                          {!isForcedPassTurn && (canUndo || pendingMoves.length > 0) && (
                            <UndoButton disabled={!canUndo} onClick={handleUndoDraftMove} />
                          )}
                          {isDraftComplete || isForcedPassTurn ? (
                            <FinishTurnButton
                              pass={isForcedPassTurn}
                              busy={isBusy}
                              disabled={!canSubmit}
                              onClick={handleSubmitMove}
                            />
                          ) : game.mode === "VS_COMPUTER" && (
                            <button
                              disabled={!canHint}
                              onClick={() =>
                                analysis ? setAnalysis(null) : handleAnalyzePosition()
                              }
                            >
                              {isBusy ? "Thinking…" : analysis ? "Hide hint" : "Get hint"}
                            </button>
                          )}
                        </div>
                        {pendingMoves.length > 0 && (
                          <div className="draft">{pendingMoves.map(moveToLabel).join(" · ")}</div>
                        )}
                        {risk}
                        {!isDraftComplete && !isForcedPassTurn && (
                          <>
                            <p>
                              {barAllowedAsSource
                                ? allowedNextMoves.length === 1
                                  ? `Re-enter on point ${allowedNextMoves[0].to_point}. It’s the only legal entry.`
                                  : "Re-enter from the bar first."
                                : `Tap a highlighted ${game.current_turn.toLowerCase()} checker to move ${activeDieValue}, or drag it to choose a landing point.`}
                            </p>
                            {hint && (
                              <div className="hint">
                                <strong>
                                  {pendingMoves.length ? "Suggested finish" : "Suggested turn"}
                                </strong>
                                <div>{turnMoveToLabel(hint)}</div>
                                {hintReason && <small>{hintReason}</small>}
                                <button disabled={!canTap} onClick={() => playStep(hint.moves[0])}>
                                  Try {moveToLabel(hint.moves[0])}
                                </button>
                              </div>
                            )}
                            {analysisError && <p role="alert">{analysisError}</p>}
                          </>
                        )}
                        {!!allowedNextMoves.length && (
                          <div className="choices" role="group" aria-label="Legal moves">
                            {allowedNextMoves.map((move) => {
                              const target = move.to_point
                                ? interactionBoard?.points[move.to_point - 1]
                                : null;
                              const hit = target?.owner === opponent(game.current_turn);
                              return (
                                <button
                                  key={moveKey(move)}
                                  onClick={() => playStep(move)}
                                  disabled={!canTap}
                                >
                                  {moveToLabel(move)}
                                  {hit && <small> Hit</small>}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </>
                    )}
                  </>
                )
              )}
              {!isTurnLocked && !hasBetterPostMove && (
                <button className="resign-link" disabled={!canAct} onClick={() => setGameMenu("resign")}>
                  Resign game
                </button>
              )}
              {game.mode === "VS_COMPUTER" && (
                <label className="pause-review">
                  <input
                    type="checkbox"
                    checked={pauseReview}
                    disabled={isBusy}
                    onChange={(e) => {
                      setPauseReview(e.target.checked);
                      if (!e.target.checked && postMoveFeedback) closeReview();
                    }}
                  />
                  Pause to review mistakes
                </label>
              )}
              {latestTurn && !watching && (
                <div className="last">
                  <span className="eyebrow">Last play · {playerName(latestTurn.player)}</span>
                  <div>
                    {latestTurn.dice_roll.die_1}–{latestTurn.dice_roll.die_2} ·{" "}
                    {turnMoveToLabel(latestTurn)}
                  </div>
                  {entry &&
                    latestTurn.moves.length > 0 &&
                    !currentDice &&
                    !hasBetterPostMove &&
                    !game.winner &&
                    !game.resignation_offer &&
                    !game.cube_offered_by && (
                      <button
                        className="watch-again"
                        disabled={isBusy}
                        onClick={() =>
                          flight ? finishPlayback() : startReplay(entry.move_played, entry)
                        }
                      >
                        {flight ? "Stop replay" : "Replay last turn"}
                      </button>
                    )}
                </div>
              )}
            </aside>
          </div>
          {!game.winner && recap}
          {analysis && !reviewedEntry && (
            <details className="paper review">
              <summary>Compare moves from the start of this turn</summary>
              <p>{analysis.ranking_method}</p>
              {analysis.candidates.slice(0, 5).map((c, i) => (
                <p key={i}>
                  <b>{turnMoveToLabel(c.move)}</b> · {formatPercent(c.evaluation.win_probability)}{" "}
                  win · {c.equity.toFixed(3)} equity
                </p>
              ))}
            </details>
          )}
          {!!game.move_history.length && (
            <details className="paper review">
              <summary>
                Match review · {game.move_history.length}{" "}
                {game.move_history.length === 1 ? "turn" : "turns"} · {mistakeHistoryEntries.length}{" "}
                {game.match_length > 1 && "checker "}{mistakeHistoryEntries.length === 1 ? "mistake" : "mistakes"}
              </summary>
              {game.post_game_review && (
                <p>
                  Good moves {game.post_game_review.good_moves} · Slips{" "}
                  {game.post_game_review.inaccuracies} · Errors {game.post_game_review.errors} ·
                  Blunders {game.post_game_review.blunders} · Average loss{" "}
                  {game.post_game_review.average_equity_loss.toFixed(3)}
                </p>
              )}
              {cubeReviewButton}
              <MistakeHistory
                entries={mistakeHistoryEntries}
                selectedIndex={selectedHistoryIndex}
                onSelect={handleSelectMistake}
              />
              <h3>Move history</h3>
              <div className="log">
                {game.move_history.map((entry, i) => (
                  <button
                    key={entry.timestamp + i}
                    aria-pressed={selectedHistoryIndex === i}
                    onClick={() => reviewTurn(i, "turns")}
                  >
                    <b>
                      {i + 1}. {playerName(entry.player)}
                    </b>
                    <span>
                      {entry.dice_roll.die_1}–{entry.dice_roll.die_2} ·{" "}
                      {turnMoveToLabel(entry.move_played)}
                    </span>
                    <small>{entry.analysis_result?.classification}</small>
                  </button>
                ))}
              </div>
              {selectedHistoryEntry && (
                <p>
                  {formatHistoryTimestamp(selectedHistoryEntry.timestamp)} ·{" "}
                  {playerName(selectedHistoryEntry.player)} moved from{" "}
                  {computePipCount(selectedHistoryEntry.board_before, selectedHistoryEntry.player)}{" "}
                  to{" "}
                  {computePipCount(selectedHistoryEntry.board_after, selectedHistoryEntry.player)}{" "}
                  pips.
                  {selectedHistoryEntry.analysis_result && (
                    <>
                      {" "}
                      Best play {turnMoveToLabel(selectedHistoryEntry.analysis_result.best_move)} ·
                      Equity lost {selectedHistoryEntry.analysis_result.equity_loss.toFixed(3)}
                    </>
                  )}
                </p>
              )}
            </details>
          )}
        </div>
      )}
    </main>
  );
}
