"""Run gnubg-nn in a child process so a native crash cannot end the match."""

import json
import sys


def main() -> None:
    if sys.platform == "win32":
        # This is an unattended child. Report native faults via the exit
        # status instead of waiting for a Windows crash dialog.
        import ctypes
        kernel = ctypes.windll.kernel32
        kernel.SetErrorMode(kernel.GetErrorMode() | 0x0002)  # SEM_NOGPFAULTERRORBOX

    import gnubg_nn

    board, dice, depth, win_only = json.load(sys.stdin)
    if dice is None:
        # A resignation is decided before rolling, from the position alone.
        json.dump(gnubg_nn.probabilities(board, depth), sys.stdout, allow_nan=False)
        return
    if win_only:
        # Both sides one point away. Score is process-global, so set it
        # only in this search's worker, never on the shared API process.
        gnubg_nn.set.score(1, 1)
    scores = {}
    # Native lookahead prunes the move list. Keep its ordering and fill in
    # pruned positions with one static pass instead of searching every leaf.
    for plies in dict.fromkeys((depth, 0)):
        result = gnubg_nn.best_move(board, *dice, plies, b"X", 0, 0, 1, 0)
        for key, _, probabilities, equity, *_ in result[1]:
            scores.setdefault(key, (probabilities, equity))
    json.dump(scores, sys.stdout, allow_nan=False)


if __name__ == "__main__":
    main()
