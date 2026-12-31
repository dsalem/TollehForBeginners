"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { moveToLabel, type BoardState, type SingleCheckerMovePayload as Move, type TurnMoveResponse } from "../lib/boardAdapter";
import { planTurn } from "../lib/turnPlayback";
import { analyzeOffline } from "../lib/offlineMatch";
import { legalTurns } from "../lib/offlineRules";
import { cubeAction, type CubeDecision, type CubeAction } from "../lib/cubeReview";
import {
  checkerTrend, localDay, readProgress, recordLesson, skills, streak, summarize,
  type LearningStart, type Position, type Skill,
} from "../lib/learning";
import { clues, cubeLessons, dailyPuzzle, drill, lessons, nextMoves, practiceRoll, type Sequences } from "../lib/practice";
import MoveSequence from "./MoveSequence";
import css from "./LearningCenter.module.css";

type Props = { apiBase: string | null; start: LearningStart; userId?: string; onClose: () => void };
type View = LearningStart | { skill: Skill; index: number } | { cube: CubeDecision; length: number };
const topics = Object.keys(skills) as Skill[];
const color = (player: string) => player === "WHITE" ? "White" : "Black";

export default function LearningCenter({ start, userId, onClose, apiBase }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<View>(start);
  const [progress, setProgress] = useState(() => readProgress(userId));
  const [saveError, setSaveError] = useState(false);
  const day = localDay();
  const [step, setStep] = useState(progress.tutorial < lessons.length ? progress.tutorial : 0);
  const daily = dailyPuzzle(day);
  const retry = typeof view === "object" && "board_before" in view;
  const personalCube = typeof view === "object" && "cube" in view;
  const category = typeof view === "object" && "skill" in view ? view : null;
  const lesson = view === "tutorial" ? lessons[step] : null;
  const position = retry ? view : view === "daily" ? daily.position : lesson?.board ??
    (category && category.skill !== "cube" ? drill(category.skill, category.index) : null);
  const { scores, suggested } = summarize(progress.matches);
  const trend = checkerTrend(progress.matches);
  const completed = progress.solved.includes(String(day));
  const count = streak(progress.solved, day);
  const back = () => setView(retry || personalCube ? "progress" : category ? "practice" : "home");
  const launch = (skill: Skill) => setView({ skill, index: 0 });
  const fromGame = typeof start === "object";
  const title = retry ? "Try this turn again" : personalCube ? "Retry a cube decision" :
    view === "daily" ? "Daily puzzle" : lesson ? lesson.title : category ? skills[category.skill] :
    view === "progress" ? "My progress" : view === "practice" ? "Practice by skill" : "Learn & practice";

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    dialog.current?.scrollTo(0, 0);
  }, [view, step]);

  const mark = (id: number | "daily") => {
    if (!recordLesson(id, day, userId)) setSaveError(true);
    else setProgress(readProgress(userId));
  };
  const next = () => {
    if (fromGame) onClose();
    else if (lesson && step < lessons.length - 1) setStep(step + 1);
    else if (lesson) { setStep(0); back(); }
    else if (category) setView({ ...category, index: category.index + 1 });
    else back();
  };

  return (
    <dialog className={css.dialog} ref={dialog} aria-label={title} data-wide={!!position || personalCube || category?.skill === "cube"}
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <header className={css.head}>
        {view !== "home" && !fromGame && <button aria-label="Back" onClick={back}>‹</button>}
        <div>
          <small>{lesson ? `Lesson ${step + 1} of ${lessons.length}` : category ? `Practice · ${category.index + 1}` : "Tolleh"}</small>
          <h2>{title}</h2>
        </div>
        <button onClick={onClose}>{fromGame ? "Back to review" : "Close"}</button>
      </header>
      {saveError && <p role="alert">Browser storage is unavailable. Progress won’t be saved.</p>}
      {view === "home" && (
        <div className={css.menu}>
          <button onClick={() => setView("daily")} className={css.daily}>
            <small>{new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}</small>
            <strong>Daily puzzle</strong>
            {completed ? "Solved today · Play again" : "Find the strongest play →"}
            {count > 0 && <small>{count} day streak</small>}
          </button>
          <button onClick={() => setView("tutorial")}>Interactive tutorial
            <small>{step ? `Continue at lesson ${step + 1}` : "Learn the rules in five turns"}</small></button>
          <button onClick={() => setView("practice")}>Practice by skill
            <small>From the opening roll to the final checker</small></button>
          <button onClick={() => setView("progress")}>My progress
            <small>{suggested ? `Try again · ${skills[suggested]}` : "Track your play and retry past mistakes"}</small></button>
        </div>
      )}
      {view === "practice" && (
        <div className={css.list}>
          {topics.map((skill) => <button key={skill} onClick={() => launch(skill)}>{skills[skill]} <span>›</span></button>)}
          <p>Practice as White. Switch topics whenever you like. Scores and ratings stay unchanged.</p>
        </div>
      )}
      {view === "progress" && (
        <div className={css.list}>
          {trend && <div className={css.note}>
            <strong>Checker accuracy · {trend.previous}% → {trend.latest}%</strong>
            <p>{trend.size === 1 ? "Previous match compared with your latest match." :
              `Previous ${trend.size} matches compared with your latest ${trend.size}.`}</p>
          </div>}
          <p>{progress.matches.length ? `Based on ${progress.matches.length} completed ${progress.matches.length === 1 ? "match" : "matches"} on this device. Accuracy counts good plays and correct or close cube decisions. Tap a skill to practice it.` :
            "Finish a computer or online match to see your accuracy and retry mistakes here. Progress stays on this device."}</p>
          {suggested && <button className={css.suggestion} onClick={() => launch(suggested)}>
            Practice {skills[suggested].toLowerCase()} · {scores[suggested].total - scores[suggested].good} missed <span>→</span>
          </button>}
          {topics.map((skill) => {
            const { good, total } = scores[skill];
            const rate = total ? Math.round(good / total * 100) : 0;
            return <button key={skill} onClick={() => launch(skill)}>
              {skills[skill]} <span>{total ? good + "/" + total + " · " + rate + "%" : "Practice ›"}</span>
              {total > 0 && <progress value={good} max={total} aria-label={skills[skill]} />}
            </button>;
          })}
          <p>{progress.solved.length} daily {progress.solved.length === 1 ? "puzzle" : "puzzles"} solved · {count} day streak · {progress.tutorial}/{lessons.length} lessons</p>
          {progress.matches.some((m) => m.mistakes.length || m.cubes.length) && <h3>Retry your mistakes</h3>}
          {progress.matches.map((m, i) => (m.mistakes.length || m.cubes.length) ? (
            <details key={m.id} open={i === 0}>
              <summary>{i === 0 ? "Latest match" : i + " match" + (i === 1 ? "" : "es") + " ago"} · First to {m.length}</summary>
              {m.mistakes.map(({ position, skill, turn }) => (
                <button key={turn} onClick={() => setView(position)}>
                  Turn {turn} · {skills[skill]} <span>{position.dice_roll.die_1}–{position.dice_roll.die_2} ›</span>
                </button>
              ))}
              {m.cubes.map((cube, j) => <button key={j} onClick={() => setView({ cube, length: m.length })}>
                Game {cube.game_number} · Cube decision <span>×{cube.cube_value} ›</span>
              </button>)}
            </details>
          ) : null)}
        </div>
      )}
      {(category?.skill === "cube" || personalCube) && <CubeExercise
        key={category?.index} index={category?.index ?? 0} personal={personalCube ? view : null} next={next} />}
      {position && <Exercise key={view === "daily" ? day : lesson ? step : category?.index ?? title} position={position}
        lesson={lesson} daily={view === "daily"}
        hint={view === "daily" ? daily.clue : category && category.skill !== "cube" ? clues[category.skill] : undefined}
        apiBase={apiBase} next={next} finish={() => lesson ? mark(step + 1) : view === "daily" && mark("daily")}
        nextText={category ? "Next position" : lesson && step < lessons.length - 1 ? "Next lesson" : "Continue"} />}
    </dialog>
  );
}

