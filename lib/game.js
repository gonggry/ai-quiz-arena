'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cloud = require('./cloud');
const BankImport = require('../public/assets/question-import');
const Opponents = require('./opponents');
const DATA_DIR = process.env.RACE_DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const Q_FILE = path.join(DATA_DIR, 'questions.json');
const A_FILE = path.join(DATA_DIR, 'accounts.json');
const H_FILE = path.join(DATA_DIR, 'history.json');
const SNAP_FILE = path.join(DATA_DIR, 'state.json');
const META_FILE = path.join(DATA_DIR, 'question-metadata.json');
const bundledData = path.join(__dirname, '..', 'data');
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; } };
const SCORE_BY_TYPE = { single: 2.5, multi: 4, judge: 1 };
const TYPE_ALIAS = { single: 'single', '单选': 'single', '单选题': 'single', multi: 'multi', '多选': 'multi', '多选题': 'multi', judge: 'judge', '判断': 'judge', '判断题': 'judge' };
const PHASE_ORDER = ['relay', 'buzzer', 'ai'];
const MODES = ['full', 'relay', 'relay01', 'relay02', 'relay03', 'buzzer', 'ai'];
/**
 * 11.6《极速对抗流程须知》是唯一口径（ai14 起固定，不再提供切换）：
 * 抢答 10 题，每题「15 秒准备 + 60 秒作答」= 750 秒（12 分 30 秒），总时长 40 分 30 秒。
 * 接力→抢答预留 5 分钟切换团队账号，抢答→AI 专项预留 5 分 30 秒；
 * 切换窗口由跨队场次调度，不计入任何一队的环节答题时长。两队实时对抗同样走这套。
 */
const DEFAULT_SETTINGS = Object.freeze({
  totalSeconds: 2430, relaySeconds: 1080, seatSeconds: 360, buzzerSeconds: 750,
  aiSeconds: 600, roundSeconds: 60, mode: 'full', autoAdvance: true,
  rankMode: 'simulated', opponentCount: 83, seed: '',
  // 题目乱序：开赛前可开关，每换一次顺序 shuffleSalt 递增，只改题序不改题目集合。
  shuffle: false, shuffleSalt: 0
});
const FLOW_SETTINGS = Object.freeze({ readingSeconds: 15, switchRelaySeconds: 300, switchBuzzerSeconds: 330, flow: 'official' });
// 国赛：第 1、2 名队员交卷后各有 3 秒交接倒计时（共 6 秒），不计入 18 分钟接力总时长。
const HANDOFF_MS = 3000;

/* ---------------------------------------------------------------- 队伍 */

/** 兼容两种账号文件：新结构 { teams:[...] } 与旧结构 { team, host, members, teamAccount }。 */
function normalizeTeams(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  if (Array.isArray(src.teams) && src.teams.length) {
    return src.teams.map((t, i) => ({
      id: String(t.id || ('team' + (i + 1))),
      name: t.name || ('队伍' + (i + 1)),
      code: t.code || '',
      school: t.school || '',
      track: t.track || '',
      members: Array.isArray(t.members) ? t.members : [],
      teamAccount: t.teamAccount || null,
      host: t.host || null
    }));
  }
  return [{
    id: String(src.id || 'team1'),
    name: (src.team && src.team.name) || '训练队',
    code: (src.team && src.team.code) || '',
    school: (src.team && src.team.school) || '',
    track: (src.team && src.team.track) || '',
    members: Array.isArray(src.members) ? src.members : [],
    teamAccount: src.teamAccount || null,
    host: src.host || null
  }];
}

const rawAccounts = readJson(A_FILE, readJson(path.join(bundledData, 'accounts.json'), {}));
let teams = normalizeTeams(rawAccounts);
let superHost = rawAccounts && rawAccounts.superHost ? rawAccounts.superHost : (teams[0] && teams[0].host) || null;

function saveTeams() {
  fs.writeFileSync(A_FILE, JSON.stringify({ teams, superHost }, null, 2));
}
function teamById(id) {
  return teams.find((t) => t.id === id) || null;
}
function teamKeyOf(team) {
  return teams.findIndex((t) => t.id === team.id) + 1;
}

/* ---------------------------------------------------------------- 题库（全局共享） */

const packagedBank = readJson(path.join(bundledData, 'questions.json'), { source: '题库未加载', items: [] });
let bank = readJson(Q_FILE, packagedBank);
// Keep locally imported questions between sessions.
if (!Array.isArray(bank.items)) bank = packagedBank;
if (packagedBank.dataset?.sha256 && bank.dataset?.sha256 === packagedBank.dataset.sha256 && bank.authority === 'cloud') bank.authority = 'local';
let metadata = Object.assign(Object.fromEntries((bank.items || []).map(q => [q.id, q])), readJson(META_FILE, {}));
let qIndex = new Map();

function normalizeAnswer(type, value) {
  let a = Array.isArray(value) ? value : value == null ? [] : String(value).trim().toUpperCase().split(/[,，\s、/|]+/);
  if (a.length === 1 && /^[A-Z]{2,}$/.test(a[0]) && type === 'multi') a = a[0].split('');
  a = a.map(v => String(v).trim().toUpperCase()).filter(Boolean);
  if (type === 'judge') a = a.map(v => ['正确', '对', '是', 'TRUE', 'T', '√', '✓', 'A'].includes(v) ? 'A' : ['错误', '错', '否', 'FALSE', 'F', '×', '✗', 'B'].includes(v) ? 'B' : v);
  return [...new Set(a)].sort();
}
function normalizeItem(raw, i) {
  if (!raw) return null;
  const type = TYPE_ALIAS[String(raw.type || '').trim()];
  const stem = String(raw.stem || raw.question || '').trim();
  if (!type || !stem) return null;
  let options = Array.isArray(raw.options) ? raw.options.map((o, j) => ({ key: String(o.key || 'ABCDEFGH'[j]).toUpperCase(), text: String(o.text || '').trim() })) :
    ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].filter(k => String(raw['option' + k] || '').trim()).map(k => ({ key: k, text: String(raw['option' + k]).trim() }));
  if (type === 'judge' && !options.length) options = [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }];
  const answer = normalizeAnswer(type, raw.answer);
  // 缺答案的原始记录只能在显式禁用时保留，不能进入抽题池。
  if (options.length < 2 || options.some(o => !o.text) || new Set(options.map(o => o.key)).size !== options.length ||
    (!answer.length && raw.enabled !== false) || !answer.every(k => options.some(o => o.key === k)) || (type !== 'multi' && answer.length > 1)) return null;
  const mod = ['relay', 'buzzer', 'ai', 'shared'].includes(raw.module) ? raw.module :
    ({ '个人接力': 'relay', '接力': 'relay', '团队抢答': 'buzzer', '抢答': 'buzzer', 'AI专项': 'ai', 'AI': 'ai', '通用': 'shared', '共用题库': 'shared' })[String(raw.module || '').trim()];
  if (!mod) return null;
  const id = String(raw.id || crypto.randomUUID());
  const meta = metadata[id] || {};
  return {
    id, module: mod, type, stem, options, answer, score: SCORE_BY_TYPE[type],
    analysis: String(raw.analysis || raw.explain || '').trim(), difficulty: String(raw.difficulty || '中'), enabled: raw.enabled !== false,
    knowledgeModule: String(raw.knowledgeModule || meta.knowledgeModule || ''), sourceUrl: String(raw.sourceUrl || meta.sourceUrl || ''),
    knowledgePoint: String(raw.knowledgePoint || meta.knowledgePoint || ''),
    aiRelated: typeof raw.aiRelated === 'boolean' ? raw.aiRelated : typeof meta.aiRelated === 'boolean' ? meta.aiRelated : BankImport.isAIRelated({ ...meta, ...raw, module: mod }),
    sourcePaper: String(raw.sourcePaper || meta.sourcePaper || ''), collectedAt: String(raw.collectedAt || meta.collectedAt || ''),
    collectionNote: String(raw.collectionNote || meta.collectionNote || ''), provenance: raw.provenance || meta.provenance || null,
    sourceName: String(raw.sourceName || meta.sourceName || '未提供来源'), verifiedAt: String(raw.verifiedAt || meta.verifiedAt || ''),
    origin: String(raw.origin || meta.origin || '待核验练习题')
  };
}
function setBank(items) { bank.items = (items || []).map(normalizeItem).filter(Boolean); qIndex = new Map(bank.items.map(q => [q.id, q])); }
setBank(bank.items || []);
function poolFor(module) {
  return bank.items.filter(q => q.enabled && (q.module === module || q.module === 'shared' && (module !== 'ai' || bank.aiScope === 'all' || q.aiRelated)));
}
function bankCoverage() {
  const counts = {}; for (const m of PHASE_ORDER) { counts[m] = { single: 0, multi: 0, judge: 0 }; poolFor(m).forEach(q => counts[m][q.type]++); }
  return counts;
}
function saveBank() {
  bank.updatedAt = new Date().toISOString(); fs.writeFileSync(Q_FILE, JSON.stringify(bank, null, 2));
  metadata = Object.fromEntries(bank.items.map(q => [q.id, { sourceName: q.sourceName, sourceUrl: q.sourceUrl, verifiedAt: q.verifiedAt, knowledgeModule: q.knowledgeModule, knowledgePoint: q.knowledgePoint, origin: q.origin, aiRelated: q.aiRelated, sourcePaper: q.sourcePaper, collectedAt: q.collectedAt, collectionNote: q.collectionNote, provenance: q.provenance }]));
  fs.writeFileSync(META_FILE, JSON.stringify(metadata, null, 2));
}

