// DODAM ELEMENT BATTLE 서버 — Node.js만 있으면 실행돼요 (추가 설치 없음)
// 실행: node server.js        → 화면에 나온 주소를 패드에서 열기 (한 방에 최대 30명)
// 관리자 창: 주소 뒤에 /admin, 비밀번호는 20731 또는 20905 (바꾸려면 ADMIN_PW=비번1,비번2 node server.js)
// 순위 초기화: 관리자 창의 "순위 초기화" 버튼, 또는 data/leaderboard.json 삭제
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { createEngine } = require('./engine.js');

const PORT = +process.env.PORT || 3000;
const ADMIN_PWS = (process.env.ADMIN_PW || '20731,20905').split(',').map(s => s.trim()).filter(Boolean);
const DATA = path.join(__dirname, 'data'), LBF = path.join(DATA, 'leaderboard.json');

// ── 순위 저장소 ──
// FIREBASE_SERVICE_ACCOUNT 환경변수(서비스 계정 JSON)가 있으면 Firestore에, 없으면 data/leaderboard.json 파일에 저장해요.
let fdb = null;
if (process.env.FIREBASE_SERVICE_ACCOUNT) {
  const admin = require('firebase-admin');
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  fdb = admin.firestore().collection('dodam').doc('leaderboard');
}
let fsBusy = false, fsDirty = null;
function saveFirestore(lb) {           // 저장이 겹치지 않게 한 번에 하나씩, 최신 값만 저장
  fsDirty = JSON.stringify(lb);
  if (fsBusy) return;
  fsBusy = true;
  (async () => {
    while (fsDirty !== null) {
      const v = fsDirty; fsDirty = null;
      try { await fdb.set({ data: v, updatedAt: Date.now() }); }
      catch (e) { console.error('순위 저장 실패(Firestore):', e.message); }
    }
    fsBusy = false;
  })();
}
async function loadFirestore() {
  const snap = await fdb.get();
  return snap.exists ? JSON.parse(snap.data().data || '{}') : {};
}

let E;
async function init() {
  const startLB = fdb ? await loadFirestore() : null;
  console.log(fdb ? '순위 저장소: Firebase Firestore' : '순위 저장소: 파일 (data/leaderboard.json)');
  E = createEngine({
    gameMs: +process.env.GAME_MS || 60000,
    maxPlayers: +process.env.MAX_PLAYERS || 30,
    rnd: n => crypto.randomInt(n),
    id: () => crypto.randomBytes(16).toString('hex'),
    loadLB: () => { if (fdb) return startLB; try { return JSON.parse(fs.readFileSync(LBF, 'utf8')); } catch (e) { return {}; } },
    saveLB: lb => {
      if (fdb) return saveFirestore(lb);
      try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(LBF + '.tmp', JSON.stringify(lb, null, 1)); fs.renameSync(LBF + '.tmp', LBF); }
      catch (e) { console.error('순위 저장 실패:', e.message); }
    },
  });
  setInterval(() => E.tick(), 200);
}

function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function body(req) {
  return new Promise(ok => {
    let b = ''; req.on('data', c => { b += c; if (b.length > 4096) req.destroy(); });
    req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch (e) { ok({}); } });
    req.on('error', () => ok({}));
  });
}
function pwOk(pw) {
  const a = Buffer.from(String(pw || '').trim());
  let ok = false;
  for (const w of ADMIN_PWS) { const b = Buffer.from(w); if (a.length === b.length && crypto.timingSafeEqual(a, b)) ok = true; }
  return ok;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), P = url.pathname;
  try {
    if (req.method === 'GET' && ['/', '/index.html', '/admin', '/admin/'].includes(P)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
    }
    if (req.method === 'GET' && P === '/api/stream') {
      const token = url.searchParams.get('token') || '';
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('retry: 1000\n\n');
      const sink = v => { if (v === null) { try { res.end(); } catch (e) { } return; } try { res.write('data: ' + JSON.stringify(v) + '\n\n'); } catch (e) { } };
      if (!E.connect(token, sink)) { sink(E.GONE); return res.end(); }
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) { } }, 15000);
      req.on('close', () => { clearInterval(ping); E.disconnect(token, sink); });
      return;
    }
    if (req.method === 'POST' && P.startsWith('/api/')) {
      const b = await body(req);
      if (P === '/api/admin/rank' || P === '/api/admin/reset') {
        if (!pwOk(b.pw)) { await new Promise(r => setTimeout(r, 400)); return json(res, 401, { error: '비밀번호가 맞지 않아요.' }); }
        if (P === '/api/admin/reset') { E.resetLB(); return json(res, 200, { ok: true }); }
        return json(res, 200, E.ranking());
      }
      if (P === '/api/join') { const r = E.join(b.name, b.sid, b.room); return json(res, r.token ? 200 : 400, r); }
      const token = String(b.token || '');
      if (P === '/api/ready') return json(res, 200, E.ready(token, !!b.ready));
      if (P === '/api/leave') return json(res, 200, E.leave(token));
      if (P === '/api/answer') return json(res, 200, E.answer(token, String(b.qid || ''), typeof b.pick === 'string' ? b.pick.slice(0, 40) : b.pick));
    }
    res.writeHead(404); res.end();
  } catch (e) { console.error(e); try { json(res, 500, { error: '서버 오류' }); } catch (x) { } }
});
init().then(() => server.listen(PORT, '0.0.0.0', () => {
  console.log('\n⚛  DODAM ELEMENT BATTLE 서버가 켜졌어요. 같은 와이파이의 패드에서 아래 주소를 여세요:\n');
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) console.log('   http://' + a.address + ':' + PORT);
  console.log('   http://localhost:' + PORT + '  (이 컴퓨터에서)');
  console.log('\n   관리자 창(누적 순위): 주소 뒤에 /admin   예) http://localhost:' + PORT + '/admin');
  console.log('   관리자 비밀번호: ' + ADMIN_PWS.join(' 또는 '));
  console.log('\n끄려면 Ctrl + C\n');
}));
