import type { BoardState, DiceRoll, PlayerColor, TurnMoveResponse } from "./boardAdapter";
import type { ComputerDifficulty } from "./difficulty";
import type { User } from "./useSocial";
import type { DiceProof } from "./verifyDice";
import type { Resignation } from "../components/GameMenu";
import type { GameResult, HitRisk } from "./coaching";

export type GameMode = "LOCAL" | "VS_COMPUTER" | "ONLINE_MULTIPLAYER";
type ComputerTurnPhase = "IDLE" | "ROLLING" | "THINKING" | "MOVED";

type EvaluationResultResponse = {
  equity: number;
  win_probability: number;
};

type MoveCandidateResponse = {
  move: TurnMoveResponse;
  resulting_board: BoardState;
  evaluation: EvaluationResultResponse;
  equity: number;
};

export type MoveAnalysisResponse = {
  best_move: MoveCandidateResponse | null;
  candidates: MoveCandidateResponse[];
  ranking_method: string;
  rollout_used: boolean;
  rollout_candidates_scored: number;
  rollout_errors?: string[] | null;
  opening_book_applied: boolean;
};

export type LegalMovesResponse =
  | { moves: TurnMoveResponse[] }
  | {
      sequences: [number | null, number | null][][];
    };

type MoveQualityClass = "GOOD" | "INACCURACY" | "ERROR" | "BLUNDER";

type MoveExplanationResponse = {
  best_reasons: string[];
  your_drawbacks: string[];
};

export type PostMoveAnalysisResponse = {
  choice_count?: number | null;
  your_risk?: HitRisk | null;
  best_risk?: HitRisk | null;
  best_move: TurnMoveResponse;
  your_move: TurnMoveResponse;
  best_equity: number;
  your_equity: number;
  equity_loss: number;
  best_win_probability?: number;
  your_win_probability?: number;
  classification: MoveQualityClass;
  ranking_method: string;
  rollout_used: boolean;
  rollout_candidates_scored: number;
  rollout_errors?: string[] | null;
  opening_book_applied: boolean;
  explanation?: MoveExplanationResponse | null;
};

export type GameStateResponse = {
  game_id: string;
  offline?: { version: 1; revision: number; crawfordPlayed: boolean; declined: number };
  game_results?: GameResult[];
  players?: Partial<Record<PlayerColor, User>>;
  rating_result?: Record<PlayerColor, { before: number; after: number }> | null;
  dice_proof?: DiceProof | null;
  opening_turns?: number[];
  mode: GameMode;
  computer_difficulty: ComputerDifficulty | null;
  board_state: BoardState;
  current_turn: PlayerColor;
  computer_turn_phase: ComputerTurnPhase | null;
  turn_number: number;
  current_dice_roll: DiceRoll | null;
  match_length: number;
  score: Record<PlayerColor, number>;
  cube_value: number;
  cube_owner: PlayerColor | null;
  cube_offered_by: PlayerColor | null;
  resignation_offer?: Resignation | null;
  resignations?: Resignation[];
  is_crawford: boolean;
  cube_block_reason: string | null;
  turn_history: TurnMoveResponse[];
  move_history: TurnHistoryEntryResponse[];
  winner: PlayerColor | null;
  last_computer_roll: DiceRoll | null;
  last_computer_move: TurnMoveResponse | null;
  post_move_analysis: PostMoveAnalysisResponse | null;
  post_game_review: PostGameReviewResponse | null;
};

type TurnHistoryEntryResponse = {
  match_length?: number;
  cube_value?: number;
  game_number?: number;
  score_before?: Record<PlayerColor, number> | null;
  player: PlayerColor;
  dice_roll: DiceRoll;
  move_played: TurnMoveResponse;
  board_before: BoardState;
  board_after: BoardState;
  analysis_result: PostMoveAnalysisResponse | null;
  timestamp: string;
};

type WorstMoveResponse = {
  turn_index: number;
  player: PlayerColor;
  move_played: TurnMoveResponse;
  equity_loss: number;
  classification: MoveQualityClass;
  timestamp: string;
};

type PostGameReviewResponse = {
  total_moves: number;
  good_moves: number;
  inaccuracies: number;
  errors: number;
  blunders: number;
  total_equity_lost: number;
  average_equity_loss: number;
  worst_move: WorstMoveResponse | null;
};