/* ---------------------------------------------------------------- 对局实例 */

const instances = new Map();

/** 本场首棒席位：relay0X 专项为对应号位，buzzer／ai 无接力。 */
function firstSeatFor(mode) {
  if (/^relay0[123]$/.test(mode)) return mode.slice(-2);
  if (mode === 'buzzer' || mode === 'ai') return null;
  return '01';
}

function createGame(team, opts = {}) {
  const key = opts.key || 1;
  const snapFile = key === 1 ? SNAP_FILE : path.join(DATA_DIR, 'state-' + team.id + '.json');
  // 对抗场次由 match 提供共享时基；训练模式仍按本队暂停累计独立计时。
  let match = opts.match || null;
  let settings = { ...DEFAULT_SETTINGS };
  let hostOnline = false;
  const listeners = new Set();
  let saveTimer;
  let snapshotExtra = () => ({});
  let state;

  const wallNow = () => Date.now();
  function stamp() {
    if (match && match.isVersus()) return match.clock();
    return wallNow() - (state ? state.pauseTotal || 0 : 0) - (state && state.paused ? wallNow() - state.pauseAt : 0);
  }
  function freshState() {
    return {
      schema: 2, id: crypto.randomUUID(), phase: 'idle', paused: false, pauseAt: 0, pauseTotal: 0, startedAt: 0, finishedAt: 0,
      awaitingMatch: '', pauseReason: '',
      settings: { ...settings, ...FLOW_SETTINGS }, sequence: [], position: 0, paper: { relay: { '01': [], '02': [], '03': [] }, buzzer: [], ai: [] },
      relay: { currentSeat: '01', order: ['01', '02', '03'], seats: {}, startedAt: 0, accum: 0, handoffSeat: '', handoffUntil: 0 },
      buzzer: { status: 'idle', roundIndex: 0, openedAt: 0, readingUntil: 0, closedAt: 0, result: null, history: [], records: {}, opponents: [], model: null, startedAt: 0, accum: 0 },
      // readyUntil：国赛平台放行 AI 专项后先走 15 秒准备倒计时，倒计时结束才显示题目。
      ai: { allowed: false, index: 0, readyUntil: 0, records: {}, answers: {}, revealed: false, startedAt: 0, accum: 0 },
      score: { relay: 0, buzzer: 0, ai: 0 }, autoAt: 0, log: []
    };
  }
  state = freshState();

  function pushLog(text) { state.log.unshift({ at: wallNow(), text }); state.log = state.log.slice(0, 60); }
  function durationFor(name) { return state.settings[name + 'Seconds'] * 1000; }
  function elapsedFor(name) { const m = state[name]; return (m.accum || 0) + (m.startedAt ? Math.max(0, stamp() - m.startedAt) : 0); }
  function remainingFor(name) { return Math.max(0, durationFor(name) - elapsedFor(name)); }
  function startModule(name) { state[name].startedAt = stamp(); state[name].accum = 0; }
  function freeze(name) { if (!PHASE_ORDER.includes(name)) return; const m = state[name]; m.accum = elapsedFor(name); m.startedAt = 0; }
  function seededRandom(seed) {
    let n = 2166136261; for (const c of seed) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
    return () => { n += 0x6D2B79F5; let t = n; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }
  function requirements() {
    const spec = { single: 4, multi: 3, judge: 3 };
    return {
      relay: state.relay.order.reduce((o, s) => { o[s] = s === '03' ? { ...spec } : { single: 3, multi: 1, judge: 1 }; return o; }, {}),
      buzzer: { ...spec }, ai: { ...spec }
    };
  }
  function buildPaper() {
    const mode = state.settings.mode;
    state.sequence = mode === 'full' ? [...PHASE_ORDER] : [mode.startsWith('relay') ? 'relay' : mode];
    state.relay.order = /^relay0[123]$/.test(mode) ? [mode.slice(-2)] : ['01', '02', '03'];
    state.relay.currentSeat = state.relay.order[0];
    const rng = seededRandom(state.settings.seed);
    const req = requirements(), used = new Set(), usedStems = new Set();
    function pick(module, counts) {
      const picked = [];
      // 题型按附件二列示顺序发放，只在同一题型的候选中随机抽题。
      for (const type of ['multi', 'single', 'judge']) {
        const pool = poolFor(module).filter(q => q.type === type && !used.has(q.id) && !usedStems.has(BankImport.fingerprint(q)));
        for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1));[pool[i], pool[j]] = [pool[j], pool[i]]; }
        const take = [], seen = new Set();
        for (const q of pool) { const key2 = BankImport.fingerprint(q); if (seen.has(key2)) continue; seen.add(key2); take.push(q); if (take.length === counts[type]) break; }
        if (take.length < counts[type]) throw Error(module + ' 模块' + ({ single: '单选', multi: '多选', judge: '判断' })[type] + '题不足：还需 ' + (counts[type] - take.length) + ' 题，请导入同模块题目');
        take.forEach(q => { picked.push(q.id); used.add(q.id); usedStems.add(BankImport.fingerprint(q)); });
      }
      return picked;
    }
    // 先保留AI专项所需题目，再从共用池抽接力与抢答，防止少量AI题被提前占用。
    if (state.sequence.includes('ai')) state.paper.ai = pick('ai', req.ai);
    if (state.sequence.includes('relay')) {
      state.relay.order.forEach(s => {
        state.paper.relay[s] = pick('relay', req.relay[s]);
        state.relay.seats[s] = { started: false, finished: false, index: 0, startedAt: 0, finishedAt: 0, budgetMs: 0, records: {}, answers: {}, timeUsed: 0, score: 0 };
      });
    }
    if (state.sequence.includes('buzzer')) state.paper.buzzer = pick('buzzer', req.buzzer);
    // 题序乱序用独立随机源：抽题仍用原 seed，保证「换一种顺序」不换题目；
    // 只有 shuffleSalt 变化时才产生新的排列。默认关闭，保持多选→单选→判断。
    if (state.settings.shuffle) {
      const srng = seededRandom(state.settings.seed + '|shuffle|' + (state.settings.shuffleSalt || 0));
      const mix = (arr) => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(srng() * (i + 1));[arr[i], arr[j]] = [arr[j], arr[i]]; } };
      if (state.sequence.includes('relay')) state.relay.order.forEach(s => mix(state.paper.relay[s] || []));
      if (state.sequence.includes('buzzer')) mix(state.paper.buzzer);
      if (state.sequence.includes('ai')) mix(state.paper.ai);
    }
  }
  function maxScore() { return [...Object.values(state.paper.relay).flat(), ...state.paper.buzzer, ...state.paper.ai].reduce((v, id) => v + qIndex.get(id).score, 0); }
  function judge(id, choice) { const q = qIndex.get(id), a = q && normalizeAnswer(q.type, choice); return !!(q && a.length === q.answer.length && a.every(k => q.answer.includes(k))); }
  function validChoice(id, choice) { const q = qIndex.get(id), a = q && normalizeAnswer(q.type, choice); return !!(a && a.length && (q.type === 'multi' || a.length === 1) && a.every(k => q.options.some(o => o.key === k))); }
  function openRecord(records, id) { if (id && !records[id]) records[id] = { qid: id, openedAt: stamp(), submittedAt: 0, choice: [], status: 'opened', gained: 0, timeMs: 0 }; }
  function settle(records, id, choice, penalty, status2) {
    const r = records[id]; if (!r || r.status !== 'opened') return;
    const q = qIndex.get(id), a = normalizeAnswer(q.type, choice);
    r.choice = a; r.submittedAt = stamp(); r.timeMs = Math.max(0, stamp() - r.openedAt);
    r.status = status2 || (judge(id, a) ? 'correct' : 'wrong');
    r.gained = r.status === 'correct' ? q.score : penalty ? -q.score : 0;
  }
  function recalc() {
    state.score.relay = Object.values(state.relay.seats).reduce((a, s) => a + Object.values(s.records).reduce((v, r) => v + r.gained, 0), 0);
    state.score.buzzer = Object.values(state.buzzer.records).reduce((a, r) => a + r.gained, 0);
    state.score.ai = Object.values(state.ai.records).reduce((a, r) => a + r.gained, 0);
    for (const s of Object.values(state.relay.seats)) s.score = Object.values(s.records).reduce((a, r) => a + r.gained, 0);
  }
  function totalScore() { return state.score.relay + state.score.buzzer + state.score.ai; }
  function seatRemaining(seat) {
    const s = state.relay.seats[seat]; if (!s || s.finished) return 0;
    if (!s.started) return seatBudget(seat);
    return Math.max(0, Math.min(s.budgetMs - (stamp() - s.startedAt), remainingFor('relay')));
  }
  function seatBudget(seat) {
    const base = state.settings.seatSeconds * 1000;
    const bonus = seat === '03' ? ['01', '02'].reduce((a, k) => { const s = state.relay.seats[k]; return a + (s && s.finished ? Math.max(0, base - s.timeUsed * 1000) : 0); }, 0) : 0;
    return Math.min(base + bonus, remainingFor('relay'));
  }
  function startGame(options = {}) {
    if (state.phase !== 'idle') return { error: '请先结束或重置本场' };
    const previous = state;
    state = freshState();
    for (const k of ['mode', 'autoAdvance', 'rankMode', 'seed', 'shuffle', 'shuffleSalt']) if (options[k] !== undefined) state.settings[k] = options[k];
    if (!MODES.includes(state.settings.mode)) { state = previous; return { error: '训练模式无效' }; }
    state.settings.rankMode = ['timing', 'simulated', 'versus'].includes(state.settings.rankMode) ? state.settings.rankMode : 'simulated';
    // 11.6 是唯一口径；旧客户端请求里残留的 flow 参数一律忽略。
    state.settings.autoAdvance = state.settings.autoAdvance !== false;
    state.settings.seed = String(state.settings.seed || crypto.randomBytes(6).toString('hex')).slice(0, 64);
    try { buildPaper(); } catch (e) { state = previous; return { error: e.message }; }
    // 接力总时长一律由棒数推导（每棒 6 分钟），不复用上一场留下的值：
    // 单席专项（relay01/02/03）会把 relaySeconds 改成 360 秒，这份值经快照恢复会
    // 泄漏到下一场完整模拟，把 18 分钟的三棒接力截成 6 分钟，02、03 号还没起表就被判到时。
    state.settings.relaySeconds = state.settings.seatSeconds * state.relay.order.length;
    state.settings.totalSeconds = state.sequence.reduce((a, m) => a + state.settings[m + 'Seconds'], 0);
    state.startedAt = stamp(); state.position = 0;
    enterPhase(state.sequence[0]); pushLog('训练开赛 · ' + state.settings.seed);
    emit(); flushSave(); return { ok: true };
  }
  function startForSeat(seat, options = {}) {
    if (state.phase !== 'idle') return { error: '比赛已经开始，请刷新查看当前题目；接力由系统自动切换并起表' };
    const mode = options.mode === undefined ? state.settings.mode : options.mode;
    if (!MODES.includes(mode)) return { error: '训练模式无效' };
    const first = firstSeatFor(mode);
    if (!first) return { error: '本场训练范围不含个人接力，请调整训练范围或改用团队账号' };
    if (first !== seat) return { error: '本场从 ' + first + ' 号开始，请由 ' + first + ' 号点击「开始比赛」' };
    const res = startGame(options);
    if (res.error) return res;
    const begun = beginSeat(seat) || {};
    if (begun.error) { emit(); flushSave(); return { ok: true, started: false, seat, first, warning: begun.error }; }
    return { ok: true, started: true, seat, first };
  }
  function enterPhase(name) {
    state.phase = name; state.autoAt = 0;
    if (name === 'relay') startModule('relay');
    if (name === 'buzzer') { startModule('buzzer'); state.buzzer.status = 'idle'; if (state.settings.autoAdvance) openBuzzer(); }
    if (name === 'ai') { startModule('ai'); state.ai.allowed = false; state.ai.readyUntil = 0; if (state.settings.autoAdvance) allowAI(); }
  }
  function completeSeat(seat, reason) {
    const s = state.relay.seats[seat]; if (!s || s.finished) return;
    if (s.started) {
      const id = state.paper.relay[seat][s.index];
      if (s.records[id] && s.records[id].status === 'opened') settle(s.records, id, [], seat === '03', reason === 'timeout' ? 'timeout' : 'skipped');
      s.timeUsed = Math.min(s.budgetMs, Math.max(0, stamp() - s.startedAt)) / 1000;
    }
    s.finished = true; s.finishedAt = stamp(); recalc();
    const next = state.relay.order[state.relay.order.indexOf(seat) + 1];
    pushLog(reason === 'timeout' ? seat + '号 6 分钟到时，系统自动切换' : seat + '号交卷并接力');
    if (!next) { advance(); return; }
    state.relay.currentSeat = next;
    // 国赛：交接棒先走 3 秒倒计时，倒计时内不起表、不能作答；3 秒由 finishHandoff 退回，
    // 不计入接力 18 分钟，也不占用下一棒自己的 6 分钟。
    state.relay.handoffSeat = next;
    state.relay.handoffUntil = stamp() + HANDOFF_MS;
    pushLog('系统切换至 ' + next + ' 号，交接倒计时 3 秒');
  }
  function handoffRemaining() {
    return state.relay.handoffSeat ? Math.max(0, (state.relay.handoffUntil || 0) - stamp()) : 0;
  }
  function finishHandoff() {
    const seat = state.relay.handoffSeat;
    if (!seat) return false;
    // 交接 3 秒不算接力时间：把接力模块起点后移同样的时长，再给下一棒起表。
    state.relay.startedAt += HANDOFF_MS;
    state.relay.handoffSeat = ''; state.relay.handoffUntil = 0;
    const begun = beginSeat(seat);
    if (begun && begun.error) pushLog(seat + '号未能自动起表：' + begun.error);
    else pushLog('交接完成，' + seat + ' 号开始计时');
    emit();
    return true;
  }
  function closePhase() {
    const phase = state.phase;
    if (phase === 'relay') {
      state.relay.order.forEach(seat => {
        const s = state.relay.seats[seat]; if (!s || s.finished) return;
        const id = state.paper.relay[seat][s.index];
        if (s.started) { settle(s.records, id, [], seat === '03', 'timeout'); s.timeUsed = Math.min(s.budgetMs, Math.max(0, stamp() - s.startedAt)) / 1000; }
        s.finished = true;
      });
      state.relay.handoffSeat = ''; state.relay.handoffUntil = 0;
    }
    if (phase === 'buzzer' && state.buzzer.status === 'open') closeBuzzer();
    if (phase === 'ai' && state.ai.allowed) {
      const id = state.paper.ai[state.ai.index]; if (id) settle(state.ai.records, id, [], true, 'timeout');
    }
    freeze(phase); recalc();
  }
  function advance() {
    if (!PHASE_ORDER.includes(state.phase)) return { error: '当前没有进行中的环节' };
    closePhase(); state.position++;
    if (state.position >= state.sequence.length) { finishGame(); emit(); flushSave(); return { ok: true }; }
    const next = state.sequence[state.position];
    // 对抗场次统一调度：本队先完成也停在切换窗口，等场次在预留时间到点后一起放行。
    if (match && match.isVersus() && !match.canAdvance(team.id, next)) {
      state.awaitingMatch = next; state.pauseReason = 'switch';
      state.paused = true; state.pauseAt = wallNow();
      pushLog('等待场次统一放行 · ' + next);
      emit(); flushSave(); return { ok: true, waiting: next };
    }
    enterPhase(next); emit(); flushSave(); return { ok: true };
  }
  function matchAdvance() {
    if (!state.awaitingMatch) return { error: '当前不等待场次放行' };
    const next = state.awaitingMatch;
    state.awaitingMatch = ''; state.pauseReason = ''; state.paused = false; state.pauseAt = 0;
    enterPhase(next); pushLog('场次放行 · ' + next); emit(); flushSave(); return { ok: true };
  }
  function autoBeginFirstSeat() {
    const first = firstSeatFor(state.settings.mode);
    if (!first) return { error: '本场训练范围不含个人接力' };
    return beginSeat(first);
  }
  function finishGame() {
    if (state.phase === 'finished') return;
    if (PHASE_ORDER.includes(state.phase)) freeze(state.phase);
    state.finishedAt = stamp(); state.phase = 'finished'; state.paused = false; state.ai.revealed = true; recalc();
    const detail = reviewRows();
    const used = elapsedSeconds();
    const result = {
      id: state.id, at: new Date().toISOString(), played_at: new Date().toISOString(), team: team.name, teamId: team.id,
      total: totalScore(), score: totalScore(), relay: state.score.relay, buzzer: state.score.buzzer, ai: state.score.ai, usedSeconds: used, used_seconds: used,
      mode: state.settings.mode, seed: state.settings.seed, ranking: state.settings.rankMode,
      detail: {
        schema: 2, mode: state.settings.mode, seed: state.settings.seed, ranking: state.settings.rankMode,
        relayTimes: Object.fromEntries(Object.entries(state.relay.seats).map(([k, v]) => [k, v.timeUsed])), rows: detail
      }
    };
    const history = readJson(H_FILE, []).filter(x => x.id !== result.id); history.unshift(result);
    fs.writeFileSync(H_FILE, JSON.stringify(history.slice(0, 200), null, 2));
    cloud.addResult(result); pushLog('本场训练结束'); emit(); flushSave();
  }
  function expireTimers() {
    if (!PHASE_ORDER.includes(state.phase) || state.paused) return false;
    // 交接棒倒计时优先结算：到点才给下一棒起表，并把 3 秒退回接力总时长。
    if (state.phase === 'relay' && state.relay.handoffSeat && stamp() >= state.relay.handoffUntil) { finishHandoff(); return true; }
    if (state.phase === 'relay') {
      const s = state.relay.seats[state.relay.currentSeat];
      if (s && s.started && !s.finished && seatRemaining(state.relay.currentSeat) <= 0) { completeSeat(state.relay.currentSeat, 'timeout'); emit(); return true; }
    }
    if (state.phase === 'buzzer' && state.buzzer.status === 'open' && roundRemaining() <= 0) { closeBuzzer(); emit(); }
    if (PHASE_ORDER.includes(state.phase) && state[state.phase].startedAt && remainingFor(state.phase) <= 0) { advance(); return true; }
    return false;
  }
  function guard(phase) {
    expireTimers();
    if (state.phase !== phase) return { error: '当前不在该答题环节，可能已到时' };
    if (state.paused) return { error: '训练已暂停' };
    return null;
  }
  function beginSeat(seat) {
    const err = guard('relay'); if (err) return err;
    if (state.relay.handoffSeat) return { error: '交接棒倒计时中，' + Math.ceil(handoffRemaining() / 1000) + ' 秒后自动起表' };
    const s = state.relay.seats[seat];
    if (!s || seat !== state.relay.currentSeat) return { error: '尚未轮到本席位' };
    if (s.started || s.finished) return { error: '本席位已经开始或完成' };
    s.budgetMs = seatBudget(seat); s.started = true; s.startedAt = stamp(); openRecord(s.records, state.paper.relay[seat][0]); emit(); return { ok: true };
  }
  function relayGuard(seat, qid) {
    const err = guard('relay'); if (err) return err;
    const s = state.relay.seats[seat];
    if (!s || seat !== state.relay.currentSeat || !s.started || s.finished) return { error: '非本席位作答时间' };
    if (qid !== state.paper.relay[seat][s.index]) return { error: '本题已提交或题号已变更' };
    return null;
  }
  function relayAnswer(seat, qid, choice) {
    const err = relayGuard(seat, qid); if (err) return err;
    const q = qIndex.get(qid), a = normalizeAnswer(q.type, choice);
    if (a.length && !validChoice(qid, a)) return { error: '答案不在选项范围内' };
    state.relay.seats[seat].answers[qid] = a; emit(); return { ok: true };
  }
  function saveDraft(actor, qid, choice) {
    if (state.phase === 'relay') return relayAnswer(actor, qid, choice);
    const phase = state.phase, err = guard(phase); if (err) return err;
    if (phase === 'buzzer') { const rg = readingGuard(); if (rg) return rg; }
    if (actor !== 'team' || !['buzzer', 'ai'].includes(phase)) return { error: '非团队作答时间' };
    const id = phase === 'buzzer' ? state.paper.buzzer[state.buzzer.roundIndex] : state.paper.ai[state.ai.index];
    const records = state[phase].records, r = records[id];
    if (qid !== id || !r || r.status !== 'opened') return { error: '本题已结束' };
    const a = normalizeAnswer(qIndex.get(id).type, choice);
    if (a.length && !validChoice(id, a)) return { error: '答案不合法' };
    r.draft = a; emit(); return { ok: true };
  }
  function relayNext(seat, qid, choice, skip = false) {
    const err = relayGuard(seat, qid); if (err) return err;
    const s = state.relay.seats[seat], a = choice === undefined ? s.answers[qid] || [] : choice;
    if (!skip && !validChoice(qid, a)) return { error: '请选择答案，或使用跳过本题' };
    settle(s.records, qid, skip ? [] : a, seat === '03', skip ? 'skipped' : undefined);
    s.index++;
    if (s.index >= state.paper.relay[seat].length) { s.index = state.paper.relay[seat].length - 1; completeSeat(seat, 'submitted'); }
    else openRecord(s.records, state.paper.relay[seat][s.index]);
    recalc(); emit(); return { ok: true };
  }
  function relaySubmit(seat, qid, choice) {
    const err = relayGuard(seat, qid); if (err) return err;
    const s = state.relay.seats[seat], a = choice === undefined ? s.answers[qid] || [] : choice;
    if (a.length && !validChoice(qid, a)) return { error: '答案不合法' };
    settle(s.records, qid, a, seat === '03', a.length ? undefined : 'skipped');
    completeSeat(seat, 'submitted'); emit(); return { ok: true };
  }
  function readingRemaining() {
    const b = state.buzzer;
    if (b.status !== 'open') return 0;
    return Math.max(0, (b.readingUntil || b.openedAt) - stamp());
  }
  function answerDeadline() {
    const b = state.buzzer;
    return (b.readingUntil || b.openedAt) + state.settings.roundSeconds * 1000;
  }
  function roundRemaining() {
    const b = state.buzzer;
    if (b.status !== 'open') return 0;
    return Math.max(0, Math.min(answerDeadline() - stamp(), remainingFor('buzzer')));
  }
  function readingGuard() {
    const left = readingRemaining();
    return left > 0 ? { error: '读题倒计时中，' + Math.ceil(left / 1000) + ' 秒后可开始查询与点选答案' } : null;
  }
  function openBuzzer(forcedAt) {
    const err = guard('buzzer'); if (err) return err;
    const b = state.buzzer;
    if (b.status !== 'idle') return { error: '本题已发放，请进入下一题' };
    if (!b.startedAt && !b.accum) startModule('buzzer');
    // 对抗场次传入同一个逻辑发题时刻，避免顺序调用产生毫秒差。
    b.status = 'open'; b.openedAt = Number.isFinite(forcedAt) ? forcedAt : stamp(); b.result = null;
    b.readingUntil = b.openedAt + (state.settings.readingSeconds || 0) * 1000;
    const id = state.paper.buzzer[b.roundIndex]; openRecord(b.records, id);
    // 11.6 须知：15 秒读题后才能查询与点选；提交用时从作答窗口起算，读题不计入「提交即停表」。
    b.records[id].openedAt = b.readingUntil;
    const available = Math.min(state.settings.roundSeconds * 1000, remainingFor('buzzer'));
    if (state.settings.rankMode === 'versus') {
      // 两队实时对抗不生成模拟对手，排名完全由两支真实队伍的提交决定。
      b.opponents = []; b.model = null;
    } else {
      const generated = Opponents.generateOpponents(qIndex.get(id), { seed: state.settings.seed, round: b.roundIndex, count: state.settings.opponentCount, availableMs: available });
      b.opponents = generated.opponents;
      b.model = { ...generated.workload, ...generated.summary };
      b.records[id].opponentModel = { ...b.model, opponents: b.opponents };
    }
    emit(); return { ok: true };
  }
  function closeBuzzer() {
    const b = state.buzzer; if (b.status !== 'open') return;
    const id = state.paper.buzzer[b.roundIndex], r = b.records[id];
    if (r.status === 'opened') settle(b.records, id, [], false, 'timeout');
    b.status = 'answered'; b.result = { status: r.status, gained: r.gained, ms: r.timeMs, rank: r.rank || null, correctCount: r.correctCount || 0 };
    b.history.push({ round: b.roundIndex + 1, ...b.result }); state.autoAt = stamp() + 1500; recalc();
    b.closedAt = stamp();
    // 750 秒只计「15 秒读题 + 60 秒作答」。计时器是 1 秒一跳，锁题实际可能晚于截止点，
    // 这部分多出来的时间要退回，否则 10 题各多跳 1 秒就会把最后一题压掉 10 秒。
    const window = (state.settings.readingSeconds + state.settings.roundSeconds) * 1000;
    const over = Math.max(0, (b.closedAt - b.openedAt) - window);
    if (over) state.buzzer.startedAt += over;
    // 对抗场次收齐两队结果后统一裁决；训练模式的模拟对手排名仍在 buzzerAnswer 内完成。
    if (match && match.isVersus()) match.reportBuzzer(team.id, b.roundIndex, r);
  }
  function buzzerAnswer(actor, qid, choice) {
    const err = guard('buzzer'); if (err) return err;
    const rg = readingGuard(); if (rg) return rg;
    const b = state.buzzer, id = state.paper.buzzer[b.roundIndex];
    if (b.status !== 'open' || qid !== id) return { error: '本题已经结束或题号已变更' };
    if (!validChoice(id, choice)) return { error: '请选择有效答案' };
    settle(b.records, id, choice, true);
    const r = b.records[id];
    if (r.status === 'correct') {
      if (state.settings.rankMode === 'versus') {
        // 两队实时对抗：得分暂挂，等场次收齐双方提交后按真实用时裁决。
        r.status = 'pending-versus'; r.gained = 0;
      } else if (state.settings.rankMode === 'simulated') {
        const correct = b.opponents.filter(o => o.correct && o.answered !== false && o.ms <= (b.model?.availableMs ?? state.settings.roundSeconds * 1000));
        r.correctCount = correct.length + 1; r.rank = 1 + correct.filter(o => o.ms < r.timeMs).length; r.cutoff = Math.ceil(r.correctCount / 2);
        if (r.rank > r.cutoff) { r.status = 'correct-slow'; r.gained = 0; }
      } else { r.status = 'pending-ranking'; r.gained = 0; }
    }
    closeBuzzer(); emit(); return { ok: true };
  }
  function buzzerPass(qid) {
    const err = guard('buzzer'); if (err) return err;
    const rg = readingGuard(); if (rg) return rg;
    const b = state.buzzer, id = state.paper.buzzer[b.roundIndex];
    if (b.status !== 'open' || qid !== id) return { error: '本题已结束' };
    settle(b.records, id, [], false, 'unanswered'); closeBuzzer(); emit(); return { ok: true };
  }
  /** 场次裁决回写：只在两队实时对抗时由 lib/match.js 调用。 */
  function applyBuzzerVerdict(roundIndex, verdict) {
    const b = state.buzzer, id = state.paper.buzzer[roundIndex], r = b.records[id];
    if (!r || !verdict) return { error: '裁决记录不存在' };
    r.rank = verdict.rank; r.correctCount = verdict.correctCount; r.cutoff = verdict.cutoff;
    r.status = verdict.status; r.gained = verdict.gained;
    if (b.result && b.roundIndex === roundIndex) b.result = { ...b.result, status: r.status, gained: r.gained, rank: r.rank, correctCount: r.correctCount, cutoff: r.cutoff };
    const row = b.history.find(x => x.round === roundIndex + 1);
    if (row && b.result) Object.assign(row, b.result);
    recalc(); emit(); flushSave(); return { ok: true };
  }
  function buzzerNext() {
    const err = guard('buzzer'); if (err) return err;
    if (state.buzzer.status !== 'answered') return { error: '请先等待本题结束' };
    if (state.buzzer.roundIndex >= state.paper.buzzer.length - 1) return advance();
    // 题间 1.5 秒复盘展示不算抢答时间；不退回的话 10 题累积约 15 秒，最后一题会被压掉作答时间。
    const closedAt = state.buzzer.closedAt || stamp();
    const gap = Math.max(0, stamp() - closedAt);
    if (gap) state.buzzer.startedAt += Math.min(gap, Math.max(0, stamp() - state.buzzer.startedAt));
    const b = state.buzzer; b.roundIndex++; b.status = 'idle'; b.result = null; b.model = null; b.opponents = []; b.closedAt = 0; state.autoAt = 0;
    if (state.settings.autoAdvance) openBuzzer();
    emit(); return { ok: true };
  }
  /** AI 专项入场准备倒计时：只在本环节开始时出现一次，倒计时内不下发题目。 */
  function aiReadyRemaining() {
    const a = state.ai;
    if (!a.allowed) return 0;
    return Math.max(0, (a.readyUntil || 0) - stamp());
  }
  function aiReadyGuard() {
    const left = aiReadyRemaining();
    return left > 0 ? { error: 'AI专项准备倒计时中，' + Math.ceil(left / 1000) + ' 秒后显示题目' } : null;
  }
  function allowAI(at) {
    const err = guard('ai'); if (err) return err;
    if (state.ai.allowed) return { error: '当前不可放行' };
    state.ai.allowed = true;
    // 倒计时结束由 readingRemaining/aiReadyRemaining 自然归零，不需要额外定时器；
    // at 供测试与主持人补发时前移时基，与 host.buzzOpen 的 openedAt 同一手法。
    state.ai.readyUntil = (Number.isFinite(at) ? at : stamp()) + (state.settings.readingSeconds || 0) * 1000;
    openRecord(state.ai.records, state.paper.ai[0]);
    // 第 1 题的作答用时从倒计时结束起算，准备倒计时不计入本题用时（与抢答 readingUntil 同口径）。
    const first = state.ai.records[state.paper.ai[0]];
    if (first) first.openedAt = state.ai.readyUntil;
    emit(); return { ok: true };
  }
  function aiAnswer(actor, qid, choice, skip = false) {
    const err = guard('ai'); if (err) return err;
    const rg = aiReadyGuard(); if (rg) return rg;
    const a = state.ai;
    if (!a.allowed || qid !== state.paper.ai[a.index]) return { error: '尚未放行，或本题已结束' };
    if (!skip && !validChoice(qid, choice)) return { error: '请选择答案，或使用跳过本题' };
    settle(a.records, qid, skip ? [] : choice, true, skip ? 'skipped' : undefined);
    a.answers[qid] = a.records[qid]; a.index++; recalc();
    if (a.index >= state.paper.ai.length) return advance();
    openRecord(a.records, state.paper.ai[a.index]); emit(); return { ok: true };
  }
  function aiSubmit(qid, choice) {
    const err = guard('ai'); if (err) return err;
    const rg = aiReadyGuard(); if (rg) return rg;
    const a = state.ai;
    if (!a.allowed || qid !== state.paper.ai[a.index]) return { error: '本题已结束或未放行' };
    const picked = normalizeAnswer(qIndex.get(qid).type, choice);
    if (picked.length && !validChoice(qid, picked)) return { error: '答案不合法' };
    settle(a.records, qid, picked, true, picked.length ? undefined : 'timeout');
    // 交卷只结算当前打开题，不继续打开下一题。
    return advance();
  }
  function elapsedSeconds() { return state.startedAt ? Math.max(0, ((state.finishedAt || stamp()) - state.startedAt) / 1000) : 0; }
  /** 开赛前调整题序：只动 settings，开赛时 buildPaper 按 shuffleSalt 生成新排列。 */
  function toggleShuffle(on) {
    if (state.phase !== 'idle') return { error: '开赛后不能调整题序，请先结束本场或重置' };
    const next = on === undefined ? !settings.shuffle : !!on;
    settings = { ...settings, shuffle: next, shuffleSalt: (settings.shuffleSalt || 0) + (next ? 1 : 0) };
    state.settings = { ...settings };
    emit(); flushSave();
    return { ok: true, shuffle: next, shuffleSalt: settings.shuffleSalt, count: settings.shuffleSalt };
  }
  function refreshShuffle() {
    if (state.phase !== 'idle') return { error: '开赛后不能调整题序，请先结束本场或重置' };
    if (!settings.shuffle) return { error: '请先开启题目乱序' };
    settings = { ...settings, shuffleSalt: (settings.shuffleSalt || 0) + 1 };
    state.settings = { ...settings };
    emit(); flushSave();
    return { ok: true, shuffle: true, shuffleSalt: settings.shuffleSalt, count: settings.shuffleSalt };
  }
  const hostActions = {
    start: p => startGame(p),
    pause() { expireTimers(); if (!PHASE_ORDER.includes(state.phase) || state.paused) return { error: '当前不可暂停' }; state.pauseAt = wallNow(); state.paused = true; emit(); flushSave(); return { ok: true }; },
    resume() { if (!state.paused) return { error: '当前未暂停' }; state.pauseTotal += wallNow() - state.pauseAt; state.paused = false; state.pauseAt = 0; emit(); return { ok: true }; },
    nextPhase() { const err = guard(state.phase); if (err) return err; return advance(); },
    buzzOpen: (p) => openBuzzer(p && Number.isFinite(p.openedAt) ? p.openedAt : undefined),
    buzzLock() { const e = guard('buzzer'); if (e) return e; closeBuzzer(); emit(); return { ok: true }; },
    buzzNext: () => buzzerNext(),
    aiAllow: (p) => allowAI(p && Number.isFinite(p.at) ? p.at : undefined),
    aiFinish() { const e = guard('ai'); if (e) return e; return advance(); },
    shuffle: (p) => toggleShuffle(p && p.on !== undefined ? !!p.on : undefined),
    shuffleRefresh: () => refreshShuffle(),
    reset() { state = freshState(); emit(); flushSave(); return { ok: true }; },
    settings(p) {
      if (state.phase !== 'idle') return { error: '仅未开始时可调整设置' };
      for (const k of ['relaySeconds', 'seatSeconds', 'buzzerSeconds', 'aiSeconds', 'roundSeconds']) {
        const n = Number(p[k]);
        if (p[k] !== undefined && n !== DEFAULT_SETTINGS[k]) return { error: '11.6 正式流程固定：接力18分钟、AI10分钟、每人6分钟、抢答每题60秒、抢答共12分30秒' };
      }
      for (const k of ['relaySeconds', 'seatSeconds', 'buzzerSeconds', 'aiSeconds', 'roundSeconds']) {
        if (p[k] !== undefined) { const n = Number(p[k]); if (!Number.isFinite(n) || n < 1 || n > 7200) return { error: '时长需在1至7200秒之间' }; }
      }
      const next = { ...state.settings };
      for (const k of ['relaySeconds', 'seatSeconds', 'buzzerSeconds', 'aiSeconds', 'roundSeconds']) if (p[k] !== undefined) next[k] = Math.round(Number(p[k]));
      if (p.mode !== undefined) { if (!MODES.includes(p.mode)) return { error: '模式无效' }; next.mode = p.mode; }
      // 11.6 是唯一口径：无论入参带什么值，都不允许改回练习口径或调整读题窗口。
      Object.assign(next, FLOW_SETTINGS, { buzzerSeconds: DEFAULT_SETTINGS.buzzerSeconds });
      if (p.autoAdvance !== undefined) next.autoAdvance = !!p.autoAdvance;
      if (p.rankMode !== undefined) next.rankMode = p.rankMode === 'timing' ? 'timing' : 'simulated';
      if (p.seed !== undefined) next.seed = String(p.seed).slice(0, 64);
      if (p.shuffle !== undefined) next.shuffle = !!p.shuffle;
      if (p.shuffleSalt !== undefined) next.shuffleSalt = Math.max(0, Math.round(Number(p.shuffleSalt)) || 0);
      next.totalSeconds = next.relaySeconds + next.buzzerSeconds + next.aiSeconds;
      settings = next; state.settings = { ...next }; emit(); flushSave(); return { ok: true };
    },
    roster(p) {
      const m = team.members.find(x => x.seat === p.seat); if (!m || !String(p.name || '').trim()) return { error: '姓名无效' };
      m.name = String(p.name).trim().slice(0, 20); saveTeams(); emit(); return { ok: true };
    }
  };
  function tick(online) {
    if (typeof online === 'boolean') hostOnline = online;
    if (state.paused || !PHASE_ORDER.includes(state.phase)) return false;
    const stampState = () => state.phase + ':' + state.buzzer.roundIndex + ':' + state.buzzer.status + ':' + (readingRemaining() > 0 ? 'reading' : 'answering');
    const before = stampState();
    expireTimers();
    if (state.settings.autoAdvance && state.phase === 'buzzer') {
      if (state.buzzer.status === 'idle') openBuzzer();
      else if (state.buzzer.status === 'answered' && stamp() >= state.autoAt) buzzerNext();
    }
    if (state.settings.autoAdvance && state.phase === 'ai' && !state.ai.allowed) allowAI();
    // 读题窗口结束是一次界面状态变化，需要广播让队员端从「读题」切到「作答」。
    return before !== stampState();
  }
  function strip(q) { return q ? { id: q.id, type: q.type, stem: q.stem, options: q.options, score: q.score, difficulty: q.difficulty } : null; }
  function reviewRows() {
    const rows = [];
    function add(module, seat, ids, records) {
      ids.forEach((id, i) => {
        const q = qIndex.get(id), r = records[id] || { status: 'unopened', choice: [], gained: 0, timeMs: 0 };
        rows.push({ module, seat, index: i + 1, ...strip(q), ...r, answer: q.answer, analysis: q.analysis, sourceName: q.sourceName, sourceUrl: q.sourceUrl, verifiedAt: q.verifiedAt, knowledgeModule: q.knowledgeModule, knowledgePoint: q.knowledgePoint, origin: q.origin, sourcePaper: q.sourcePaper, collectedAt: q.collectedAt, collectionNote: q.collectionNote, provenance: q.provenance });
      });
    }
    for (const seat of state.relay.order) if (state.relay.seats[seat]) add('relay', seat, state.paper.relay[seat], state.relay.seats[seat].records);
    add('buzzer', 'team', state.paper.buzzer, state.buzzer.records); add('ai', 'team', state.paper.ai, state.ai.records);
    return rows;
  }
  function publicState(viewer = {}) {
    const host = viewer.role === 'host', ended = state.phase === 'finished', seat = viewer.seat;
    const my = state.relay.seats[seat], seq = state.sequence.length ? state.sequence : state.settings.mode === 'full' ? PHASE_ORDER : [state.settings.mode.startsWith('relay') ? 'relay' : state.settings.mode];
    const modules = {};
    for (const name of PHASE_ORDER) {
      const idx = seq.indexOf(name), cur = seq.indexOf(state.phase);
      const status2 = idx < 0 ? 'excluded' : ended ? 'done' : state.phase === 'idle' ? 'pending' : idx < cur ? 'done' : idx === cur ? 'active' : 'pending';
      modules[name] = { duration: state.settings[name + 'Seconds'], remaining: status2 === 'pending' ? state.settings[name + 'Seconds'] : status2 === 'active' ? Math.ceil(remainingFor(name) / 1000) : 0, status: status2 };
    }
    const totalRemaining = Object.values(modules).reduce((a, m) => a + m.remaining, 0);
    const seats = Object.fromEntries(Object.entries(state.relay.seats).map(([s, v]) => [s, {
      seat: s, name: (team.members.find(x => x.seat === s) || {}).name || s, started: v.started, finished: v.finished, index: v.index,
      total: state.paper.relay[s].length, timeUsed: v.finished ? v.timeUsed : v.started ? Math.max(0, (stamp() - v.startedAt) / 1000) : 0,
      remaining: Math.ceil(seatRemaining(s) / 1000), budgetSeconds: v.budgetMs / 1000,
      score: host || ended ? v.score : null, active: state.phase === 'relay' && state.relay.currentSeat === s && !v.finished
    }]));
    const b = state.buzzer, a = state.ai, aiReady = aiReadyRemaining();
    const out = {
      schema: 2, id: state.id, phase: state.phase, paused: state.paused, hostOnline, serverNow: wallNow(),
      versusMode: !!(match && match.isVersus()), awaitingMatch: state.awaitingMatch || null, pauseReason: state.pauseReason || '',
      switchRemaining: match && state.awaitingMatch ? Math.ceil(match.switchRemaining() / 1000) : 0,
      settings: { ...state.settings }, team: { id: team.id, name: team.name, school: team.school, track: team.track, code: team.code },
      roster: team.members.map(m => ({ seat: m.seat, name: m.name, account: m.account })), modules,
      total: { duration: state.phase === 'idle' ? seq.reduce((n, m) => n + state.settings[m + 'Seconds'], 0) : state.settings.totalSeconds, remaining: totalRemaining },
      relay: {
        currentSeat: state.relay.currentSeat, order: state.relay.order, seats, myIndex: my ? my.index : 0, myIds: seat ? state.paper.relay[seat] || [] : [],
        myTotal: seat ? (state.paper.relay[seat] || []).length : 0, myRemaining: my ? Math.ceil(seatRemaining(seat) / 1000) : 0,
        handoffSeat: state.relay.handoffSeat || '', handoffRemaining: Math.ceil(handoffRemaining() / 1000), handoffSeconds: HANDOFF_MS / 1000,
        myRecords: my ? Object.fromEntries(Object.entries(my.records).map(([k, r]) => [k, { status: r.status === 'opened' ? 'opened' : r.status === 'skipped' ? 'skipped' : 'submitted' }])) : {},
        answered: my ? my.answers : {}, question: state.phase === 'relay' && my && my.started && !my.finished ? strip(qIndex.get(state.paper.relay[seat][my.index])) : null,
        carrySeconds: ['01', '02'].reduce((v, k) => { const s = state.relay.seats[k]; return v + (s && s.finished ? Math.max(0, state.settings.seatSeconds - s.timeUsed) : 0); }, 0)
      },
      buzzer: {
        status: b.status, round: b.roundIndex + 1, rounds: state.paper.buzzer.length, remaining: Math.ceil(roundRemaining() / 1000),
        reading: readingRemaining() > 0, readingRemaining: Math.ceil(readingRemaining() / 1000), readingSeconds: state.settings.readingSeconds,
        answerRemaining: Math.ceil(Math.max(0, roundRemaining() - readingRemaining()) / 1000),
        draft: viewer.role === 'team' && b.records[state.paper.buzzer[b.roundIndex]] ? b.records[state.paper.buzzer[b.roundIndex]].draft || [] : [],
        submittedMs: b.status === 'answered' && b.result ? b.result.ms : null, rankMode: state.settings.rankMode,
        // 15 秒准备倒计时内不下发题目，避免队员提前看到题干或选项。
        question: state.phase === 'buzzer' && (b.status === 'open' || b.status === 'answered') && readingRemaining() <= 0 ? strip(qIndex.get(state.paper.buzzer[b.roundIndex])) : null
      },
      ai: {
        allowed: a.allowed, index: a.index, total: state.paper.ai.length, revealed: ended, answeredCount: Object.keys(a.records).filter(k => a.records[k].status !== 'opened').length,
        ready: aiReady > 0, readyRemaining: Math.ceil(aiReady / 1000), readySeconds: state.settings.readingSeconds || 0,
        draft: viewer.role === 'team' && a.records[state.paper.ai[a.index]] ? a.records[state.paper.ai[a.index]].draft || [] : [],
        flags: state.paper.ai.map(id => !!a.records[id] && a.records[id].status !== 'opened'),
        question: state.phase === 'ai' && a.allowed && aiReady <= 0 ? strip(qIndex.get(state.paper.ai[a.index])) : null
      },
      score: host || ended ? { ...state.score, total: totalScore() } : null, elapsedSeconds: elapsedSeconds(), maxScore: maxScore(),
      bank: { total: bank.items.length, source: bank.source || '用户题库', coverage: bankCoverage() },
      log: host ? state.log.slice(0, 12) : [],
      rankingNotice: state.settings.rankMode === 'versus' ? '两队实时对抗 · 抢答仅按两支真实队伍的提交用时排名' :
        state.settings.rankMode === 'simulated' ? '本场共' + (state.settings.opponentCount + 1) + '队（含本队），抢答按正确队伍提交用时排名' : '抢答仅记录用时，答对得分需跨队排名后确定'
    };
    if (host || ended) { out.review = reviewRows(); out.paper = state.paper; }
    if (host) { out.cloud = cloud.status(); out.buzzer.result = b.result; out.buzzer.opponents = b.opponents; out.buzzer.opponentModel = b.model || null; }
    return out;
  }
  function snapshot() { return { schema: 2, state, logicalAt: stamp(), ...snapshotExtra() }; }
  function flushSave() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    const snap = JSON.parse(JSON.stringify(snapshot())); fs.writeFileSync(snapFile, JSON.stringify(snap)); return cloud.saveState(key, snap);
  }
  function restore(snap) {
    if (!snap || snap.schema !== 2 || !snap.state || snap.state.schema !== 2 || !PHASE_ORDER.includes(snap.state.phase)) return false;
    if (Object.values(snap.state.paper.relay).flat().concat(snap.state.paper.buzzer, snap.state.paper.ai).some(id => !qIndex.has(id))) return false;
    state = snap.state;
    const delta = wallNow() - snap.logicalAt;
    function shift(o) {
      if (!o || typeof o !== 'object') return;
      for (const [k, v] of Object.entries(o)) {
        // readingUntil / readyUntil 必须一起平移：抢答的「15 秒准备 + 60 秒作答」与
        // AI 专项入场倒计时都挂在它们上面，漏掉会让恢复后的窗口直接归零、题目再也出不来。
        if (['startedAt', 'openedAt', 'submittedAt', 'finishedAt', 'autoAt', 'readingUntil', 'closedAt', 'readyUntil', 'handoffUntil'].includes(k) && typeof v === 'number' && v) o[k] += delta;
        else if (v && typeof v === 'object') shift(v);
      }
    }
    shift(state); state.pauseTotal = 0; state.paused = true; state.pauseAt = wallNow();
    // 规则时长固定：每棒 6 分钟、接力总时长 = 6 分钟 × 棒数。
    // 旧快照可能是单席专项（relaySeconds=360）留下的，直接沿用会让进行中的三棒接力
    // 只剩 6 分钟，02、03 号一开局就被计为「到时」。这里按棒数重算回规则值。
    state.settings.seatSeconds = DEFAULT_SETTINGS.seatSeconds;
    const relaySeats = state.relay && Array.isArray(state.relay.order) && state.relay.order.length ? state.relay.order.length : 3;
    state.settings.relaySeconds = state.settings.seatSeconds * relaySeats;
    state.settings.buzzerSeconds = DEFAULT_SETTINGS.buzzerSeconds;
    state.settings.aiSeconds = DEFAULT_SETTINGS.aiSeconds;
    if (Array.isArray(state.sequence) && state.sequence.length) state.settings.totalSeconds = state.sequence.reduce((a, m) => a + state.settings[m + 'Seconds'], 0);
    // 旧快照只补齐流程字段，不覆盖其原有口径（含旧版对手数量），避免进行中的场次被改写。
    for (const k of Object.keys(FLOW_SETTINGS)) if (state.settings[k] === undefined) state.settings[k] = FLOW_SETTINGS[k];
    if (state.settings.shuffle === undefined) state.settings.shuffle = false;
    if (state.settings.shuffleSalt === undefined) state.settings.shuffleSalt = 0;
    settings = { ...state.settings, opponentCount: DEFAULT_SETTINGS.opponentCount };
    if (!state.buzzer.readingUntil) state.buzzer.readingUntil = state.buzzer.openedAt || 0;
    state.awaitingMatch = state.awaitingMatch || ''; state.pauseReason = state.pauseReason || '';
    pushLog('恢复训练，已暂停；继续后恢复原剩余时间'); return true;
  }
  async function hydrate() {
    const localAuthority = ['bundled', 'local'].includes(bank.authority);
    const rows = localAuthority ? null : await cloud.loadQuestions();
    if (rows && rows.length) setBank(rows);
    else if (!localAuthority && cloud.status().mode !== 'disabled' && bank.items.length) await cloud.replaceQuestions(bank.items);
    const remote = await cloud.loadState(key), local = readJson(snapFile, null);
    const snap = remote || local; const restored = restore(snap);
    if (restored) emit();
    return { restored, sessions: restored ? (snap.sessions || []) : [] };
  }
  async function listResults(n = 20) {
    const local = readJson(H_FILE, []), remote = await cloud.listResults(n);
    const all = [...local, ...remote];
    const mine = all.filter(x => (x.teamId || x.team_id) === team.id || (!x.teamId && !x.team_id && x.team === team.name));
    const seen = new Set();
    return mine.filter(x => { const k = x.id || x.played_at + '|' + x.total; if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => String(b.played_at || b.at).localeCompare(String(a.played_at || a.at))).slice(0, n);
  }
  function emit() {
    if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; flushSave(); }, 500);
    for (const fn of listeners) try { fn(); } catch (e) { console.error('[state subscriber]', e.message); }
  }
  function configure(p) { return hostActions.settings({ mode: p.mode, autoAdvance: p.autoAdvance, rankMode: p.rankMode, seed: p.seed, flow: p.flow, shuffle: p.shuffle, shuffleSalt: p.shuffleSalt }); }

  return {
    team, key,
    get settings() { return settings; },
    get state() { return state; },
    publicState, emit, tick, beginSeat, startForSeat, relayAnswer, relayNext, relaySubmit,
    saveDraft,
    relayJump: () => ({ error: '正式模拟不能返回或任意跳转，请使用下一题或跳过本题' }),
    buzzerPress: () => ({ error: '各队按提交用时排名，无需抢按钮' }),
    buzzerAnswer, buzzerPass, aiAnswer, aiSubmit, hostActions,
    startAuto: (_online, p) => startGame(p),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    maxScore, hydrate, restore, listResults, bankCoverage,
    setSnapshotExtra: fn => { snapshotExtra = fn; }, flushSave,
    setMatch: m => { match = m; }, matchAdvance, applyBuzzerVerdict, autoBeginFirstSeat, readingRemaining,
    cloudStatus: () => cloud.status(),
    qIndex: () => qIndex,
    configure,
    resetFinished: () => state.phase === 'finished' ? hostActions.reset() : { error: '本场尚未结束' }
  };
}

