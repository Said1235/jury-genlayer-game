'use strict';
const express    = require('express');
const http       = require('http');
const { Server } = require('socket.io');
const cors       = require('cors');
const path       = require('path');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, { cors: { origin: '*' } });

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const CONTRACT_ADDRESS = '0x6A125C24ad52e49352Fd6301acb9567A0039142C';

// ── Prompts ───────────────────────────────────────────────────────────
const PROMPTS = [
  { id:'p01', category:'DAO Governance',
    question:"A DAO has 1000 members. 600 vote YES but the 400 NOs hold 70% of tokens. Should the proposal pass? Make your case.",
    hint:"Consider democratic vs plutocratic arguments" },
  { id:'p02', category:'NFT Dispute',
    question:"User A minted an NFT in January. User B proves they created the original artwork in December. Who owns it? Argue your position.",
    hint:"On-chain proof vs creative ownership" },
  { id:'p03', category:'Creative',
    question:"Write the most compelling one-sentence pitch for a blockchain app that solves a real-world problem unrelated to money.",
    hint:"Be specific, original, and persuasive" },
  { id:'p04', category:'AI Ethics',
    question:"An AI validator on GenLayer consistently outperforms human validators. Should humans be removed from the consensus process? Defend your answer.",
    hint:"Consider trust, accountability, and decentralization" },
  { id:'p05', category:'Web3 Vision',
    question:"In 2030, one billion people use blockchain daily without knowing it. Describe in 2-3 sentences what that world looks like.",
    hint:"Focus on UX, infrastructure, and killer use cases" },
  { id:'p06', category:'Dispute Resolution',
    question:"A smart contract paid $50,000 to the wrong address due to a bug. The code was audited. Who is responsible — developer, auditor, or user?",
    hint:"Code-is-law vs real-world accountability" },
  { id:'p07', category:'Creative',
    question:"Invent a new blockchain consensus mechanism using an analogy from nature. Name it and explain how it works in 2-3 sentences.",
    hint:"Be creative and technically plausible" },
  { id:'p08', category:'GenLayer',
    question:"If AI can validate subjective human decisions on-chain, name ONE industry (not crypto) that would be completely transformed and explain how.",
    hint:"Think about industries that rely on subjective judgment" },
  { id:'p09', category:'Persuasion',
    question:"Your grandma asks: 'Why should I care about blockchain?' Give the best non-technical answer. AI jury picks the most convincing.",
    hint:"Avoid jargon — use everyday language and real benefits" },
  { id:'p10', category:'Futurism',
    question:"Write a fake news headline from 2035 about a major world event caused by a smart contract. Make it believable and slightly alarming.",
    hint:"Think: finance, government, supply chain, AI coordination" },
];

// ── AI evaluation ─────────────────────────────────────────────────────
async function evaluate(prompt, answers) {
  if (process.env.OPENAI_API_KEY && answers.length > 0) {
    try {
      const OpenAI = require('openai');
      const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
      const text = answers.map((a,i)=>`Player ${i+1} (${a.playerName}): "${a.answer}"`).join('\n');
      const res  = await openai.chat.completions.create({
        model: 'gpt-4o-mini',
        messages:[
          { role:'system', content:'You are a fair AI judge in a debate game. Return ONLY valid JSON.' },
          { role:'user',   content:`Question: "${prompt.question}"\n\n${text}\n\nReturn ONLY:\n{"rankings":[{"playerName":"name","score":85,"feedback":"one sentence"}],"winner":"name","verdict":"fun sentence","reasoning":"brief why"}` }
        ],
        max_tokens:500, temperature:0.7
      });
      const raw = res.choices[0].message.content.replace(/```json|```/g,'').trim();
      return JSON.parse(raw);
    } catch(e) { console.error('OpenAI err:', e.message); }
  }
  return fallback(prompt, answers);
}

function fallback(prompt, answers) {
  const kws = ['because','therefore','however','important','argue','evidence','consider','significant','community','decentralized','transparent','blockchain','network','consensus'];
  const scored = answers.map(a => {
    const t   = a.answer.toLowerCase();
    const wc  = a.answer.trim().split(/\s+/).length;
    const kh  = kws.filter(k=>t.includes(k)).length;
    const sc  = Math.min(Math.round(Math.min(wc/50*40,40) + kh*7 + Math.random()*20), 100);
    return { ...a, score: Math.max(sc,10) };
  }).sort((a,b)=>b.score-a.score);
  const winner = scored[0];
  const verdicts = [
    `The jury has spoken — ${winner.playerName} made the most compelling case!`,
    `After careful deliberation, ${winner.playerName} wins this round!`,
    `AI validators reached consensus: ${winner.playerName} impressed the most!`,
    `Optimistic Democracy decided — ${winner.playerName} takes the round!`
  ];
  return {
    rankings: scored.map(s=>({ playerName:s.playerName, score:s.score,
      feedback: s.score>70?'Strong argument':s.score>50?'Solid, could go deeper':'Good effort, needs more detail' })),
    winner:    winner.playerName,
    verdict:   verdicts[Math.floor(Math.random()*verdicts.length)],
    reasoning: 'Based on depth of argument, use of relevant concepts, and originality.'
  };
}

