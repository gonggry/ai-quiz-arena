'use strict';

/**
 * 云服务数据层
 *
 * 该应用是「服务端权威」的对局：题目、成绩、对局快照都由 Node 进程写入云数据库，
 * 浏览器只读服务端广播的状态。因此这里在服务端初始化云客户端。
 *
 * 优先使用官方 SDK（npm @tencent-ai/workbuddy-cloud-sdk）。若部署环境未安装依赖，
 * 则退回等价的最小 REST 客户端（请求头与 SDK 实现一致：x-wb-webapp-access-key）。
 */

const fs = require('fs');
const path = require('path');

const CFG_PATH = path.join(__dirname, '..', 'data', 'cloud.json');

let cfg = null;
try {
  cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
} catch (e) {
  cfg = null;
}

let client = null;
let mode = 'disabled';

/* ---------------------------------------------------------------- 初始化 */

function init() {
  if (process.env.RACE_OFFLINE === '1') {
    cfg = null;
    mode = 'disabled';
    return { mode };
  }
  if (!cfg || !cfg.endpoint || !cfg.publishableKey) {
    mode = 'disabled';
    return { mode };
  }
  try {
    // eslint-disable-next-line global-require
    const sdk = require('@tencent-ai/workbuddy-cloud-sdk');
    client = sdk.createWorkBuddyCloud({
      endpoint: cfg.endpoint,
      publishableKey: cfg.publishableKey
    });
    mode = 'sdk';
  } catch (e) {
    client = null;
    mode = 'rest';
  }
  return { mode };
}

/* ---------------------------------------------------------------- REST 兜底 */

const REST = '/.cloud/database/rest/';

