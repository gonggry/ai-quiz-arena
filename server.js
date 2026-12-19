'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');

const game = require('./lib/game');
const cloud = require('./lib/cloud');
const { createMatch } = require('./lib/match');

const PORT = process.env.PORT || 5173;
const HOST = process.env.RACE_HOST || '127.0.0.1';
const PREVIEW = process.env.RACE_PREVIEW === '1' && HOST === '127.0.0.1';
const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'version.json'), 'utf8')).version;
  } catch (e) {
    return 'dev';
  }
})();
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

/* ---------------------------------------------------------------- 会话 */

const sessions = new Map(); // token -> { token, role, seat, name, connected, lastAt }
const captchas = new Map(); // id -> { code, exp }
const streams = new Map(); // token -> Set<res>
let match = null;          // 跨队场次，boot 时创建并注入各队对局实例

function uuid() {
  return crypto.randomUUID();
}

const SESSION_IDLE_MS = 2 * 60 * 60 * 1000;

function purgeStaleSessions() {
  const now = Date.now();
  for (const [token, s] of sessions) {
    if (now - (s.lastAt || 0) > SESSION_IDLE_MS) sessions.delete(token);
  }
}

function presence(teamId) {
  purgeStaleSessions();
  const list = { player: {}, team: false, host: false };
  for (const s of sessions.values()) {
    if (!s.connected) continue;
    if (teamId && s.teamId !== teamId) continue;
    if (s.role === 'player') list.player[s.seat] = s.name;
    if (s.role === 'team') list.team = true;
    if (s.role === 'host') list.host = true;
  }
  return list;
}

/** 会话对应的队伍；总控主持人可用 payload.teamId 或 viewTeamId 指定。 */
function teamIdOf(session, payload) {
  if (session.role === 'host' && session.scope === 'all') {
    const wanted = (payload && payload.teamId) || session.viewTeamId || session.teamId;
    if (wanted && game.getGame(wanted)) return wanted;
  }
  return session.teamId || game.teams[0].id;
}

function gameOf(session, payload) {
  return game.getGame(teamIdOf(session, payload)) || game.getGame(game.teams[0].id);
}

function snapshotFor(session) {
  const g = gameOf(session);
  const state = g.publicState({
    role: session.role === 'team' ? 'team' : session.role,
    seat: session.seat
  });
  state.presence = presence(g.team.id);
  state.viewer = { role: session.role, scope: session.scope || 'team', seat: session.seat || null, name: session.name };
  state.version = VERSION;
  state.teamId = g.team.id;
  state.match = match ? match.status() : null;
  state.versus = match ? match.compare({ host: session.role === 'host', scope: session.scope || 'team' }) : null;
  return state;
}

function broadcast() {
  for (const [token, set] of streams.entries()) {
    const session = sessions.get(token);
    if (!session) continue;
    const payload = JSON.stringify(snapshotFor(session));
    for (const res of set) {
      try {
        res.write(`event: state\ndata: ${payload}\n\n`);
      } catch (e) {
        /* ignore */
      }
    }
  }
}

for (const g of game.instances.values()) g.subscribe(broadcast);

/* ---------------------------------------------------------------- 工具 */

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 4 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        resolve({});
      }
    });
  });
}