function CubeExercise({ personal, index, next }: {
  personal: { cube: CubeDecision; length: number } | null; index: number; next: () => void;
}) {
  const [choice, setChoice] = useState<number | null>(null);
  const quiz = cubeLessons[index % cubeLessons.length];
  const d = personal?.cube;
  const actions: CubeAction[] = d && ["take", "pass"].includes(d.action) ? ["take", "pass"] : ["roll", "double"];
  const options = d ? actions.map((a) => cubeAction(a, d.cube_value)) : quiz.options;
  const answer = d ? actions.indexOf(d.recommended) : quiz.answer;
  return <div className={css.stage}>
    <PracticeBoard board={d?.board_before ?? quiz.board.board_before} />
    <div className={css.panel}>
      <h3>{d ? `You play ${color(d.player)} · First to ${personal?.length}` : quiz.title}</h3>
      <p>{d ? `White ${d.score.WHITE} · Black ${d.score.BLACK} · Cube ×${d.cube_value}. ${actions[0] === "take" ? "Your opponent offers a double." : "It’s your turn before rolling."}` : quiz.prompt}</p>
      {options.map((name, i) => <button key={name} disabled={choice !== null} aria-pressed={choice === i} onClick={() => setChoice(i)}>{name}</button>)}
      {choice !== null && <>
        <div role="status" className={css.note}>
          <strong>{choice === answer ? "Correct!" : "Best choice · " + options[answer]}</strong>
          <p>{d ? `You originally chose ${cubeAction(d.action, d.cube_value).toLowerCase()}. ` +
            (d.alternative_chance != null && d.played_chance != null ?
              `The recommended play improves your estimated match chances from ${Math.round(d.played_chance * 100)}% to ${Math.round(d.alternative_chance * 100)}%.` :
              "The basic evaluator favors " + options[answer].toLowerCase() + ".") : quiz.why}</p>
        </div>
        <button className="primary" onClick={next}>{d ? "Continue" : "Next question"}</button>
      </>}
    </div>
  </div>;
}