function addTeamInstance(team) {
  const key = teamKeyOf(team);
  const g = createGame(team, { key });
  instances.set(team.id, g);
  return g;
}
function getGame(id) { return instances.get(id) || null; }
function anyRunning() { for (const g of instances.values()) if (PHASE_ORDER.includes(g.state.phase)) return true; return false; }
function emitAll() { for (const g of instances.values()) g.emit(); }

// 主队实例先建立，保证导出门面可用。
teams.forEach((t) => addTeamInstance(t));
const primary = instances.get(teams[0].id);

/* ---------------------------------------------------------------- 题库动作（全局） */

function listQuestions() { return bank.items.map(q => ({ ...q })); }
function importQuestions(items, meta = {}) {
  if (anyRunning()) return { error: '对局进行中不可修改题库' };
  const incoming = [], errors = [], ids = new Set();
  (items || []).forEach((raw, i) => {
    const q = normalizeItem(raw, i); if (!q) { errors.push({ row: i + 2, reason: '模块、题型、题干、选项或答案无效' }); return; }
    if (ids.has(q.id)) { errors.push({ row: i + 2, reason: '题目ID重复' }); return; } ids.add(q.id); incoming.push(q);
  });
  if (errors.length) return { error: '题库未替换，请先修正错误行', imported: 0, errors, total: bank.items.length };
  if (!incoming.length) return { error: '题库不能为空' };
  if (bank.items.length) fs.writeFileSync(path.join(DATA_DIR, 'questions-backup-' + wallTime() + '.json'), JSON.stringify(bank, null, 2));
  const old = new Set(bank.items.map(q => q.id));
  if (meta.mode !== 'replace') for (const q of incoming) if (old.has(q.id)) q.id = crypto.randomUUID();
  bank.items = meta.mode === 'replace' ? incoming : bank.items.concat(incoming); bank.source = meta.source || '导入练习题';
  bank.authority = 'local'; bank.aiScope = meta.aiScope === 'all' ? 'all' : 'related';
  qIndex = new Map(bank.items.map(q => [q.id, q])); saveBank(); cloud.replaceQuestions(bank.items); emitAll();
  return { imported: incoming.length, total: bank.items.length, errors: [] };
}
function clearBank() {
  if (anyRunning()) return { error: '进行中不可清空题库' };
  bank.items = []; qIndex = new Map(); saveBank(); cloud.replaceQuestions([]); emitAll(); return { ok: true };
}
function wallTime() { return Date.now(); }
function bundledQuestions() { return readJson(path.join(bundledData, 'questions.json'), { items: [] }); }

