# { "Depends": "py-genlayer:test" }

from genlayer import *
import json
import typing


class GenLayerJury(gl.Contract):
    """
    GenLayer Jury — Intelligent Contract v1
    ═══════════════════════════════════════════════════════
    AI-judged multiplayer debate game.

    Flow:
      1. create_game()        → host gets game_id
      2. join_game(game_id)   → players join
      3. start_round(...)     → host sets the question
      4. submit_answer(...)   → players submit
      5. evaluate_round(...)  → AI consensus via Optimistic Democracy
      6. finalize_game(...)   → final results on-chain
    ═══════════════════════════════════════════════════════
    """

    # game_id → JSON game state
    games:        TreeMap[str, str]
    next_game_id: str

    # "game_id:round" → JSON {address: answer}
    round_answers: TreeMap[str, str]

    # "game_id:round" → JSON evaluation result
    round_results: TreeMap[str, str]

    # address → cumulative XP string
    player_xp: TreeMap[str, str]

    total_games:  str
    total_rounds: str

    def __init__(self):
        self.next_game_id = "1"
        self.total_games  = "0"
        self.total_rounds = "0"

    # ═══════════════════════════════════════════════════════
    #  WRITE — GAME MANAGEMENT
    # ═══════════════════════════════════════════════════════

    @gl.public.write
    def create_game(self, max_rounds: str, max_players: str) -> typing.Any:
        """Create a new game session. Returns game_id."""
        try:
            nr = int(max_rounds)
            np = int(max_players)
        except Exception:
            assert False, "max_rounds and max_players must be numeric strings"

        assert 1 <= nr <= 10, "max_rounds must be 1-10"
        assert 2 <= np <= 8,  "max_players must be 2-8"

        host    = str(gl.message.sender_address.as_hex)
        game_id = str(self.next_game_id)

        game = {
            "game_id":        game_id,
            "host":           host,
            "status":         "lobby",
            "max_rounds":     str(nr),
            "max_players":    str(np),
            "current_round":  "0",
            "players":        [],
            "scores":         {},
            "winner":         "",
        }

        self.games[game_id]  = json.dumps(game, sort_keys=True)
        self.next_game_id    = str(int(self.next_game_id) + 1)
        self.total_games     = str(int(self.total_games) + 1)

        return game_id

    @gl.public.write
    def join_game(self, game_id: str) -> typing.Any:
        """Join a lobby game with your wallet address."""
        assert game_id in self.games, "Game not found"

        game   = json.loads(self.games[game_id])
        player = str(gl.message.sender_address.as_hex)

        assert game["status"] == "lobby",            "Game already started"
        assert player not in game["players"],         "Already in this game"
        assert len(game["players"]) < int(game["max_players"]), "Game is full"

        game["players"].append(player)
        game["scores"][player] = "0"

        self.games[game_id] = json.dumps(game, sort_keys=True)

        return {
            "game_id":      game_id,
            "player":       player,
            "player_count": str(len(game["players"])),
        }

    @gl.public.write
    def start_round(
        self,
        game_id:  str,
        question: str,
        category: str,
        hint:     str
    ) -> typing.Any:
        """Host starts the next round with a question. Host only."""
        assert game_id in self.games, "Game not found"

        game   = json.loads(self.games[game_id])
        caller = str(gl.message.sender_address.as_hex)

        assert caller == game["host"],                         "Host only"
        assert game["status"] in ("lobby", "round_ended"),    "Cannot start round now"
        assert len(game["players"]) >= 2,                     "Need at least 2 players"
        assert len(question) > 0 and len(question) <= 1000,   "Question 1-1000 chars"
        assert len(category) <= 64,                            "Category max 64 chars"

        next_round = str(int(game["current_round"]) + 1)
        assert int(next_round) <= int(game["max_rounds"]), "All rounds done. Call finalize_game()"

        game["current_round"]    = next_round
        game["status"]           = "round_active"
        game["current_question"] = question
        game["current_category"] = category
        game["current_hint"]     = hint

        round_key = game_id + ":" + next_round
        self.round_answers[round_key] = json.dumps({})

        self.games[game_id]   = json.dumps(game, sort_keys=True)
        self.total_rounds     = str(int(self.total_rounds) + 1)

        return {"game_id": game_id, "round": next_round, "category": category}

    @gl.public.write
    def submit_answer(self, game_id: str, answer: str) -> typing.Any:
        """Submit your answer for the current round."""
        assert game_id in self.games,                       "Game not found"
        assert len(answer) > 0 and len(answer) <= 1000,    "Answer 1-1000 chars"

        game   = json.loads(self.games[game_id])
        caller = str(gl.message.sender_address.as_hex)

        assert game["status"] == "round_active",  "No active round"
        assert caller in game["players"],          "You are not in this game"

        round_key = game_id + ":" + game["current_round"]
        answers   = json.loads(self.round_answers.get(round_key, "{}"))

        assert caller not in answers, "Already submitted this round"

        answers[caller] = answer
        self.round_answers[round_key] = json.dumps(answers, sort_keys=True)

        return {
            "game_id":       game_id,
            "round":         game["current_round"],
            "answers_count": str(len(answers)),
        }

    # ═══════════════════════════════════════════════════════
    #  WRITE — AI EVALUATION (Optimistic Democracy core)
    # ═══════════════════════════════════════════════════════

    @gl.public.write
    def evaluate_round(self, game_id: str) -> typing.Any:
        """
        Evaluate all answers using AI consensus.

        This is the core GenLayer feature:
        - gl.nondet.exec_prompt() runs the LLM on every validator independently
        - gl.eq_principle.strict_eq() ensures validators agree before committing
        - The verdict is stored on-chain permanently

        Host only.
        """
        assert game_id in self.games, "Game not found"

        game   = json.loads(self.games[game_id])
        caller = str(gl.message.sender_address.as_hex)

        assert caller == game["host"],            "Host only"
        assert game["status"] == "round_active",  "No active round"

        round_num    = str(game["current_round"])
        round_key    = game_id + ":" + round_num

        # ── Read ALL storage BEFORE the nondet block ──────────────────
        answers_dict  = json.loads(self.round_answers.get(round_key, "{}"))
        question      = str(game.get("current_question", ""))
        category      = str(game.get("current_category", "General"))
        players_list  = list(game["players"])
        num_players   = str(len(players_list))

        # Build answer entries
        entries = []
        for addr in players_list:
            entries.append({
                "player": addr,
                "answer": str(answers_dict[addr]) if addr in answers_dict else "(no answer)"
            })

        entries_json = json.dumps(entries)

        def run_ai() -> str:
            """
            Runs independently on every GenLayer validator node.
            gl.eq_principle.strict_eq() checks that all validators
            agree before writing the result on-chain.
            """
            data = json.loads(entries_json)

            if not data:
                result = {
                    "winner":    "",
                    "rankings":  [],
                    "verdict":   "No answers submitted.",
                    "reasoning": "",
                    "round":     round_num,
                    "category":  category
                }
                return json.dumps(result, sort_keys=True)

            answers_text = ""
            for i, e in enumerate(data):
                label = "Player " + str(i + 1) + " (" + e["player"][:8] + "…)"
                answers_text += label + ': "' + e["answer"] + '"\n'

            task = (
                "You are a fair AI jury in a debate game.\n"
                "Category: " + category + "\n"
                "Question: " + question + "\n\n"
                "Answers:\n" + answers_text + "\n"
                "Evaluate on: argumentation quality, originality, relevance, persuasiveness.\n\n"
                "Return ONLY this JSON (no markdown):\n"
                '{"rankings":[{"player":"0x...","score":"85","feedback":"one sentence"}],'
                '"winner":"0x... address","verdict":"fun one sentence","reasoning":"brief why"}\n\n'
                "Rules:\n"
                "- score is a QUOTED string like \"85\" — never a bare number.\n"
                "- winner is the exact player address.\n"
                "- rank all " + num_players + " players.\n"
                "- Output ONLY the JSON."
            )

            raw = (
                gl.nondet.exec_prompt(task)
                .replace("```json", "")
                .replace("```", "")
                .strip()
            )

            parsed = json.loads(raw)

            # Normalise — all scores must be strings (float not allowed in calldata)
            clean = []
            for r in parsed.get("rankings", []):
                clean.append({
                    "player":   str(r.get("player", "")),
                    "score":    str(r.get("score", "0")),
                    "feedback": str(r.get("feedback", ""))
                })

            clean.sort(
                key=lambda x: int(x["score"]) if x["score"].isdigit() else 0,
                reverse=True
            )

            result = {
                "winner":    str(parsed.get("winner", "")),
                "rankings":  clean,
                "verdict":   str(parsed.get("verdict", "The jury has spoken.")),
                "reasoning": str(parsed.get("reasoning", "")),
                "round":     round_num,
                "category":  category
            }

            return json.dumps(result, sort_keys=True)

        # ── Optimistic Democracy consensus ───────────────────────────
        consensus_str = gl.eq_principle.strict_eq(run_ai)
        evaluation    = json.loads(consensus_str)

        # ── Store result on-chain ────────────────────────────────────
        self.round_results[round_key] = consensus_str

        # ── Award XP ────────────────────────────────────────────────
        xp_table = ["100", "70", "50", "30", "20", "10", "5", "5"]
        rankings = evaluation.get("rankings", [])

        for idx, rank in enumerate(rankings):
            player = str(rank.get("player", ""))
            if not player:
                continue
            xp = xp_table[idx] if idx < len(xp_table) else "5"

            # Update game score
            current = int(game["scores"].get(player, "0"))
            game["scores"][player] = str(current + int(xp))

            # Update global XP
            global_xp = int(self.player_xp.get(player, "0"))
            self.player_xp[player] = str(global_xp + int(xp))

        game["status"] = "round_ended"
        self.games[game_id] = json.dumps(game, sort_keys=True)

        return {
            "game_id":   game_id,
            "round":     round_num,
            "winner":    evaluation.get("winner", ""),
            "verdict":   evaluation.get("verdict", ""),
            "reasoning": evaluation.get("reasoning", ""),
            "rankings":  rankings,
            "status":    "round_ended"
        }

    @gl.public.write
    def finalize_game(self, game_id: str) -> typing.Any:
        """Finalize game after all rounds. Determines overall winner. Host only."""
        assert game_id in self.games, "Game not found"

        game   = json.loads(self.games[game_id])
        caller = str(gl.message.sender_address.as_hex)

        assert caller == game["host"],         "Host only"
        assert game["status"] == "round_ended", "Game not ready to finalize"

        scores = game.get("scores", {})
        lb     = sorted(scores.items(), key=lambda x: int(x[1]), reverse=True)

        game["winner"] = lb[0][0] if lb else ""
        game["status"] = "finished"
        self.games[game_id] = json.dumps(game, sort_keys=True)

        leaderboard = [
            {"rank": str(i+1), "player": addr, "score": score}
            for i, (addr, score) in enumerate(lb)
        ]

        return {"game_id": game_id, "winner": game["winner"], "leaderboard": leaderboard}

    # ═══════════════════════════════════════════════════════
    #  VIEW — free, no wallet, no gas
    # ═══════════════════════════════════════════════════════

    @gl.public.view
    def get_game(self, game_id: str) -> typing.Any:
        assert game_id in self.games, "Game not found"
        return json.loads(self.games[game_id])

    @gl.public.view
    def get_round_answers(self, game_id: str, round_num: str) -> typing.Any:
        key = game_id + ":" + round_num
        return json.loads(self.round_answers.get(key, "{}"))

    @gl.public.view
    def get_round_result(self, game_id: str, round_num: str) -> typing.Any:
        key = game_id + ":" + round_num
        raw = str(self.round_results.get(key, ""))
        if not raw:
            return {"status": "not evaluated yet"}
        return json.loads(raw)

    @gl.public.view
    def get_leaderboard(self, game_id: str) -> typing.Any:
        assert game_id in self.games, "Game not found"
        game   = json.loads(self.games[game_id])
        scores = game.get("scores", {})
        lb     = sorted(scores.items(), key=lambda x: int(x[1]), reverse=True)
        return [{"rank": str(i+1), "player": a, "score": s} for i,(a,s) in enumerate(lb)]

    @gl.public.view
    def get_player_xp(self, player_address: str) -> typing.Any:
        return {"player": player_address, "total_xp": str(self.player_xp.get(player_address, "0"))}

    @gl.public.view
    def get_stats(self) -> typing.Any:
        return {
            "total_games":  str(self.total_games),
            "total_rounds": str(self.total_rounds),
            "next_game_id": str(self.next_game_id),
        }

    @gl.public.view
    def get_active_games(self) -> typing.Any:
        result = []
        for gid, gdata in self.games.items():
            g = json.loads(str(gdata))
            if g.get("status") in ("lobby", "round_active", "round_ended"):
                result.append({
                    "game_id":     str(gid),
                    "status":      str(g.get("status", "")),
                    "players":     str(len(g.get("players", []))),
                    "max_players": str(g.get("max_players", "8")),
                    "round":       str(g.get("current_round", "0")),
                    "max_rounds":  str(g.get("max_rounds", "5")),
                })
        return result
