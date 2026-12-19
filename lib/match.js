'use strict';

/**
 * 跨队场次（Match）
 *
 * 训练模式：各队维持 ai10 以来的独立对局，本模块不介入。
 * 两队实时对抗：
 *   1. 同一 seed 组卷：题库全局共享且 seededRandom 可复现，两队题目 ID 与题序逐项一致。
 *   2. 共享时基 clock()：两队 stamp() 取同一数值，开赛时刻与环节倒计时一致。
 *   3. 统一放行环节：按 11.6《极速对抗流程须知》预留 5 分钟 / 5 分 30 秒切换窗口。
 *   4. 统一发题与裁决：抢答只在两支真实队伍之间按提交用时排名，不掺 83 支模拟对手。
 *
 * 服务端权威：计时、发题、判分都在 Node 进程内完成，浏览器只读广播状态。
 * 队员端在作答过程中拿不到对方成绩或答案；实时对比仅总控大屏可见，赛后才向队员开放精简对比。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// race_state.id=0 专用于跨队场次，不与 id=1/2 的队伍快照冲突。
const MATCH_KEY = 0;
const DATA_DIR = process.env.RACE_DATA_DIR || path.join(__dirname, '..', 'data');
const MATCH_FILE = path.join(DATA_DIR, 'match.json');

function createMatch(opts = {}) {
  const games = opts.games;                              // Map<teamId, game>
  const teamIds = (opts.teamIds || [...games.keys()]).slice(0, 2);
  const cloud = opts.cloud || null;
  const now = opts.now || (() => Date.now());
  const listeners = new Set();

  function fresh() {
    return {
      schema: 1, id: '', mode: 'training', stage: 'idle', seed: '',
      startedAt: 0, pauseTotal: 0, paused: false, pauseAt: 0,
      switchUntil: 0, switchLabel: '', switchSeconds: 0, switchNext: '',
      round: 0, nextIssueAt: 0, verdictDone: {}, submissions: {}, finished: false
    };
  }
  let state = fresh();

  function clock() {
    return now() - state.pauseTotal - (state.paused ? now() - state.pauseAt : 0);
  }
  function isVersus() { return state.mode === 'versus' && state.stage !== 'idle'; }
  function switchRemaining() { return Math.max(0, state.switchUntil - clock()); }

  function emit() {
    for (const fn of listeners) {
      try { fn(); } catch (e) { console.error('[match subscriber]', e.message); }
    }
  }
  function persist() {
    const snap = { schema: 1, state, logicalAt: clock() };
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(MATCH_FILE, JSON.stringify(snap));
    } catch (e) { /* 本地快照失败不阻断对局，云端快照仍可用 */ }
    if (cloud) cloud.saveState(MATCH_KEY, snap);
  }
  function changed() { emit(); persist(); }

  async function hydrate() {
    let snap = null;
    if (cloud) { try { snap = await cloud.loadState(MATCH_KEY); } catch (e) { /* 退回本地文件 */ } }
    if (!snap) { try { snap = JSON.parse(fs.readFileSync(MATCH_FILE, 'utf8')); } catch (e) { return false; } }
    if (!snap || snap.schema !== 1 || !snap.state) return false;
    state = { ...fresh(), ...snap.state };
    // 与队伍快照一致的约定：恢复后先暂停，由总控继续，停机时间不计入比赛用时。
    if (isVersus() && !state.finished) { state.paused = true; state.pauseAt = now(); }
    emit();
    return true;
  }

  /* ------------------------------------------------------------ 场次生命周期 */

  function configure(mode) {
    if (state.stage !== 'idle') return { error: '请先结束或重置当前场次，再切换对局模式' };
    const wanted = mode === 'versus' ? 'versus' : 'training';
    if (wanted === 'versus' && teamIds.length < 2) return { error: '两队实时对抗需要至少两支队伍，请先在 accounts.json 配置' };
    state = fresh(); state.mode = wanted;
    changed();
    return { ok: true, mode: wanted };
  }

  function start(p = {}) {
    if (state.mode !== 'versus') return { error: '请先在控场台选择「两队实时对抗」模式' };
    if (state.stage !== 'idle') return { error: '本场对抗已开始，请先重置场次' };
    for (const id of teamIds) {
      const g = games.get(id);
      if (!g) return { error: '队伍不存在：' + id };
      if (g.state.phase !== 'idle') return { error: g.team.name + ' 尚有进行中的训练，请先重置' };
    }
    const seed = String(p.seed || crypto.randomBytes(6).toString('hex')).slice(0, 64);
    state = fresh();
    state.mode = 'versus'; state.id = crypto.randomUUID(); state.seed = seed;
    state.startedAt = clock(); state.stage = 'relay';
    for (const id of teamIds) {
      const g = games.get(id);
      // rankMode=versus 会强制 11.6 正式流程（750 秒抢答、每题 15 秒准备）。
      const res = g.hostActions.start({ mode: 'full', seed, autoAdvance: false, rankMode: 'versus', flow: 'official' });
      if (res && res.error) { state = fresh(); return res; }
      g.autoBeginFirstSeat();
    }
    changed();
    return { ok: true, id: state.id, seed };
  }

  function reset() {
    for (const id of teamIds) {
      const g = games.get(id);
      if (g) g.hostActions.reset();
    }
    state = fresh();
    changed();
    return { ok: true };
  }

  function pause() {
    if (state.paused) return { error: '当前未在运行' };
    state.paused = true; state.pauseAt = now();
    for (const id of teamIds) games.get(id).hostActions.pause();
    changed();
    return { ok: true };
  }

  function resume() {
    if (!state.paused) return { error: '当前未暂停' };
    state.pauseTotal += now() - state.pauseAt;
    state.paused = false; state.pauseAt = 0;
    for (const id of teamIds) games.get(id).hostActions.resume();
    changed();
    return { ok: true };
  }

  // 对抗场次统一调度环节：任一队完成当前环节后都停在切换窗口，由这里一起放行。
  function canAdvance() { return !isVersus(); }

  function reportBuzzer(teamId, round, record) {
    if (!isVersus()) return;
    if (!state.submissions[round]) state.submissions[round] = {};
    state.submissions[round][teamId] = {
      status: record.status, timeMs: Number(record.timeMs) || 0,
      gained: Number(record.gained) || 0
    };
    emit();
  }

  function startSwitch(next, ms, label) {
    state.stage = 'switch'; state.switchNext = next;
    state.switchSeconds = Math.round(ms / 1000);
    state.switchLabel = label;
    state.switchUntil = clock() + ms;
  }

  function releaseSwitch() {
    const next = state.switchNext;
    for (const id of teamIds) games.get(id).matchAdvance();
    state.stage = next === 'buzzer' ? 'buzzer' : 'ai';
    state.switchUntil = 0; state.switchLabel = ''; state.switchSeconds = 0; state.switchNext = '';
    if (next === 'buzzer') {
      state.round = 0;
      const issueAt = clock();
      for (const id of teamIds) games.get(id).hostActions.buzzOpen({ openedAt: issueAt });
    } else {
      for (const id of teamIds) games.get(id).hostActions.aiAllow();
    }
  }

  /** 演练时可立即结束切换窗口，不等待 5 分钟 / 5 分 30 秒。 */
  function skipSwitch() {
    if (state.stage !== 'switch') return { error: '当前不在切换窗口' };
    releaseSwitch();
    changed();
    return { ok: true };
  }

  /** 收齐两队提交（或超时）后按真实用时裁决；沿用附件二「正确队伍前 50%，奇数进位取整」。 */
  function settleRound(round) {
    const first = games.get(teamIds[0]);
    const qid = first.state.paper.buzzer[round];
    const score = first.qIndex().get(qid).score;
    const entries = teamIds.map((id) => {
      const g = games.get(id), s = g.state;
      const r = s.buzzer.records[s.paper.buzzer[round]] || {};
      return { id, g, r, correct: r.status === 'pending-versus' || r.status === 'correct', ms: Number(r.timeMs) || 0 };
    });
    const correct = entries.filter((e) => e.correct).sort((x, y) => x.ms - y.ms || teamIds.indexOf(x.id) - teamIds.indexOf(y.id));
    const cutoff = Math.ceil(correct.length / 2);
    correct.forEach((e, i) => {
      const rank = i + 1, win = rank <= cutoff;
      e.g.applyBuzzerVerdict(round, {
        rank, correctCount: correct.length, cutoff,
        status: win ? 'correct' : 'correct-slow', gained: win ? score : 0
      });
    });
    // 答错、不答、超时保持 game 层已结算的分值（答错扣全分，不答 0 分），只补排名口径。
    entries.filter((e) => !e.correct).forEach((e) => {
      e.g.applyBuzzerVerdict(round, {
        rank: null, correctCount: correct.length, cutoff,
        status: e.r.status, gained: Number(e.r.gained) || 0
      });
    });
  }

  function driveBuzzer() {
    const allAnswered = teamIds.every((id) => {
      const b = games.get(id).state.buzzer;
      return b.status === 'answered' && b.roundIndex === state.round;
    });
    if (!allAnswered) return false;
    if (!state.verdictDone[state.round]) {
      settleRound(state.round);
      state.verdictDone[state.round] = true;
      state.nextIssueAt = clock() + 1500;   // 给队员看本题结果，再统一发下一题
      return true;
    }
    if (clock() < state.nextIssueAt) return false;
    for (const id of teamIds) games.get(id).hostActions.buzzNext();
    if (state.round >= 9) {
      // buzzNext 在最后一题触发 advance，被场次拦截后进入 5′30″ 切换窗口。
      startSwitch('ai', 330000, '切换至 AI 专项（5 分 30 秒）');
    } else {
      state.round++;
      const issueAt = clock();
      for (const id of teamIds) games.get(id).hostActions.buzzOpen({ openedAt: issueAt });
    }
    return true;
  }

  function tick() {
    if (!isVersus() || state.paused || state.finished) return false;
    let dirty = false;
    if (state.stage === 'relay') {
      if (teamIds.every((id) => games.get(id).state.awaitingMatch === 'buzzer')) {
        startSwitch('buzzer', 300000, '切换团队账号（5 分钟）'); dirty = true;
      }
    } else if (state.stage === 'switch') {
      if (clock() >= state.switchUntil) { releaseSwitch(); dirty = true; }
    } else if (state.stage === 'buzzer') {
      dirty = driveBuzzer() || dirty;
    } else if (state.stage === 'ai') {
      if (teamIds.every((id) => games.get(id).state.phase === 'finished')) {
        state.stage = 'finished'; state.finished = true; dirty = true;
      }
    }
    if (dirty) changed();
    return dirty;
  }

  /* ------------------------------------------------------------ 对比看板 */

  function teamDetail(id) {
    const g = games.get(id), s = g.state;
    const relay = {};
    let relayTime = 0, correct = 0, answered = 0;
    for (const [seat, v] of Object.entries(s.relay.seats || {})) {
      relay[seat] = { timeUsed: Number(v.finished ? v.timeUsed : 0) || 0, score: Number(v.score) || 0, finished: !!v.finished };
      relayTime += relay[seat].timeUsed;
      for (const r of Object.values(v.records || {})) {
        answered++;
        if (r.status === 'correct') correct++;
      }
    }
    const buzzerRows = (s.paper.buzzer || []).map((qid, i) => {
      const r = s.buzzer.records[qid] || {};
      answered++;
      if (r.status === 'correct' || r.status === 'correct-slow') correct++;
      return {
        round: i + 1, qid, status: r.status || 'unopened', gained: Number(r.gained) || 0,
        timeMs: Number(r.timeMs) || 0, rank: r.rank == null ? null : r.rank,
        cutoff: r.cutoff == null ? null : r.cutoff, correctCount: r.correctCount == null ? null : r.correctCount
      };
    });
    const buzzerTime = buzzerRows.reduce((v, r) => v + r.timeMs, 0) / 1000;
    let aiTime = 0;
    for (const r of Object.values(s.ai.records || {})) {
      answered++;
      if (r.status === 'correct') correct++;
      aiTime += (Number(r.timeMs) || 0) / 1000;
    }
    const total = s.score.relay + s.score.buzzer + s.score.ai;
    return {
      teamId: id, name: g.team.name, phase: s.phase,
      score: { relay: s.score.relay, buzzer: s.score.buzzer, ai: s.score.ai, total },
      relay: { bySeat: relay, timeUsed: relayTime },
      buzzer: { rows: buzzerRows, timeUsed: buzzerTime },
      ai: { timeUsed: aiTime },
      // 附件二同分排序依据：个人对抗三人答题时长之和 + 团队对抗答题时长，不含切换窗口。
      usedSeconds: relayTime + buzzerTime + aiTime,
      correctCount: correct, answeredCount: answered
    };
  }

  function compare(viewer = {}) {
    if (!isVersus()) return null;
    const hostVisible = !!viewer.host && viewer.scope === 'all';
    const finished = state.stage === 'finished';
    if (!hostVisible && !finished) return null;
    const details = teamIds.map(teamDetail);
    const [x, y] = details;
    const diffs = {
      total: x.score.total - y.score.total,
      relay: x.score.relay - y.score.relay,
      buzzer: x.score.buzzer - y.score.buzzer,
      ai: x.score.ai - y.score.ai,
      usedSeconds: x.usedSeconds - y.usedSeconds,
      relayBySeat: Object.fromEntries(Object.keys(x.relay.bySeat).map((k) => [k, x.relay.bySeat[k].timeUsed - ((y.relay.bySeat[k] || {}).timeUsed || 0)])),
      buzzerByRound: x.buzzer.rows.map((r, i) => ({
        round: r.round, ms: r.timeMs - ((y.buzzer.rows[i] || {}).timeMs || 0),
        gained: r.gained - ((y.buzzer.rows[i] || {}).gained || 0)
      }))
    };
    let winner = 'draw';
    if (x.score.total !== y.score.total) winner = x.score.total > y.score.total ? x.teamId : y.teamId;
    else if (x.usedSeconds !== y.usedSeconds) winner = x.usedSeconds < y.usedSeconds ? x.teamId : y.teamId;
    return {
      mode: 'versus', stage: state.stage, seed: state.seed, finished,
      paused: state.paused,
      switch: { label: state.switchLabel, remaining: Math.ceil(switchRemaining() / 1000), total: state.switchSeconds },
      teams: details.map((t) => hostVisible ? t : {
        teamId: t.teamId, name: t.name, phase: t.phase, score: t.score,
        usedSeconds: t.usedSeconds, correctCount: t.correctCount
      }),
      diffs, winner
    };
  }

  function status() {
    return {
      mode: state.mode, stage: state.stage, seed: state.seed, id: state.id,
      paused: state.paused, finished: state.finished, round: state.round + 1,
      switchLabel: state.switchLabel, switchRemaining: Math.ceil(switchRemaining() / 1000)
    };
  }

  return {
    clock, isVersus, canAdvance, switchRemaining,
    configure, start, reset, pause, resume, skipSwitch, tick, reportBuzzer,
    compare, status, hydrate,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    get state() { return state; }
  };
}

module.exports = { createMatch, MATCH_KEY };