// ── Rooms ─────────────────────────────────────────────────────────────
const rooms = new Map();

function mkRoom(code, hostId, hostName) {
  return { code, hostId, status:'lobby', players:new Map(), round:0, totalRounds:5,
    prompts:[], currentPrompt:null, answers:new Map(), roundTimer:null,
    roundResults:null, history:[], isSolo:false };
}

function pub(room) {
  return {
    code: room.code, status: room.status, round: room.round, totalRounds: room.totalRounds,
    players: Array.from(room.players.values()).map(p=>({
      id:p.id, name:p.name, wallet:p.wallet?p.wallet.slice(0,6)+'...'+p.wallet.slice(-4):null,
      xp:p.xp, connected:p.connected, isHost:p.id===room.hostId
    })),
    currentPrompt: room.currentPrompt?{ id:room.currentPrompt.id, category:room.currentPrompt.category,
      question:room.currentPrompt.question, hint:room.currentPrompt.hint }:null,
    answersCount: room.answers.size, roundResults: room.roundResults
  };
}

function pickPrompts(n) { return [...PROMPTS].sort(()=>Math.random()-.5).slice(0,n); }

function lb(room) {
  return Array.from(room.players.values())
    .map(p=>({ name:p.name, xp:p.xp, wallet:p.wallet?p.wallet.slice(0,6)+'...'+p.wallet.slice(-4):null }))
    .sort((a,b)=>b.xp-a.xp);
}

// ── Socket handlers ────────────────────────────────────────────────────
io.on('connection', socket => {

  socket.on('create_room', ({ name, wallet }) => {
    const code = Math.random().toString(36).slice(2,7).toUpperCase();
    const room = mkRoom(code, socket.id, name);
    room.players.set(socket.id, { id:socket.id, name, wallet:wallet||null, xp:0, connected:true });
    rooms.set(code, room);
    socket.join(code);
    socket.emit('room_joined', { code, isHost:true, room:pub(room) });
  });

  socket.on('join_room', ({ code, name, wallet }) => {
    const room = rooms.get(code.toUpperCase());
    if (!room)                     return socket.emit('error_msg','Room not found');
    if (room.status !== 'lobby')   return socket.emit('error_msg','Game already started');
    if (room.players.size >= 8)    return socket.emit('error_msg','Room is full');
    room.players.set(socket.id, { id:socket.id, name, wallet:wallet||null, xp:0, connected:true });
    socket.join(code);
    socket.emit('room_joined', { code, isHost:false, room:pub(room) });
    socket.to(code).emit('player_joined', { room:pub(room), player:name });
  });

  socket.on('start_game', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    if (room.players.size < 2) return socket.emit('error_msg','Need at least 2 players');
    room.prompts = pickPrompts(room.totalRounds);
    room.status  = 'countdown';
    io.to(code).emit('game_starting', { countdown:3, room:pub(room) });
    setTimeout(()=>startRound(code), 3000);
  });

  socket.on('start_solo', ({ name, wallet }) => {
    const code = 'SOLO'+Math.random().toString(36).slice(2,5).toUpperCase();
    const room = mkRoom(code, socket.id, name);
    room.isSolo = true;
    room.players.set(socket.id, { id:socket.id, name, wallet:wallet||null, xp:0, connected:true });
    ['Validator-Alpha','Node-7','ConsensusBot'].forEach((bn,i)=>{
      room.players.set('bot_'+i, { id:'bot_'+i, name:bn, wallet:null, xp:0, connected:true });
    });
    rooms.set(code, room);
    socket.join(code);
    room.prompts = pickPrompts(room.totalRounds);
    room.status  = 'countdown';
    socket.emit('room_joined', { code, isHost:true, room:pub(room) });
    socket.emit('game_starting', { countdown:3, room:pub(room) });
    setTimeout(()=>startRound(code), 3500);
  });

  socket.on('restart_game', ({ code }) => {
    const room = rooms.get(code);
    if (!room || room.hostId !== socket.id) return;
    room.status='lobby'; room.round=0; room.prompts=[]; room.currentPrompt=null;
    room.answers=new Map(); room.roundResults=null; room.history=[];
    for (const p of room.players.values()) p.xp=0;
    io.to(code).emit('game_reset', { room:pub(room) });
  });

  socket.on('submit_answer', ({ code, answer }) => {
    const room = rooms.get(code);
    if (!room || room.status!=='round') return;
    if (room.answers.has(socket.id)) return;
    if (!answer || !answer.trim()) return;
    room.answers.set(socket.id, { answer:answer.trim().slice(0,1000), submittedAt:Date.now() });
    const p = room.players.get(socket.id);
    io.to(code).emit('answer_submitted', { playerName:p?.name||'?', answersCount:room.answers.size, totalPlayers:room.players.size });
    if (room.answers.size >= room.players.size) { clearTimeout(room.roundTimer); endRound(code); }
  });

  socket.on('disconnecting', () => {
    for (const code of socket.rooms) {
      if (code === socket.id) continue;
      const room = rooms.get(code); if (!room) continue;
      const p = room.players.get(socket.id);
      if (p) { p.connected=false; socket.to(code).emit('player_disconnected', { room:pub(room), playerName:p.name }); }
    }
  });
});