function makeCaptcha() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  const id = uuid();
  captchas.set(id, { code, exp: Date.now() + 5 * 60 * 1000 });

  const colors = ['#1e6fd9', '#2f8f6e', '#8a5cd6', '#c2410c'];
  let marks = '';
  for (let i = 0; i < code.length; i++) {
    const x = 14 + i * 23;
    const y = 26 + Math.random() * 6;
    const rot = -18 + Math.random() * 36;
    marks += `<text x="${x}" y="${y}" font-family="Georgia,serif" font-size="26" font-weight="700" fill="${colors[i % 4]}" transform="rotate(${rot} ${x} ${y})">${code[i]}</text>`;
  }
  let lines = '';
  for (let i = 0; i < 4; i++) {
    lines += `<path d="M${Math.random() * 20} ${Math.random() * 40} Q${40 + Math.random() * 40} ${Math.random() * 40} ${100 + Math.random() * 20} ${Math.random() * 40}" stroke="rgba(120,160,220,.45)" fill="none" stroke-width="1.2"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="112" height="40" viewBox="0 0 112 40"><rect width="112" height="40" rx="4" fill="#eef4fd"/>${lines}${marks}</svg>`;
  return { id, image: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') };
}

function verifyCaptcha(id, code) {
  if (!id) return false;
  const rec = captchas.get(id);
  if (!rec) return false;
  captchas.delete(id);
  if (Date.now() > rec.exp) return false;
  return rec.code.toLowerCase() === String(code || '').trim().toLowerCase();
}

function cookieToken(req) {
  const raw = req.headers.cookie || '';
  const hit = raw.split(';').map((v) => v.trim()).find((v) => v.startsWith('race_token='));
  return hit ? decodeURIComponent(hit.slice('race_token='.length)) : '';
}

let authDebug = [];

function authOf(req, query) {
  const header = req.headers['authorization'] || '';
  const custom = req.headers['x-race-token'] || '';
  const token =
    String(custom) ||
    (query && query.token) ||
    cookieToken(req) ||
    header.replace(/^Bearer\s+/i, '') ||
    '';
  const hitSession = sessions.get(token);
  if (!hitSession) {
    authDebug.unshift({
      at: Date.now(),
      got: token ? token.slice(0, 8) : '(empty)',
      via: custom ? 'x-header' : header ? 'authorization' : query && query.token ? 'query' : cookieToken(req) ? 'cookie' : 'none',
      size: sessions.size,
      url: req.url.slice(0, 60)
    });
    authDebug = authDebug.slice(0, 10);
  }
  return hitSession || null;
}

function rememberToken(res, token) {
  res.setHeader('Set-Cookie', `race_token=${encodeURIComponent(token)}; Path=/; Max-Age=86400; SameSite=Lax`);
}

function forgetToken(res) {
  res.setHeader('Set-Cookie', 'race_token=; Path=/; Max-Age=0; SameSite=Lax');
}

/* ---------------------------------------------------------------- 登录 */

function findMemberByPhone(phone) {
  const p = String(phone || '').trim();
  for (const t of game.teams) {
    const m = (t.members || []).find((x) => x.phone === p);
    if (m) return { team: t, member: m };
  }
  return null;
}

function findTeamAccount(account) {
  const acc = String(account || '').trim();
  for (const t of game.teams) {
    if (t.teamAccount && t.teamAccount.account === acc) return t;
  }
  return null;
}

function findHost(account) {
  const acc = String(account || '').trim();
  if (game.superHost && game.superHost.account === acc) return { scope: 'all', host: game.superHost, team: game.teams[0] };
  for (const t of game.teams) {
    if (t.host && t.host.account === acc) return { scope: 'team', host: t.host, team: t };
  }
  return null;
}

async function handleLogin(res, body) {
  const mode = body.mode || 'phone';

  if (!verifyCaptcha(body.captchaId, body.captcha)) {
    return json(res, 400, { error: '验证码错误或已过期，请重新获取', field: 'captcha' });
  }

  if (mode === 'phone') {
    const hit = findMemberByPhone(body.phone);
    if (!hit || hit.member.password !== body.password) {
      return json(res, 400, { error: '手机号或密码不正确', field: 'password' });
    }
    const token = uuid();
    sessions.set(token, { token, role: 'player', seat: hit.member.seat, name: hit.member.name, teamId: hit.team.id, connected: false, lastAt: Date.now() });
    rememberToken(res, token);
    return json(res, 200, { token, role: 'player', seat: hit.member.seat, name: hit.member.name, teamId: hit.team.id, team: hit.team.name, redirect: '/room' });
  }

  if (mode === 'team') {
    const t = findTeamAccount(body.account);
    if (!t || t.teamAccount.password !== body.password) {
      return json(res, 400, { error: '学工号/团队账号或密码不正确', field: 'password' });
    }
    const token = uuid();
    sessions.set(token, {
      token,
      role: 'team',
      seat: null,
      name: t.name,
      teamId: t.id,
      connected: false,
      lastAt: Date.now()
    });
    rememberToken(res, token);
    return json(res, 200, { token, role: 'team', name: t.name, teamId: t.id, team: t.name, redirect: '/room' });
  }

  if (mode === 'host') {
    const hit = findHost(body.account);
    if (!hit || hit.host.password !== body.password) {
      return json(res, 400, { error: '主持人账号或密码不正确', field: 'password' });
    }
    const token = uuid();
    sessions.set(token, {
      token, role: 'host', seat: null, name: hit.host.name,
      teamId: hit.team.id, scope: hit.scope, viewTeamId: hit.team.id,
      connected: false, lastAt: Date.now()
    });
    rememberToken(res, token);
    return json(res, 200, { token, role: 'host', name: hit.host.name, scope: hit.scope, teamId: hit.team.id, team: hit.team.name, redirect: '/host' });
  }

  return json(res, 400, { error: '未知的登录方式' });
}

/* ---------------------------------------------------------------- 动作分发 */

function handleAction(session, body) {
  const type = body.type;
  if (typeof type !== 'string') return { error: '缺少有效操作类型' };
  const p = body.payload || {};

  const isHost = session.role === 'host';
  const isTeam = session.role === 'team';
  const isPlayer = session.role === 'player';
  const g = gameOf(session, p);

  // 两队实时对抗：仅总控主持人可创建/开赛/重置/暂停；队员端与单队控场动作不得绕过统一调度。
  if (type.startsWith('match.')) {
    if (!isHost || session.scope !== 'all') return { error: '仅总控主持人可管理两队实时对抗' };
    const name = type.slice(6);
    if (name === 'mode') return match.configure(p.mode);
    if (name === 'start') return match.start(p);
    if (name === 'reset') return match.reset();
    if (name === 'pause') return match.pause();
    if (name === 'resume') return match.resume();
    if (name === 'skip') return match.skipSwitch();
    return { error: '未知操作' };
  }
  // 选中对抗模式但尚未开赛时同样锁定单队操作，避免队员抢先开赛破坏同卷同时钟。
  if (match && match.status().mode === 'versus') {
    if (type === 'room.start' || type === 'room.configure' || type === 'room.reset') {
      return { error: '两队实时对抗由总控统一开赛与调度，不能在队员端单独操作本队' };
    }
    if (type.startsWith('host.')) {
      const blocked = ['start', 'reset', 'pause', 'resume', 'nextPhase', 'buzzOpen', 'buzzLock', 'buzzNext', 'aiAllow', 'aiFinish', 'settings', 'roster'];
      if (blocked.includes(type.slice(5))) return { error: '两队实时对抗由场次统一调度，请在「两队实时对抗」面板操作' };
    }
  }

  if (type === 'host.view') {
    if (!isHost) return { error: '仅主持人可执行该操作' };
    if (session.scope !== 'all') return { error: '仅总控主持人可切换队伍' };
    const id = String(p.teamId || '');
    if (!game.getGame(id)) return { error: '队伍不存在' };
    session.viewTeamId = id;
    session.teamId = id;
    broadcast();
    return { ok: true, teamId: id };
  }

  if (type.startsWith('host.')) {
    if (!isHost) return { error: '仅主持人可执行该操作' };
    const fn = g.hostActions[type.slice(5)];
    if (!fn) return { error: '未知操作' };
    return fn(p);
  }

  if (type === 'room.start') {
    if (isHost) return g.hostActions.start(p);
    if (isPlayer) return g.startForSeat(session.seat, p);
    if (isTeam) return g.startAuto(presence(g.team.id).host, p);
    return { error: '无权操作' };
  }

  if (type === 'room.seat') return { error: '席位由登录账号固定，不支持改选' };

  if (type === 'room.configure' && (isPlayer || isTeam)) return g.configure(p);
  if (type === 'room.shuffle' && (isPlayer || isTeam)) return g.hostActions.shuffle(p);
  if (type === 'room.shuffleRefresh' && (isPlayer || isTeam)) return g.hostActions.shuffleRefresh();
  if (type === 'room.reset' && (isPlayer || isTeam || isHost)) return g.resetFinished();
  if (type === 'room.resume' && (isPlayer || isTeam)) {
    if (!g.state.settings.autoAdvance) return { error: '人工控场模式请由主持人继续' };
    return g.hostActions.resume();
  }
  if (type === 'draft.save' && (isPlayer || isTeam)) return g.saveDraft(isPlayer ? session.seat : 'team', p.qid, p.choice);
  if (type === 'relay.skip' && isPlayer) return g.relayNext(session.seat, p.qid, [], true);
  if (type === 'ai.skip' && isTeam) return g.aiAnswer('team', p.qid, [], true);
  if (type === 'ai.finish' && isTeam) return g.aiSubmit(p.qid, p.choice);
  if (type === 'buzzer.pass' && isTeam) return g.buzzerPass(p.qid);

  if (type === 'relay.begin' || type === 'relay.submit' || type === 'relay.next' || type === 'relay.jump') {
    if (!isPlayer) return { error: '个人接力需使用个人账号（手机号）登录' };
    if (type === 'relay.begin') return g.beginSeat(session.seat);
    if (type === 'relay.next') return g.relayNext(session.seat, p.qid, p.choice);
    if (type === 'relay.jump') return g.relayJump(session.seat, p.index);
    return g.relaySubmit(session.seat, p.qid, p.choice);
  }

  if (type === 'relay.answer') {
    if (!isPlayer) return { error: '个人接力需使用个人账号（手机号）登录' };
    return g.relayAnswer(session.seat, p.qid, p.choice);
  }

  if (type === 'buzzer.press') {
    if (!isTeam) return { error: '抢答需使用团队账号登录' };
    return g.buzzerPress('team');
  }

  if (type === 'buzzer.answer') {
    if (!isTeam) return { error: '抢答需使用团队账号登录' };
    return g.buzzerAnswer('team', p.qid, p.choice);
  }

  if (type === 'ai.answer') {
    if (!isTeam) return { error: 'AI 专项需使用团队账号登录' };
    return g.aiAnswer('team', p.qid, p.choice);
  }

  return { error: '未知操作' };
}

/* ---------------------------------------------------------------- 路由 */

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = decodeURIComponent(parsed.pathname);
  const query = parsed.query;

  if (pathname === '/preview' && PREVIEW) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(path.join(PUBLIC_DIR, 'preview.html')));
  }
  if (pathname === '/preview' || pathname === '/preview.html') {
    res.writeHead(404).end('Not found');
    return;
  }

  if (pathname.startsWith('/api/')) {
    return handleApi(req, res, pathname, query);
  }

  // 静态资源
  let file = pathname === '/' ? '/login.html' : pathname === '/room' ? '/app.html' : pathname === '/host' ? '/host.html' : pathname;
  if (file === '/practice') file = '/app.html#practice';
  const full = path.join(PUBLIC_DIR, file.split('#')[0]);
  if (!full.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(full, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('页面不存在');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(buf);
  });
});