function restHeaders(extra) {
  return Object.assign(
    {
      'x-wb-webapp-access-key': cfg.publishableKey,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    extra || {}
  );
}

async function rest(method, pathQuery, body, prefer) {
  const res = await fetch(cfg.endpoint + REST + pathQuery, {
    method,
    headers: restHeaders(prefer ? { Prefer: prefer } : null),
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (e) {
    data = null;
  }
  if (!res.ok) {
    const msg = (data && (data.message || data.error_description || data.error)) || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

/* ---------------------------------------------------------------- 统一接口 */

const db = {
  async select(table, orderCol) {
    if (mode === 'sdk') {
      let q = client.database.from(table).select('*');
      if (orderCol) q = q.order(orderCol, { ascending: true });
      const { data, error } = await q;
      if (error) throw new Error(error.message || 'select failed');
      return data || [];
    }
    if (mode === 'rest') {
      const suffix = orderCol ? `&order=${orderCol}.asc` : '';
      return rest('GET', `${table}?select=*${suffix}`);
    }
    throw new Error('cloud disabled');
  },

  async deleteAll(table) {
    if (mode === 'sdk') {
      const { error } = await client.database.from(table).delete().not('id', 'is', null);
      if (error) throw new Error(error.message || 'delete failed');
      return true;
    }
    if (mode === 'rest') {
      await rest('DELETE', `${table}?id=not.is.null`);
      return true;
    }
    throw new Error('cloud disabled');
  },

  async insert(table, rows) {
    const list = Array.isArray(rows) ? rows : [rows];
    if (!list.length) return [];
    if (mode === 'sdk') {
      const { data, error } = await client.database.from(table).insert(list).select();
      if (error) throw new Error(error.message || 'insert failed');
      return data || [];
    }
    if (mode === 'rest') return rest('POST', table, list, 'return=representation');
    throw new Error('cloud disabled');
  },

  async upsert(table, row) {
    if (mode === 'sdk') {
      const { error } = await client.database.from(table).upsert(row);
      if (error) throw new Error(error.message || 'upsert failed');
      return true;
    }
    if (mode === 'rest') {
      await rest('POST', table, row, 'resolution=merge-duplicates,return=minimal');
      return true;
    }
    throw new Error('cloud disabled');
  }
};

/* ---------------------------------------------------------------- 业务封装 */

const health = { mode: 'disabled', lastSyncAt: 0, lastError: '' };

function status() {
  return {
    mode,
    lastSyncAt: health.lastSyncAt,
    lastError: health.lastError,
    ok: mode !== 'disabled' && !health.lastError
  };
}

function note(ok, err) {
  if (ok) {
    health.lastSyncAt = Date.now();
    health.lastError = '';
  } else {
    health.lastError = String((err && err.message) || err || '同步失败').slice(0, 160);
    console.error('[cloud]', health.lastError);
  }
}

/** 读取题库（按 sort_order 排序） */
async function loadQuestions() {
  if (mode === 'disabled') return null;
  try {
    const rows = await db.select('race_questions', 'sort_order');
    note(true);
    return rows.map((r) => ({
      id: r.id,
      module: r.module,
      type: r.type,
      stem: r.stem,
      options: r.options || [],
      answer: r.answer || [],
      analysis: r.analysis || '',
      score: Number(r.score),
      difficulty: r.difficulty || '中',
      enabled: r.enabled !== false
    }));
  } catch (e) {
    note(false, e);
    return null;
  }
}

/** 整表替换题库 */
async function replaceQuestions(items) {
  if (mode === 'disabled') return false;
  try {
    await db.deleteAll('race_questions');
    const rows = items.map((q, i) => ({
      id: q.id,
      module: q.module,
      type: q.type,
      stem: q.stem,
      options: q.options || [],
      answer: q.answer || [],
      analysis: q.analysis || '',
      score: q.score,
      difficulty: q.difficulty || '中',
      enabled: q.enabled !== false,
      sort_order: i
    }));
    for (let i = 0; i < rows.length; i += 50) {
      await db.insert('race_questions', rows.slice(i, i + 50));
    }
    note(true);
    return true;
  } catch (e) {
    note(false, e);
    return false;
  }
}

/**
 * 保存对局快照（含登录会话）。
 * 写入串行化：reset→start 这类连续动作若并发，旧快照可能后落地把新状态覆盖掉。
 */
let saveChain = Promise.resolve();

function saveState(key, payload) {
  if (mode === 'disabled') return Promise.resolve(false);
  // 兼容旧调用：saveState(payload) 视为主队（key=1）。
  if (payload === undefined && key && typeof key === 'object') { payload = key; key = 1; }
  // 0  reserved for cross-team match snapshots; 1/2+ are per-team game snapshots.
  const rowId = Number.isFinite(Number(key)) ? Number(key) : 1;
  saveChain = saveChain
    .catch(() => null)
    .then(async () => {
      try {
        await db.upsert('race_state', { id: rowId, payload, updated_at: new Date().toISOString() });
        note(true);
        return true;
      } catch (e) {
        note(false, e);
        return false;
      }
    });
  return saveChain;
}

/** 读取对局快照（按队伍 key 取对应行） */
async function loadState(key = 1) {
  if (mode === 'disabled') return null;
  try {
    const rows = await db.select('race_state');
    note(true);
    const rowId = Number.isFinite(Number(key)) ? Number(key) : 1;
    const row = (rows || []).find((r) => Number(r.id) === rowId);
    return row ? row.payload : null;
  } catch (e) {
    note(false, e);
    return null;
  }
}

/** 写入一条成绩 */
async function addResult(result) {
  if (mode === 'disabled') return false;
  try {
    await db.insert('race_results', {
      team: result.team,
      total: result.total,
      relay: result.relay,
      buzzer: result.buzzer,
      ai: result.ai,
      used_seconds: result.usedSeconds,
      detail: result.detail || {}
    });
    note(true);
    return true;
  } catch (e) {
    note(false, e);
    return false;
  }
}

/** 历史成绩（最近 N 条） */
async function listResults(limit) {
  if (mode === 'disabled') return [];
  try {
    const rows = await db.select('race_results');
    note(true);
    return rows
      .sort((a, b) => String(b.played_at).localeCompare(String(a.played_at)))
      .slice(0, limit || 20);
  } catch (e) {
    note(false, e);
    return [];
  }
}

module.exports = {
  init,
  status,
  loadQuestions,
  replaceQuestions,
  loadState,
  saveState,
  addResult,
  listResults
};
