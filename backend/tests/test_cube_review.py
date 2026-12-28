from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from backend.app import cube_review, main
from backend.app.cube import CubeEvaluation
from backend.app.domain import BoardState, CubeDecision, DiceRoll, GameMode, GameState, PlayerColor, Resignation

WHITE, BLACK = PlayerColor.WHITE, PlayerColor.BLACK


def position(response=None, index=18):
    return CubeDecision(
        player=BLACK, game_number=2, turn_index=index, board_before=BoardState.initial(),
        score_white=1, score_black=0, cube_value=2, cube_owner=BLACK, response=response,
    )


def test_missed_redouble_uses_original_score_and_stronger_reply(monkeypatch):
    def evaluate(game):
        assert game.current_turn == BLACK and game.current_dice_roll is None
        assert game.cube_owner == BLACK and game.cube_value == 2 and game.cube_offered_by is None
        assert (game.score_white, game.score_black, game.match_length) == (1, 0, 5)
        assert game.winner is None and game.dice_sequence is None and not game.turn_history
        return CubeEvaluation(True, False, False, "gnu", .60, .79, .72)

    monkeypatch.setattr(cube_review, "evaluate_cube", evaluate)
    missed, = cube_review.review_position(position(), 5)
    assert (missed.player, missed.action, missed.recommended, missed.verdict) == (BLACK, "roll", "double", "error")
    assert (missed.played_chance, missed.alternative_chance) == (.60, .72)
    assert missed.expected_response == "pass" and missed.response is None
    offer, take = cube_review.review_position(position("take"), 5)
    assert offer.played_chance == .72 and offer.verdict == "correct"
    assert (take.player, take.recommended, take.verdict) == (WHITE, "pass", "error")
    assert (take.played_chance, take.alternative_chance) == pytest.approx((.21, .28))


@pytest.mark.parametrize("reply, correct", [("pass", False), ("take", True)])
def test_premature_offer_and_receiver_are_graded_independently(monkeypatch, reply, correct):
    ev = CubeEvaluation(False, True, False, "gnu", .59, .56, .74)
    monkeypatch.setattr(cube_review, "evaluate_cube", lambda _: ev)
    offer, response = cube_review.review_position(position(reply), 5)
    assert offer.verdict == "error" and offer.recommended == "roll" and offer.played_chance == .56
    assert offer.expected_response == "take" and offer.response == reply
    assert response.recommended == "take" and (response.verdict == "correct") == correct
    assert response.played_chance == pytest.approx(.44 if correct else .26)


def test_plays_on_for_gammon_and_does_not_count_ties(monkeypatch):
    ev = CubeEvaluation(False, False, True, "gnu", .85, .90, .75)
    monkeypatch.setattr(cube_review, "evaluate_cube", lambda _: ev)
    offer, drop = cube_review.review_position(position("pass"), 5)
    assert offer.too_good and offer.verdict == "error" and offer.recommended == "roll"
    assert drop.verdict == "correct" and not drop.too_good
    ev = CubeEvaluation(True, True, False, "gnu", .70001, .70003, .70008)
    assert cube_review.review_position(position(), 5)[0].verdict == "close"
    assert all(d.verdict == "close" for d in cube_review.review_position(position("pass"), 5))


@pytest.mark.parametrize("response,dice", [
    (None, DiceRoll(6, 3)), ("take", None), ("take", DiceRoll(2, 4)),
])
def test_cube_before_resignation_has_no_checker_link(monkeypatch, response, dice):
    game = GameState.new_game("resigned", GameMode.LOCAL, match_length=9)
    game.resignations = [Resignation(BLACK, 1, 4 if response else 2, 18, 2, dice)]
    game.cube_history = [position(index=17), position(response), replace(position(), game_number=3)]
    monkeypatch.setattr(cube_review, "evaluate_cube", lambda _: CubeEvaluation(True, True, False, "estimate"))
    first, *resigned, next_game = cube_review.review_page(game, 0).decisions
    assert first.has_checker_turn and next_game.has_checker_turn
    assert [d.action for d in resigned] == (["double", "take"] if response else ["roll"])
    assert all(not d.has_checker_turn for d in resigned)


def test_review_is_post_match_only_and_paginates_whole_offers(monkeypatch):
    game = GameState.new_game("review-pages", GameMode.LOCAL, match_length=5)
    game.cube_history = [position(), position("pass", 20), position("take", 22)]
    game.cube_history_complete = False
    monkeypatch.setitem(main.IN_MEMORY_GAMES, game.game_id, game)
    monkeypatch.setattr(cube_review, "PAGE_SIZE", 2)
    seen = []

    def evaluate(game):
        seen.append(game)
        return CubeEvaluation(True, False, False, "estimate")

    monkeypatch.setattr(cube_review, "evaluate_cube", evaluate)
    client = TestClient(main.app)
    path = f"/games/{game.game_id}/cube-review"
    assert client.get(path).status_code == 409 and not seen
    game.winner = WHITE
    game.score_white = 5
    first = client.get(path).json()
    assert first["next_offset"] == 2 and first["partial"] and first["total"] == 3
    assert [d["action"] for d in first["decisions"]] == ["roll", "double", "pass"]
    assert [d["has_checker_turn"] for d in first["decisions"]] == [True, False, False]
    last = client.get(path, params={"offset": 2}).json()
    assert last["next_offset"] is None and len(seen) == 3
    offer, reply = last["decisions"]
    assert offer["has_checker_turn"] and reply["has_checker_turn"]
    assert offer["score"] == {"WHITE": 1, "BLACK": 0}
    assert offer["player"] == "BLACK" and reply["player"] == "WHITE"
    assert reply["verdict"] == "error" and reply["source"] == "estimate"
    assert reply["played_chance"] is None and reply["alternative_chance"] is None
    assert "dice_sequence" not in str(first) and "current_dice_roll" not in str(first)
    assert client.get(path + "?offset=-1").status_code == 400
    assert client.get(path + "?offset=4").status_code == 400
    assert len(seen) == 3