// ── Game logic ────────────────────────────────────────────────────────
function startRound(code) {
  const room = rooms.get(code); if (!room) return;
  room.round++;
  room.status = 'round';
  room.answers = new Map();
  room.roundResults = null;
  room.currentPrompt = room.prompts[room.round-1];
  const DUR = 35000;
  io.to(code).emit('round_start', { round:room.round, totalRounds:room.totalRounds,
    prompt:room.currentPrompt, duration:DUR });

  // Bot answers for solo mode
  if (room.isSolo) {
    const botAns = [
      "The blockchain is immutable and trustless — the on-chain record is the only truth we can agree on.",
      "We must balance technological determinism with human values. Context and intent matter as much as code.",
      "Decentralized systems require community-driven governance. No single entity should hold ultimate authority.",
    ];
    ['bot_0','bot_1','bot_2'].forEach((bid,i)=>{
      setTimeout(()=>{
        const p = room.players.get(bid);
        if (p && room.status==='round') {
          room.answers.set(bid, { answer:botAns[i], submittedAt:Date.now() });
          io.to(code).emit('answer_submitted', { playerName:p.name, answersCount:room.answers.size, totalPlayers:room.players.size });
        }
      }, 8000+i*4000+Math.random()*3000);
    });
  }

  room.roundTimer = setTimeout(()=>endRound(code), DUR);
}

async function endRound(code) {
  const room = rooms.get(code);
  if (!room || room.status!=='round') return;
  room.status = 'evaluating';
  io.to(code).emit('round_evaluating', {});

  const answers = [];
  for (const [sid, data] of room.answers.entries()) {
    const p = room.players.get(sid);
    if (p) answers.push({ playerId:sid, playerName:p.name, answer:data.answer });
  }
  for (const [sid, p] of room.players.entries()) {
    if (!room.answers.has(sid) && p.connected)
      answers.push({ playerId:sid, playerName:p.name, answer:'(no answer submitted)' });
  }

  let ev;
  try { ev = await evaluate(room.currentPrompt, answers); }
  catch(_) { ev = fallback(room.currentPrompt, answers); }

  const XP = [100,70,50,30,20,10,5,5];
  ev.rankings.forEach((r,i)=>{
    const p = Array.from(room.players.values()).find(x=>x.name===r.playerName);
    if (p) { const x=XP[i]||5; p.xp+=x; r.xpGained=x; }
  });

  room.roundResults = { evaluation:ev };
  room.status = 'results';
  room.history.push({ round:room.round, prompt:room.currentPrompt, evaluation:ev });

  io.to(code).emit('round_results', {
    round:room.round, totalRounds:room.totalRounds, evaluation:ev,
    answers:answers.map(a=>({ playerName:a.playerName, answer:a.answer==='(no answer submitted)'?null:a.answer })),
    leaderboard:lb(room)
  });

  setTimeout(()=>{
    if (room.round>=room.totalRounds) finishGame(code);
    else startRound(code);
  }, 12000);
}

function finishGame(code) {
  const room = rooms.get(code); if (!room) return;
  room.status = 'finished';
  io.to(code).emit('game_finished', {
    leaderboard: lb(room),
    history: room.history.map(h=>({ round:h.round, category:h.prompt.category, winner:h.evaluation.winner }))
  });
  setTimeout(()=>rooms.delete(code), 30*60*1000);
}

// ── REST ──────────────────────────────────────────────────────────────
app.get('/api/health', (_,res)=>res.json({ ok:true, rooms:rooms.size, contract:CONTRACT_ADDRESS, ai:!!process.env.OPENAI_API_KEY }));
app.get('/api/rooms',  (_,res)=>res.json(Array.from(rooms.values()).filter(r=>r.status==='lobby').map(r=>({ code:r.code, players:r.players.size }))));

server.listen(PORT, ()=>{
  console.log(`\n⚖  GenLayer Jury  |  http://localhost:${PORT}`);
  console.log(`   Contract: ${CONTRACT_ADDRESS}`);
  console.log(`   AI: ${process.env.OPENAI_API_KEY?'GPT-4o-mini':'fallback scorer'}\n`);
});