type Grading = {
  classification: string;
  explanation?: { best_reasons: string[]; your_drawbacks: string[] } | null;
};
type Result = {
  analysis: { best_move: { move: TurnMoveResponse } | null; ranking_method: string };
  feedback: Grading | null;
};
async function analyze(api: string | null, pos: Position, signal: AbortSignal, moves?: Move[]): Promise<Result> {
  if (!api) return analyzeOffline(pos, moves);
  const response = await fetch(api + "/practice/position", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({
      board_state: pos.board_before, player: pos.player, dice_roll: pos.dice_roll,
      score: pos.score_before ?? undefined, match_length: pos.match_length, cube_value: pos.cube_value ?? undefined, moves,
    }),
  });
  if (!response.ok) throw Error();
  return response.json();
}

function Exercise({ position, lesson, daily, hint, next, nextText, finish, apiBase }: {
  position: Position; lesson: (typeof lessons)[number] | null; daily: boolean; hint?: string;
  next: () => void; nextText: string; finish: () => void; apiBase: string | null;
}) {
  const [draft, setDraft] = useState<Move[]>([]);
  const [data, setData] = useState<Result | null>(null);
  const [feedback, setFeedback] = useState<Grading | null>(null);
  const [attempt, setAttempt] = useState<Move[]>();
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const [show, setShow] = useState(false);
  const [clue, setClue] = useState(false);
  const [swapped, setSwapped] = useState(false);
  const [basic, setBasic] = useState(!apiBase);
  const { board_before, player, dice_roll } = position;
  // Let the player move immediately, even while the server ranks the plays.
  const sequences = useMemo<Sequences>(() => lesson ? [lesson.moves] :
    legalTurns(board_before, player, dice_roll).map(t => t.moves.map(m => [m.from_point, m.to_point])),
  [lesson, board_before, player, dice_roll]);
  const done = useRef(finish);
  done.current = finish;
  useEffect(() => {
    if (lesson) return;
    const controller = new AbortController();
    const server = basic ? null : apiBase;
    const timeout = server ? window.setTimeout(() => {
      controller.abort();
      setBasic(true);
    }, 8000) : undefined;
    setError(false);
    void analyze(server, position, controller.signal, attempt).then((res) => {
      if (controller.signal.aborted) return;
      setData(res);
      setFeedback(res.feedback);
      if (res.feedback?.classification === "GOOD") done.current();
    }).catch(() => {
      if (controller.signal.aborted) return;
      if (server) setBasic(true);
      else setError(true);
    }).finally(() => window.clearTimeout(timeout));
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [apiBase, basic, position, lesson, attempt, reload]);

  const moves = nextMoves(sequences, draft);
  const complete = !!draft.length && !moves.length;
  const best = data?.analysis.best_move?.move.moves ?? [];
  const visible = show ? best : draft;
  const board = planTurn(board_before, { player, moves: visible }).at(-1)?.after ?? board_before;
  const passed = feedback?.classification === "GOOD" || (!!lesson && complete);
  const checking = !!attempt && !feedback;
  const locked = checking || show || !!feedback || passed;
  const roll = practiceRoll(position, visible, locked ? [] : moves, swapped);
  const add = (move: Move) => {
    setDraft([...draft, move]);
    if (lesson && draft.length + 1 === lesson.moves.length) finish();
  };
  function reset() {
    setSwapped(false);
    setShow(false);
    setDraft([]);
    setAttempt(undefined);
    setFeedback(null);
  }

  return <div className={css.stage}>
    <PracticeBoard board={board} turn={{ ...roll, play: add, swap: () => setSwapped(!swapped) }} />
    <div className={css.panel}>
      <h3>{color(player)} · {roll.dice.join("–")}{dice_roll.die_1 === dice_roll.die_2 ? " · Doubles" : ""}</h3>
      {(position.match_length ?? 1) > 1 && position.score_before &&
        <small>White {position.score_before.WHITE} · Black {position.score_before.BLACK} · First to {position.match_length} · Cube ×{position.cube_value}</small>}
      {lesson && !passed && <p>{lesson.task}</p>}
      {error ? <div role="alert"><p>Couldn’t load the analysis. Your match is unchanged.</p>
        <button onClick={() => setReload(reload + 1)}>Retry</button></div> :
        !sequences.length ? <p>No legal play on this roll.</p> : <>
        {visible.length > 0 && <b className={css.play} role="status">
          {show ? "Recommended · " : ""}<MoveSequence turn={{ moves: visible }} />
        </b>}
        {!locked && !complete && <>
          <p>Tap a highlighted checker to play {roll.active}{roll.canSwap ? " if possible. Tap the dice to swap or drag a checker to choose its destination." : "."}</p>
          <details className={css.options}>
            <summary>Legal moves</summary>
            <div className={css.choices}>
              {moves.map((m) => <button key={moveToLabel(m)} onClick={() => add(m)}>{moveToLabel(m)}</button>)}
            </div>
          </details>
        </>}
        {complete && !lesson && !show && !feedback &&
          <button className="primary" disabled={checking} onClick={() => setAttempt(draft)}>{checking ? "Checking…" : "Check my play"}</button>}
        {passed || show || feedback ? <div className={css.note} role="status">
          <strong>{show ? "One good way to play" : passed ? "Well played!" : "Another move works better"}</strong>
          <p>{lesson?.why ?? (passed || show ? feedback?.explanation?.best_reasons[0] : feedback?.explanation?.your_drawbacks[0]) ??
            (passed ? "You found a strong play for this roll." : show ? "Try it again from the original position." : "Try a different combination of moves.")}</p>
        </div> : null}
        {clue && !show && !passed && (hint || best.length > 0) && <p className={css.note}>{hint ?? (
          best[0].from_bar ? "Start by returning from the bar." : best[0].to_borne_off ? "Try taking a checker off." :
          `Consider moving a checker from point ${best[0].from_point}.`)}</p>}
        {!passed && !checking && <div className={css.controls}>
          {show || feedback ? <button onClick={reset}>Try again</button> :
            draft.length > 0 && <button onClick={() => setDraft(draft.slice(0, -1))}>Undo</button>}
          {!lesson && !show && <>
            <button disabled={!hint && !best.length} onClick={() => setClue(!clue)}>{clue ? "Hide clue" : "Clue"}</button>
            {(!daily || feedback) && <button disabled={!best.length} onClick={() => setShow(true)}>Show answer</button>}
          </>}
        </div>}
        {(show || passed) && <button className="primary" onClick={next}>{nextText}</button>}
        {data && (basic || !apiBase || data.analysis.ranking_method.includes("fallback")) && <small>Basic evaluator estimate</small>}
      </>}
    </div>
  </div>;
}

function PracticeBoard({ board, turn }: {
  board: BoardState;
  turn?: ReturnType<typeof practiceRoll> & { swap: () => void; play: (move: Move) => void };
}) {
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean }>();
  const [source, setSource] = useState<number | null>();
  const targets = turn?.moves.filter(m => m.from_point === source) ?? [];
  const checker = (point: number | null) => {
    const move = turn?.tap(point);
    return {
      disabled: !move,
      "data-selected": point === source,
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (!move || !e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
        setSource(point);
      },
      onClick(e: React.MouseEvent) {
        // Pointer capture also sends the click to the source after a drag.
        if (e.detail && drag.current?.moved) return;
        if (move) turn?.play(move);
      },
    };
  };
  function movePointer(e: PointerEvent) {
    const start = drag.current;
    if (start?.id === e.pointerId && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) {
      start.moved = true;
    }
  }
  function drop(e: PointerEvent<HTMLDivElement>) {
    if (source === undefined || e.pointerId !== drag.current?.id) return;
    setSource(undefined);
    movePointer(e);
    if (!drag.current.moved) return;
    const to = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-point]");
    if (!to || !e.currentTarget.contains(to)) return;
    const move = targets.find(m => (m.to_point ?? "off").toString() === to.dataset.point);
    if (move) turn?.play(move);
  }
  const piles = (n: number) => {
    const p = board.points[n - 1];
    return <button key={n} {...checker(n)} data-point={n} data-bottom={n < 13} data-green={n % 2 === 0}
      aria-label={`Point ${n}, ${p.owner ? p.checker_count + " " + color(p.owner) : "empty"}`}
      data-target={targets.some(m => m.to_point === n)}>
      <b>{n}</b>
      {Array.from({ length: Math.min(5, p.checker_count) }, (_, i) =>
        <i key={i} data-side={p.owner}>{i === 4 && p.checker_count > 5 && p.checker_count}</i>)}
    </button>;
  };
  return <div className={css.table} onPointerMove={movePointer} onPointerUp={drop}
    onLostPointerCapture={() => setSource(undefined)}>
    <div className={css.board}>
      {Array.from({ length: 12 }, (_, i) => piles(i + 13))}
      <button className={css.bar} {...checker(null)}>
        {!!board.bar_counts.BLACK && <i data-side="BLACK">{board.bar_counts.BLACK}</i>}
        Bar
        {!!board.bar_counts.WHITE && <i data-side="WHITE">{board.bar_counts.WHITE}</i>}
      </button>
      {turn && <div className={css.dice}>
        <button aria-label={turn.canSwap ? "Swap dice" : "Dice"} onClick={turn.swap} disabled={!turn.canSwap}>
          {turn.dice.map((die, i) => <span key={i} data-active={die === turn.active}>{String.fromCodePoint(0x267f + die)}</span>)}
        </button>
      </div>}
      {Array.from({ length: 12 }, (_, i) => piles(12 - i))}
    </div>
    <div className={css.tray} data-point="off" data-target={targets.some(m => m.to_borne_off)}>
      <span>White · {board.borne_off_counts.WHITE} off</span>
      <span>Black · {board.borne_off_counts.BLACK} off</span>
    </div>
  </div>;
}
