/* DODAM ELEMENT BATTLE — 게임 규칙 엔진
   server.js(실제 서버)와 미리보기가 같은 규칙을 쓰도록 한 파일에 모았어요.
   한 방에 최대 30명, 모두 준비 완료하면 시작, 1분, 원소 정답 +1, 오답은 점수 변화 없이 바로 다음 문제,
   연속 5문제 정답마다 콤보 보너스 +2 (틀리면 콤보 초기화),
   한 판 안에서 이미 나온 원소는 다시 문제로 나오지 않음, 매 판 한 번 '도담' 주관식 +5 */
(function (root) {
  function createEngine(o) {
    const GAME_MS = o.gameMs || 60000, COUNT_MS = 3000;
    const MIN_ACC = 10, MAX = o.maxPlayers || 30, EL_POINT = 1, QUIZ_POINT = 5, COMBO_EVERY = 5, COMBO_BONUS = 2, GRID = 24, N = 118;
    const QUIZ = { text: '운정고 대표 화학 동아리는?', answer: '도담' };
    const rnd = o.rnd || (n => Math.floor(Math.random() * n));
    const id = o.id || (() => Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2));
    const now = () => Date.now();
    const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    const ALLZ = Array.from({ length: N }, (_, i) => i + 1);
    const GONE = { phase: 'gone', ver: 1e15 };

    let LB = (o.loadLB && o.loadLB()) || {};
    const save = () => o.saveLB && o.saveLB(LB);
    const players = new Map(), rooms = new Map();

    // '도담', '도 담', 'DODAM', '도담동아리' 모두 정답
    const norm = s => String(s || '').normalize('NFC').replace(/[\s'"‘’“”.!?~]/g, '').toLowerCase().replace(/동아리$/, '');
    const quizOk = s => { const n = norm(s); return n === '도담' || n === 'dodam'; };

    function newQ(p) {
      const qid = id().slice(0, 10);
      p.wrongPicks = [];
      if (!p.quizDone && now() >= p.quizAt) { p.quizDone = true; p.q = { qid, kind: 'quiz', text: QUIZ.text }; return; }
      // 이번 판에 아직 문제로 안 나온 원소 중에서 정답을 고르고, 나머지 23칸은 아무 원소나 섞어요
      if (!p.used || p.used.size >= N) p.used = new Set();
      const fresh = ALLZ.filter(z => !p.used.has(z));
      const target = fresh[rnd(fresh.length)];
      p.used.add(target);
      const zs = shuffle([target, ...shuffle(ALLZ.filter(z => z !== target)).slice(0, GRID - 1)]);
      p.q = { qid, kind: 'el', target, opts: zs };
    }
    function ranked(r, live) {
      const ps = r.tokens.map(t => players.get(t)).filter(Boolean);
      const list = live ? ps.slice().sort((a, b) => b.score - a.score || a.joinedAt - b.joinedAt) : ps;
      let prev = null, rank = 0;
      return list.map((p, i) => { if (!live) rank = i + 1; else if (p.score !== prev) { rank = i + 1; prev = p.score; } return { p, rank }; });
    }
    function view(p) {
      const r = rooms.get(p.room), t = now();
      if (!r) return GONE;
      const live = r.phase === 'playing' || r.phase === 'ended';
      const list = ranked(r, live);
      const mine = list.find(x => x.p === p);
      let q = null;
      if (r.phase === 'playing' && p.q) q = p.q.kind === 'el'
        ? { qid: p.q.qid, kind: 'el', target: p.q.target, opts: p.q.opts, wrong: p.wrongPicks }
        : { qid: p.q.qid, kind: 'quiz', text: p.q.text };
      return {
        ver: ++p.ver, room: r.code, phase: r.phase, max: MAX, gameMs: GAME_MS,
        left: r.phase === 'playing' ? Math.max(0, r.endAt - t) : r.phase === 'countdown' ? Math.max(0, r.startAt - t) : 0,
        me: { name: p.name, sid: p.sid, score: p.score, correct: p.correct, wrong: p.wrong, streak: p.streak || 0, ready: p.ready, rank: mine ? mine.rank : 0 },
        players: list.map(x => ({ name: x.p.name, sid: x.p.sid, score: x.p.score, rank: x.rank, ready: x.p.ready, online: !!x.p.sink || !!x.p.bot, me: x.p === p })),
        q, lock: Math.max(0, p.lockUntil - t), last: p.last, result: r.result,
      };
    }
    function push(p) { if (p && p.sink) { try { p.sink(view(p)); } catch (e) { } } }
    function pushRoom(r) { if (r.timer) { clearTimeout(r.timer); r.timer = null; } for (const t of r.tokens) push(players.get(t)); }
    function pushRoomSoon(r) { if (!r.timer) r.timer = setTimeout(() => { r.timer = null; pushRoom(r); }, 250); }

    const online = p => !!p.sink || p.bot;
    // 연결된 사람이 2명 이상이고 모두 준비 완료면 3초 카운트다운. 연결이 끊긴 채 준비 안 한 사람은 방에서 빠져요.
    function checkStart(r) {
      const ps = r.tokens.map(t => players.get(t));
      const on = ps.filter(online);
      const go = on.length >= 2 && on.every(p => p.ready);
      if ((r.phase === 'waiting' || r.phase === 'ended') && go) {
        for (const p of ps) if (!online(p) && !p.ready) remove(p, true);
        r.phase = 'countdown'; r.startAt = now() + COUNT_MS; r.result = null;
      } else if (r.phase === 'countdown' && !go) r.phase = 'waiting';
    }
    // 정답: 점수 + 콤보 증가, 5연속마다 보너스 / 오답: 콤보 초기화
    function hit(p, pts) {
      p.correct++; p.streak = (p.streak || 0) + 1; p.bestStreak = Math.max(p.bestStreak || 0, p.streak);
      const bonus = p.streak % COMBO_EVERY === 0 ? COMBO_BONUS : 0;
      p.score += pts + bonus;
      return { gain: pts + bonus, bonus, streak: p.streak };
    }
    function miss(p) { p.wrong++; p.streak = 0; }
    function startGame(r) {
      r.phase = 'playing'; r.endAt = now() + GAME_MS; r.result = null;
      for (const t of r.tokens) {
        const p = players.get(t);
        Object.assign(p, { score: 0, correct: 0, wrong: 0, lockUntil: 0, last: null, quizDone: false, used: new Set(), streak: 0, bestStreak: 0 });
        p.quizAt = now() + Math.round(GAME_MS * 0.15) + rnd(Math.round(GAME_MS * 0.55));
        newQ(p);
      }
    }
    function endGame(r) {
      const list = ranked(r, true);
      const top = list.length ? list[0].p.score : 0;
      const winners = top > 0 ? list.filter(x => x.p.score === top).map(x => x.p.sid) : [];
      const t = now();
      for (const { p } of list) {
        p.q = null; p.ready = false;
        if (p.bot) continue;
        const e = Object.assign({ sid: p.sid, name: p.name, best: 0, bestAt: 0, games: 0, correct: 0, wrong: 0 }, LB[p.sid] || {});
        e.name = p.name; e.games += 1; e.correct = (e.correct || 0) + p.correct; e.wrong = (e.wrong || 0) + p.wrong;
        if (p.score > (e.best || 0) || !e.bestAt) { e.best = Math.max(e.best || 0, p.score); e.bestAt = t; }
        delete e.total; delete e.wins;                         // 예전 버전의 누적 점수 기록은 쓰지 않아요
        LB[p.sid] = e;
      }
      save();
      r.phase = 'ended';
      r.result = { winners, players: list.map(({ p, rank }) => ({ name: p.name, sid: p.sid, score: p.score, correct: p.correct, wrong: p.wrong, bestStreak: p.bestStreak || 0, rank })) };
    }
    function remove(p, quiet) {
      const r = rooms.get(p.room);
      if (r) {
        r.tokens = r.tokens.filter(t => t !== p.token);
        if (!r.tokens.length || r.tokens.every(t => players.get(t).bot)) { for (const t of r.tokens) players.delete(t); rooms.delete(r.code); }
        else if (!quiet) { checkStart(r); pushRoom(r); }
      }
      if (p.sink) { try { p.sink(GONE); } catch (e) { } }
      players.delete(p.token);
    }

    return {
      GONE, MAX, GAME_MS,
      join(name, sid, code, bot) {
        const clean = (s, m) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, m);
        name = clean(name, 12); sid = clean(sid, 10); code = clean(code, 6);
        if (!name) return { error: '이름을 입력하세요.' };
        if (!/^\d{1,10}$/.test(sid)) return { error: '학번은 숫자로 입력하세요.' };
        if (!/^\d{1,6}$/.test(code)) return { error: '방 코드는 숫자 1~6자리로 입력하세요.' };
        let r = rooms.get(code);
        if (r) {
          const same = r.tokens.map(t => players.get(t)).find(x => x.sid === sid);
          if (same && !same.sink && !same.bot) remove(same);
          else if (same) return { error: '같은 학번이 이미 이 방에 있어요.' };
          r = rooms.get(code);
        }
        if (!r) { r = { code, tokens: [], phase: 'waiting', result: null, timer: null }; rooms.set(code, r); }
        if (r.phase === 'playing' || r.phase === 'countdown') return { error: '이 방은 게임 중이에요. 끝나면 다시 들어오세요.' };
        if (r.tokens.length >= MAX) return { error: `이 방은 이미 ${MAX}명이 꽉 찼어요.` };
        const token = id();
        players.set(token, { token, name, sid, room: code, bot: !!bot, score: 0, correct: 0, wrong: 0, q: null, wrongPicks: [], lockUntil: 0, last: null, sink: null, seen: now(), ver: 0, seq: 0, ready: false, joinedAt: now() + Math.random() / 1000, quizDone: true, quizAt: 0 });
        r.tokens.push(token);
        pushRoom(r);
        return { token };
      },
      connect(token, sink) {
        const p = players.get(token); if (!p) return false;
        if (p.sink && p.sink !== sink) { try { p.sink(null); } catch (e) { } }
        p.sink = sink; p.seen = now(); push(p);
        const r = rooms.get(p.room); if (r) pushRoomSoon(r);
        return true;
      },
      disconnect(token, sink) {
        const p = players.get(token); if (!p || p.sink !== sink) return;
        p.sink = null; p.seen = now(); const r = rooms.get(p.room); if (r) { checkStart(r); pushRoomSoon(r); }
      },
      view(token) { const p = players.get(token); return p ? view(p) : GONE; },
      ready(token, on) {
        const p = players.get(token); if (!p) return GONE;
        const r = rooms.get(p.room);
        if (r && r.phase !== 'playing') { p.ready = !!on; checkStart(r); pushRoom(r); }
        return view(p);
      },
      leave(token) {
        const p = players.get(token); if (!p) return GONE;
        const r = rooms.get(p.room);
        if (r && (r.phase === 'playing' || r.phase === 'countdown')) return view(p);
        remove(p); return GONE;
      },
      answer(token, qid, pick) {
        const p = players.get(token); if (!p) return GONE;
        const r = rooms.get(p.room), t = now();
        if (!r || r.phase !== 'playing' || !p.q || qid !== p.q.qid || t < p.lockUntil) return view(p);
        const q = p.q;
        if (q.kind === 'el') {
          const z = +pick; if (!q.opts.includes(z)) return view(p);
          if (z === q.target) { const c = hit(p, EL_POINT); p.last = { seq: ++p.seq, ok: true, kind: 'el', ...c }; newQ(p); }
          else { miss(p); p.last = { seq: ++p.seq, ok: false, kind: 'el', answer: q.target, picked: z }; newQ(p); }   // 오답: 점수 변화 없이 다음 문제
        } else {
          if (!String(pick || '').trim()) return view(p);
          if (quizOk(pick)) { const c = hit(p, QUIZ_POINT); p.last = { seq: ++p.seq, ok: true, kind: 'quiz', ...c }; }
          else { miss(p); p.last = { seq: ++p.seq, ok: false, kind: 'quiz', answer: QUIZ.answer }; }
          newQ(p);                                             // 도담 문제는 기회 한 번
        }
        const v = view(p);
        pushRoomSoon(r);
        return v;
      },
      tick() {
        const t = now();
        for (const r of rooms.values()) {
          if (r.phase === 'countdown' && t >= r.startAt) { startGame(r); pushRoom(r); }
          else if (r.phase === 'playing' && t >= r.endAt) { endGame(r); pushRoom(r); }
          else if (r.phase === 'playing') {                     // 도담 문제 시간이 되면 지금 문제 대신 바로 띄우기
            for (const tk of r.tokens) {
              const p = players.get(tk);
              if (p && !p.quizDone && t >= p.quizAt && p.q && p.q.kind === 'el') { p.lockUntil = 0; newQ(p); push(p); }
            }
          }
        }
        for (const p of [...players.values()]) {                 // 10분 넘게 연결이 끊긴 사람 정리
          const r = rooms.get(p.room);
          if (!p.bot && !p.sink && t - p.seen > 600000 && !(r && r.phase === 'playing')) remove(p);
        }
      },
      // 최고 점수 순위(같은 점수면 같은 등수, 먼저 달성한 사람이 위)와 정확도 순위(10문제 이상 푼 사람만)
      ranking() {
        const all = Object.values(LB).map(x => {
          const n = (x.correct || 0) + (x.wrong || 0);
          return { sid: x.sid, name: x.name, best: x.best || 0, bestAt: x.bestAt || 0, games: x.games || 0, correct: x.correct || 0, wrong: x.wrong || 0, tries: n, acc: n ? (x.correct || 0) / n : 0 };
        });
        const withRank = (list, key) => { let prev = null, rank = 0; return list.map((x, i) => { const k = key(x); if (k !== prev) { rank = i + 1; prev = k; } return { ...x, rank }; }); };
        const best = withRank(all.slice().sort((a, b) => b.best - a.best || a.bestAt - b.bestAt || a.sid.localeCompare(b.sid)), x => x.best);
        const acc = withRank(all.filter(x => x.tries >= MIN_ACC).sort((a, b) => b.acc - a.acc || b.correct - a.correct || a.sid.localeCompare(b.sid)), x => Math.round(x.acc * 1000) + '/' + x.correct);
        return { best, acc, minAcc: MIN_ACC };
      },
      resetLB() { LB = {}; save(); },
      // 미리보기의 봇과 테스트용
      _rooms: rooms, _players: players,
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { createEngine };
  else root.EBEngine = { createEngine };
})(this);