async function handleApi(req, res, pathname, query) {
  if (pathname === '/api/preview-login' && req.method === 'POST' && PREVIEW) {
    const body = await readBody(req);
    const seat = ['01', '02', '03'].includes(body.seat) ? body.seat : null;
    const role = ['team', 'host'].includes(body.role) ? body.role : seat ? 'player' : null;
    if (!role) return json(res, 400, { error: '请选择预览身份' });
    const token = uuid();
    // 预览可指定队伍，便于同时打开甲队与乙队演示同场对抗。
    const teamId = body.teamId && game.getGame(body.teamId) ? body.teamId : game.teams[0].id;
    const picked = game.getGame(teamId);
    const name = role === 'host' ? '预览总控主持人' : role === 'team' ? (picked ? picked.team.name : '训练团队') : seat + '号选手';
    sessions.set(token, { token, role, seat, name, teamId, scope: role === 'host' ? 'all' : 'team', viewTeamId: teamId, connected: false, lastAt: Date.now() });
    return json(res, 200, { token, role, seat, teamId, redirect: role === 'host' ? '/host' : '/room' });
  }
  const pathToken = pathname.match(/^\/api\/stream\/([^/]+)$/);
  if (pathToken) {
    query.token = decodeURIComponent(pathToken[1]);
    pathname = '/api/stream';
  }

  if (pathname === '/api/ping' && req.method === 'GET') {
    return json(res, 200, {
      pid: process.pid,
      uptime: Math.round(process.uptime()),
      sessions: sessions.size,
      captchas: captchas.size,
      phase: game.state.phase,
      teams: game.teams.map((t) => {
        const g = game.getGame(t.id);
        return { id: t.id, name: t.name, phase: g.state.phase, paused: g.state.paused };
      }),
      version: VERSION,
      cloud: game.cloudStatus(),
      match: match ? match.status() : null,
      startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString()
    });
  }

  if (pathname === '/api/captcha' && req.method === 'GET') {
    return json(res, 200, makeCaptcha());
  }

  if (pathname === '/api/login' && req.method === 'POST') {
    const body = await readBody(req);
    return handleLogin(res, body);
  }

  const session = authOf(req, query);

  if (pathname === '/api/me' && req.method === 'GET') {
    if (!session) return json(res, 401, { error: '未登录' });
    const g = gameOf(session);
    const member = session.role === 'player' ? g.team.members.find((m) => m.seat === session.seat) : null;
    return json(res, 200, {
      role: session.role,
      scope: session.scope || 'team',
      teamId: g.team.id,
      seat: session.seat,
      name: session.name,
      phone: member ? member.phone : '',
      team: { id: g.team.id, name: g.team.name, school: g.team.school, track: g.team.track, code: g.team.code }
    });
  }

  if (pathname === '/api/teams' && req.method === 'GET') {
    if (!session || session.role !== 'host') return json(res, 403, { error: '仅主持人可查看队伍列表' });
    return json(res, 200, {
      scope: session.scope || 'team',
      match: match ? match.status() : null,
      current: teamIdOf(session, null),
      items: game.teams.map((t) => {
        const g = game.getGame(t.id);
        return { id: t.id, name: t.name, code: t.code, phase: g.state.phase, paused: g.state.paused };
      })
    });
  }

  if (!session) return json(res, 401, { error: '登录已失效，请重新登录' });

  if (pathname === '/api/state' && req.method === 'GET') {
    return json(res, 200, snapshotFor(session));
  }

  if (pathname === '/api/match' && req.method === 'GET') {
    return json(res, 200, {
      status: match ? match.status() : null,
      versus: match ? match.compare({ host: session.role === 'host', scope: session.scope || 'team' }) : null
    });
  }

  if (pathname === '/api/stream' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 2000\n\n');

    session.connected = true;
    session.lastAt = Date.now();
    if (!streams.has(session.token)) streams.set(session.token, new Set());
    streams.get(session.token).add(res);
    res.write(`event: state\ndata: ${JSON.stringify(snapshotFor(session))}\n\n`);
    broadcast();

    const ping = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch (e) {
        /* ignore */
      }
    }, 20000);

    req.on('close', () => {
      clearInterval(ping);
      const set = streams.get(session.token);
      if (set) {
        set.delete(res);
        if (!set.size) streams.delete(session.token);
      }
      session.connected = streams.has(session.token);
      broadcast();
    });
    return;
  }

  if (pathname === '/api/action' && req.method === 'POST') {
    const body = await readBody(req);
    const result = handleAction(session, body);
    if (result && result.error) return json(res, 400, result);
    return json(res, 200, result || { ok: true });
  }

  if (pathname === '/api/practice' && req.method === 'GET') {
    if (['relay', 'buzzer', 'ai'].includes(gameOf(session).state.phase)) return json(res, 409, { error: '正式模拟进行中，请结束本场后进入自由练习' });
    const role = session.role;
    if (role === 'host' || role === 'player' || role === 'team') {
      const items = game.listQuestions().filter((q) => q.enabled);
      return json(res, 200, { total: items.length, items });
    }
    return json(res, 403, { error: '无权访问' });
  }

  if (pathname === '/api/history' && req.method === 'GET') {
    if (session.role !== 'host') return json(res, 403, { error: '仅主持人可查看历史成绩' });
    const g = gameOf(session); return json(res, 200, { items: await g.listResults(20), cloud: g.cloudStatus() });
  }

  if (pathname === '/api/questions' && req.method === 'GET') {
    if (session.role !== 'host') return json(res, 403, { error: '仅主持人可查看完整题库' });
    return json(res, 200, { items: game.listQuestions(), bank: { total: game.listQuestions().length } });
  }

  if (pathname === '/api/questions/bundled' && req.method === 'GET') {
    if (session.role !== 'host') return json(res, 403, { error: '仅主持人可管理题库' });
    return json(res, 200, game.bundledQuestions());
  }

  if (pathname === '/api/questions/import' && req.method === 'POST') {
    if (session.role !== 'host') return json(res, 403, { error: '仅主持人可导入题库' });
    if (game.anyRunning()) {
      return json(res, 400, { error: '对局进行中不可替换题库，请先重置对局' });
    }
    const body = await readBody(req);
    const result = await game.importQuestions(body.items, { mode: body.mode || 'append', source: body.source, aiScope:body.aiScope });
    if (result.error) return json(res, 400, result);
    return json(res, 200, result);
  }

  if (pathname === '/api/questions/clear' && req.method === 'POST') {
    if (session.role !== 'host') return json(res, 403, { error: '仅主持人可清空题库' });
    const result = game.clearBank();
    return json(res, result.error ? 400 : 200, result);
  }

  if (pathname === '/api/logout' && req.method === 'POST') {
    forgetToken(res);
    session.connected = false;
    sessions.delete(session.token);
    const set = streams.get(session.token);
    if (set) {
      set.forEach((r) => {
        try {
          r.end();
        } catch (e) {}
      });
      streams.delete(session.token);
    }
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: '接口不存在' });
}

