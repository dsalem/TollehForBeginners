FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt gnubg-nn==1.1.0a6

COPY app ./app

# Fail the build if native evaluation is missing or falls back to the heuristic.
RUN python -c "from app.engine import create_default_engine; from app.domain import BoardState, DiceRoll, PlayerColor; result = create_default_engine().rank_moves(BoardState.initial(), DiceRoll(3, 1), PlayerColor.WHITE); assert result.ranking_method.startswith('GNU Backgammon'), result.ranking_method"

EXPOSE 8000

CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port \"${PORT:-8000}\" --workers 1 --no-access-log"]
