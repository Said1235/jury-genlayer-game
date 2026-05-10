# ⚖ GenLayer Jury

> AI-judged multiplayer debate game powered by GenLayer's Optimistic Democracy.
> Players submit arguments → AI validators independently evaluate → consensus decides the winner on-chain.

**Contract:** `0x6A125C24ad52e49352Fd6301acb9567A0039142C` · GenLayer Studionet

---

## Deploy on Railway (recommended)

1. Push this folder to a GitHub repo
2. Go to [railway.app](https://railway.app) → **New Project** → **Deploy from GitHub**
3. Add env var (optional): `OPENAI_API_KEY=sk-...`
4. Done — Railway auto-detects Node.js

## Run locally

```bash
npm install
node server.js
# → http://localhost:3000
```

---

## How to play

1. Open the app → landing page explains everything
2. Click **Enter the Courtroom** → enter name → Create or Join a room
3. Share the 5-letter code with friends
4. Host clicks **Start** when 2+ players joined
5. **35 seconds** per round to write your argument
6. AI jury evaluates all answers → winner gets 100 XP
7. 5 rounds total → final leaderboard

**Solo mode:** click **Solo vs Bots** to play instantly against 3 AI bots.

---

## Smart Contract

`contract/genlayer_jury.py` — deploy on [studio.genlayer.com](https://studio.genlayer.com)

| Method | Description |
|--------|-------------|
| `create_game(max_rounds, max_players)` | Create session, returns game_id |
| `join_game(game_id)` | Join with your wallet |
| `start_round(game_id, question, category, hint)` | Host starts a round |
| `submit_answer(game_id, answer)` | Submit your argument |
| `evaluate_round(game_id)` | **AI consensus** via `gl.nondet.exec_prompt` + `gl.eq_principle.strict_eq` |
| `finalize_game(game_id)` | Close game, write final results |

---

## AI Evaluation

- **With `OPENAI_API_KEY`:** GPT-4o-mini judges answers
- **Without it:** smart fallback scorer (keyword + length + originality)

Both modes fully playable.

---

## Stack

| Layer | Tech |
|-------|------|
| Server | Node.js + Express + Socket.io |
| Frontend | Vanilla HTML/CSS/JS (single file) |
| AI | OpenAI GPT-4o-mini (optional) |
| Contract | Python + GenLayer SDK |
| Deploy | Railway / Heroku / any Node host |