/* 每秒推进各队时间轴 */
setInterval(() => {
  let changed = false;
  // 场次先推进（统一放行环节、发题、裁决），再让各队 tick 处理本队超时。
  if (match) changed = !!match.tick() || changed;
  for (const g of game.instances.values()) {
    if (g.tick(presence(g.team.id).host)) changed = true;
  }
  if (changed) return;
  for (const g of game.instances.values()) {
    const phase = g.state.phase;
    if (phase !== 'idle' && phase !== 'finished') { broadcast(); break; }
  }
}, 1000);

(async function boot() {
  cloud.init();
  match = createMatch({
    games: game.instances,
    teamIds: game.teams.slice(0, 2).map((t) => t.id),
    cloud,
    now: () => Date.now()
  });
  for (const g of game.instances.values()) g.setMatch(match);
  match.subscribe(broadcast);
  for (const g of game.instances.values()) {
    const teamId = g.team.id;
    g.setSnapshotExtra(() => ({
      sessions: Array.from(sessions.values()).filter((x) => x.teamId === teamId).map((x) => ({
        token: x.token,
        role: x.role,
        seat: x.seat,
        name: x.name,
        teamId: x.teamId
      }))
    }));
  }

  let restored = false;
  for (const g of game.instances.values()) {
    try {
      const res = await g.hydrate();
      restored = !!res.restored || restored;
      (res.sessions || []).forEach((x) => {
        if (x && x.token && !sessions.has(x.token)) {
          sessions.set(x.token, Object.assign({ teamId: g.team.id }, x, { connected: false, lastAt: Date.now() }));
        }
      });
    } catch (e) {
      console.error('[cloud] 初始化失败，退回本地数据:', e.message);
    }
  }

  try {
    restored = (await match.hydrate()) || restored;
  } catch (e) {
    console.error('[match] 场次恢复失败，回到训练模式:', e.message);
  }

  server.listen(PORT, HOST, () => {
    console.log(`[AI+信息素养 · 极速对抗] 服务已启动: http://127.0.0.1:${server.address().port} cloud=${cloud.status().mode} restored=${restored}`);
  });
})();