module.exports = {
  // 多队支持
  teams,
  get superHost() { return superHost; },
  createGame, addTeamInstance, getGame, instances,
  anyRunning,
  teamById, saveTeams, findTeamById: teamById,
  // 主队兼容门面（旧调用方与单元测试继续可用）
  get accounts() { return { team: { name: primary.team.name, code: primary.team.code, school: primary.team.school, track: primary.team.track }, host: primary.team.host, members: primary.team.members, teamAccount: primary.team.teamAccount }; },
  get settings() { return primary.settings; },
  get state() { return primary.state; },
  publicState: (...a) => primary.publicState(...a),
  emit: () => primary.emit(),
  emitAll,
  tick: (...a) => primary.tick(...a),
  beginSeat: (...a) => primary.beginSeat(...a),
  startForSeat: (...a) => primary.startForSeat(...a),
  firstSeatFor,
  relayAnswer: (...a) => primary.relayAnswer(...a),
  relayNext: (...a) => primary.relayNext(...a),
  relaySubmit: (...a) => primary.relaySubmit(...a),
  saveDraft: (...a) => primary.saveDraft(...a),
  relayJump: () => ({ error: '正式模拟不能返回或任意跳转，请使用下一题或跳过本题' }),
  buzzerPress: () => ({ error: '各队按提交用时排名，无需抢按钮' }),
  buzzerAnswer: (...a) => primary.buzzerAnswer(...a),
  buzzerPass: (...a) => primary.buzzerPass(...a),
  aiAnswer: (...a) => primary.aiAnswer(...a),
  aiSubmit: (...a) => primary.aiSubmit(...a),
  hostActions: primary.hostActions,
  startAuto: (...a) => primary.startAuto(...a),
  subscribe: (...a) => primary.subscribe(...a),
  listQuestions, importQuestions, clearBank,
  maxScore: () => primary.maxScore(),
  hydrate: () => primary.hydrate(),
  restore: (...a) => primary.restore(...a),
  bundledQuestions,
  setSnapshotExtra: (...a) => primary.setSnapshotExtra(...a),
  flushSave: () => primary.flushSave(),
  cloudStatus: () => primary.cloudStatus(),
  listResults: (...a) => primary.listResults(...a),
  qIndex: () => primary.qIndex(),
  bankCoverage,
  configure: (...a) => primary.configure(...a),
  resetFinished: () => primary.resetFinished()
};
