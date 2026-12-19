(function () {
  'use strict';

  var TOKEN = sessionStorage.getItem('race_token') || '';
  var ST = null;
  var bank = [];
  var capId = '';
  var SCOPE = 'team';
  var teamSwitchBound = false;

  function loadTeams() {
    fetch('/api/teams', { headers: headers(), cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.items) return;
        var sel = $('teamSwitch');
        if (sel.options.length !== d.items.length) {
          sel.innerHTML = d.items.map(function (t) {
            return '<option value="' + esc(t.id) + '">' + esc(t.name) + '</option>';
          }).join('');
        }
        if (d.current) sel.value = d.current;
        sel.classList.remove('hidden');
        if (!teamSwitchBound) {
          teamSwitchBound = true;
          sel.addEventListener('change', function () {
            post('host.view', { teamId: sel.value }).then(function (res) {
              if (res && res.ok) { loadHistory(); }
            });
          });
        }
      })
      .catch(function () {});
  }

  var gate = document.getElementById('gate');
  var dash = document.getElementById('dash');

  function $(id) {
    return document.getElementById(id);
  }

  function fmt(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function headers() {
    return { 'Content-Type': 'application/json', 'X-Race-Token': TOKEN, Authorization: 'Bearer ' + TOKEN };
  }

  /* ---------------------------------------------------------- 登录 */

  function loadCaptcha() {
    fetch('/api/captcha', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        capId = d.id;
        $('hCapImg').src = d.image;
      });
  }

  $('hCapImg').addEventListener('click', loadCaptcha);

  $('hBtn').addEventListener('click', function () {
    $('hErr').textContent = '';
    var acc = $('hAcc').value.trim();
    var pwd = $('hPwd').value;
    var cap = $('hCap').value.trim();
    if (!acc || !pwd) {
      $('hErr').textContent = '请输入账号与密码';
      return;
    }
    if (!cap) {
      $('hErr').textContent = '请输入验证码';
      return;
    }
    fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'host', account: acc, password: pwd, captcha: cap, captchaId: capId })
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) {
          $('hErr').textContent = res.d.error || '登录失败';
          loadCaptcha();
          $('hCap').value = '';
          return;
        }
        TOKEN = res.d.token;
        sessionStorage.setItem('race_token', TOKEN);
        sessionStorage.setItem('race_role', 'host');
        enter();
      })
      .catch(function () {
        $('hErr').textContent = '网络异常';
      });
  });

  /* ---------------------------------------------------------- 进入 */

  function enter() {
    fetch('/api/me', { headers: headers() })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (me) {
        if (!me || me.role !== 'host') {
          gate.classList.remove('hidden');
          loadCaptcha();
          return;
        }
        gate.classList.add('hidden');
        dash.classList.remove('hidden');
        SCOPE = me.scope || 'team';
        $('htTeam').textContent = me.team.name + ' · ' + me.team.school + (SCOPE === 'all' ? ' · 总控' : '');
        if (SCOPE === 'all') loadTeams();
        loadBank();
        loadHistory();
        connect();
      })
      .catch(function () {
        gate.classList.remove('hidden');
        loadCaptcha();
      });
  }

  function connect() {
    var es = new EventSource('/api/stream/' + encodeURIComponent(TOKEN));
    es.addEventListener('state', function (e) {
      $('liveDot').classList.add('on');
      try {
        ST = JSON.parse(e.data);
        if (ST && ST.viewer) $('htTeam').textContent = ST.team.name + ' · ' + ST.team.school + (ST.viewer.scope === 'all' ? ' · 总控' : '');
        render();
      } catch (err) {}
    });
    es.onerror = function () {
      $('liveDot').classList.remove('on');
    };
  }

  /* ---------------------------------------------------------- 渲染 */

  function render() {
    if (!ST) return;

    if (ST.version && $('verLabel')) $('verLabel').textContent = 'v' + ST.version;

    var left = ST.total.remaining;
    $('clockBig').textContent = fmt(left);
    $('clockBig').classList.toggle('warn', left <= 300 && ST.phase !== 'idle');
    if ($('clockCap')) $('clockCap').textContent = '剩余总时长 · 11.6 正式流程 40 分 30 秒（切换窗口另计）';

    var phaseName = { idle: '未开始', relay: '个人接力', buzzer: '团队抢答', ai: 'AI 专项', finished: '已结束' }[ST.phase] || ST.phase;
    if (ST.paused) phaseName += ' · 已暂停';
    $('phaseChip').textContent = phaseName;
    $('phaseChip').classList.toggle('live', ST.phase !== 'idle' && ST.phase !== 'finished');

    // 模块进度
    var mods = [
      ['relay', '个人接力'],
      ['buzzer', '团队抢答'],
      ['ai', 'AI 专项']
    ];
    $('modBars').innerHTML = mods.map(function (m) {
      var mo = ST.modules[m[0]];
      var pct = mo.status === 'done' ? 100 : Math.min(100, Math.round(((mo.duration - mo.remaining) / mo.duration) * 100));
      return (
        '<div class="bar-row ' + (mo.status === 'active' ? 'active' : mo.status === 'done' ? 'done' : '') + '">' +
        '<span>' + m[1] + '</span>' +
        '<span class="bar-track"><span class="bar-fill" style="width:' + pct + '%"></span></span>' +
        '<span class="bar-time">' + fmt(mo.remaining) + '</span>' +
        '</div>'
      );
    }).join('');

    // 席位
    $('seats').innerHTML = (ST.roster || []).map(function (m) {
      var info = (ST.relay.seats || {})[m.seat] || {};
      var online = ST.presence && ST.presence.player && ST.presence.player[m.seat];
      var status = info.finished ? '已交卷 ' + fmt(info.timeUsed) : info.started ? '作答中' : '未开始';
      return (
        '<div class="seat-card ' + (online ? 'on' : '') + '">' +
        '<div class="no">' + esc(m.seat) + '</div>' +
        '<div class="nm">' + esc(m.name) + '</div>' +
        '<div class="stt ' + (online ? 'on' : '') + '">' + (online ? '在线' : '离线') + ' · ' + status + '</div>' +
        '</div>'
      );
    }).join('');

    // 分数
    $('scoreBadge').textContent = ST.score.total + ' / ' + ST.maxScore;
    $('modScores').innerHTML =
      '<div><div class="k">个人接力</div><div class="v">' + ST.score.relay + '</div></div>' +
      '<div><div class="k">团队抢答</div><div class="v">' + ST.score.buzzer + '</div></div>' +
      '<div><div class="k">AI 专项</div><div class="v">' + ST.score.ai + '</div></div>';

    // 抢答预览
    var b = ST.buzzer;
    $('buzzState').textContent = ST.phase !== 'buzzer' ? '未进入' : '第 ' + b.round + '/' + b.rounds + ' 题 · ' +
      (b.reading ? '准备倒计时 ' + b.readingRemaining + ' 秒' : ({ idle: '待开放', open: '60秒作答中', locked: '已锁定', answered: '已作答' }[b.status] || b.status));
    $('buzzPreview').innerHTML = buzzPreview();
    var model=ST.buzzer.opponentModel;
    $('buzzModel').textContent=model?model.label+' · '+model.steps.join(' → ')+'；'+model.count+'支对手，限时内提交中位数'+(model.medianMs==null?'—':(model.medianMs/1000).toFixed(1)+'秒')+'，预计超时'+model.timedOut+'队':'发题后显示本题对手耗时依据';

    $('aiState').textContent = ST.phase !== 'ai' ? '未进入' : (!ST.ai.allowed ? '等待放行' : (ST.ai.ready ? '准备倒计时 ' + ST.ai.readyRemaining + ' 秒' : '已放行 ' + ST.ai.index + '/' + ST.ai.total));
    $('aiPreview').innerHTML = aiPreview();

    // 按钮状态
    setBtn('start', ST.phase === 'idle' && !ST.paused);
    setBtn('pause', ['relay', 'buzzer', 'ai'].indexOf(ST.phase) >= 0 && !ST.paused);
    setBtn('resume', ST.paused);
    setBtn('nextPhase', ['relay', 'buzzer', 'ai'].indexOf(ST.phase) >= 0);
    setBtn('buzzOpen', ST.phase === 'buzzer' && b.status === 'idle' && !ST.paused);
    setBtn('buzzLock', ST.phase === 'buzzer' && b.status === 'open');
    setBtn('buzzNext', ST.phase === 'buzzer' && b.status === 'answered');
    setBtn('aiAllow', ST.phase === 'ai' && !ST.ai.allowed);
    setBtn('aiFinish', ST.phase === 'ai');

    renderCloud();
    renderVersus();
    renderCompare();

    if (ST.phase !== lastPhase) {
      if (ST.phase === 'finished') loadHistory();
      lastPhase = ST.phase;
    }

    // 11.6 是唯一口径，只读展示始终跟随当前场次，不提供切换。
    $('cfgBuzzer').value = ST.settings.buzzerSeconds / 60;

    // 题目乱序：开赛前可开关、可反复换顺序；开赛后锁定。
    if ($('shuffleToggle')) {
      var shuffleOn = !!ST.settings.shuffle, idle = ST.phase === 'idle';
      $('shuffleToggle').textContent = '题目乱序：' + (shuffleOn ? '开' : '关');
      $('shuffleToggle').classList.toggle('on', shuffleOn);
      $('shuffleToggle').disabled = !idle;
      $('shuffleRefresh').disabled = !shuffleOn || !idle;
      $('shuffleState').textContent = shuffleOn
        ? '开赛按乱序发题 · 第 ' + (ST.settings.shuffleSalt || 0) + ' 种顺序'
        : '开赛后按多选→单选→判断发放';
    }

    // 赛制输入回填
    if (ST.phase === 'idle') {
      $('cfgRelay').value = ST.settings.relaySeconds / 60;
      $('cfgAi').value = ST.settings.aiSeconds / 60;
      $('cfgPerSeat').value = '5 / 5 / 10';
      $('cfgRounds').value = 10;
      $('cfgAiCount').value = 10;
      if(document.activeElement.tagName !== 'SELECT'){ $('cfgMode').value=ST.settings.mode; $('cfgControl').value=ST.settings.autoAdvance?'auto':'host'; $('cfgRanking').value=ST.settings.rankMode; }
    }
  }

  function renderCloud() {
    var el = $('cloudState');
    if (!el || !ST || !ST.cloud) return;
    var c = ST.cloud;
    if (c.mode === 'disabled') {
      el.textContent = '云同步：未启用';
      el.className = 'mini off';
      return;
    }
    if (c.lastError) {
      el.textContent = '云同步：异常';
      el.className = 'mini off';
      el.title = c.lastError;
      return;
    }
    var when = c.lastSyncAt ? new Date(c.lastSyncAt).toTimeString().slice(0, 8) : '';
    el.textContent = '云同步：正常' + (when ? ' · ' + when : '');
    el.className = 'mini on';
    el.title = '';
  }

  /* ---------------------------------------------------------- 两队实时对抗 */

  var STAGE_NAME = { idle: '待开赛', relay: '个人接力', switch: '切换窗口', buzzer: '团队抢答', ai: 'AI 专项', finished: '已结束' };

  function renderVersus() {
    var m = ST.match || { mode: 'training', stage: 'idle' };
    var badge = $('versusState');
    if (!badge) return;
    var versus = m.mode === 'versus';
    badge.textContent = versus ? '对抗中 · ' + (STAGE_NAME[m.stage] || m.stage) : '训练模式';
    badge.className = 'mini ' + (versus ? 'on' : 'off');
    if ($('matchMode') && document.activeElement !== $('matchMode')) $('matchMode').value = m.mode;
    if (versus) {
      var txt = '场次阶段：' + (STAGE_NAME[m.stage] || m.stage) + ' · 共用试卷 ' + (m.seed || '随机');
      if (m.paused) txt += ' · 已暂停';
      if (m.switchLabel) txt += ' · ' + m.switchLabel;
      if (ST.awaitingMatch) txt += ' · 本队等待统一放行（剩余 ' + fmt(ST.switchRemaining) + '）';
      $('matchLog').textContent = txt;
    } else {
      $('matchLog').textContent = '当前为训练模式：两队各自独立对局，抢答保留 84 队模拟对手。选择「两队实时对抗」并应用后，由总控统一开赛；两队同时拿到同一套 40 题、共用同一时钟。';
    }
    $('matchStart').disabled = !versus || m.stage !== 'idle';
    $('matchSkip').disabled = !versus || m.stage !== 'switch';
    $('matchPause').disabled = !versus || !!m.paused || m.stage === 'idle' || !!m.finished;
    $('matchResume').disabled = !versus || !m.paused;
    $('matchApply').disabled = versus && m.stage !== 'idle';
    $('matchReset').disabled = !versus;
  }

  function renderCompare() {
    var box = $('compareBoard'), stage = $('compareStage');
    if (!box) return;
    var v = ST.versus;
    if (!v) {
      stage.textContent = '—';
      box.innerHTML = '<p class="muted">仅在「两队实时对抗」中由总控查看实时比分与用时差异；队员端作答过程中不可见，比赛结束后才向队员开放精简对比。</p>';
      return;
    }
    var x = v.teams[0], y = v.teams[1], d = v.diffs;
    var winner = v.winner === 'draw' ? '平局' : ((v.teams.filter(function (t) { return t.teamId === v.winner; })[0] || {}).name || '—');
    stage.textContent = v.finished ? '对抗结束' : (v.paused ? '已暂停' : '实时更新');
    var html = '<div class="vs-head"><span class="vs-chip ' + (v.finished ? 'done' : '') + '">' + (v.finished ? '已结束' : '进行中') + '</span>' +
      '<span>共用试卷 ' + esc(v.seed) + '</span><span>胜方：' + esc(winner) + '</span></div>';
    if (v.switch && v.switch.label && v.switch.remaining > 0) {
      html += '<div class="switch-banner">按 11.6 流程预留 <b>' + esc(v.switch.label) + '</b>，剩余 <b>' + fmt(v.switch.remaining) + '</b>。两队时钟已同步，窗口结束后由场次统一放行；演练时可点「跳过切换等待」。</div>';
    }
    html += '<div class="vs-grid">' + [x, y].map(function (t) {
      return '<div class="vs-team ' + (v.winner === t.teamId ? 'win' : '') + '">' +
        '<div class="vs-name">' + esc(t.name) + (v.winner === t.teamId ? ' · 领先' : '') + '</div>' +
        '<div class="vs-score">' + Number(t.score.total).toFixed(1) + '<small> / 100 分</small></div>' +
        '<div class="vs-rows">' +
        '<span>接力 <b>' + Number(t.score.relay).toFixed(1) + '</b></span><span>抢答 <b>' + Number(t.score.buzzer).toFixed(1) + '</b></span>' +
        '<span>AI <b>' + Number(t.score.ai).toFixed(1) + '</b></span><span>极速对抗用时 <b>' + Number(t.usedSeconds || 0).toFixed(1) + 's</b></span>' +
        '<span>答对 <b>' + (t.correctCount == null ? '—' : t.correctCount) + '</b></span><span>状态 <b>' + esc(t.phase || '—') + '</b></span>' +
        '</div></div>';
    }).join('') + '</div>';
    html += '<div class="vs-diff"><table><thead><tr><th>对比项</th><th>' + esc(x.name) + ' − ' + esc(y.name) + '</th></tr></thead><tbody>' +
      [['总分', 'total', ' 分'], ['个人接力', 'relay', ' 分'], ['团队抢答', 'buzzer', ' 分'], ['AI 专项', 'ai', ' 分'], ['极速对抗用时', 'usedSeconds', ' s']].map(function (r) {
        var val = Number(d[r[1]] || 0);
        return '<tr><td>' + r[0] + '</td><td class="' + (val > 0 ? 'pos' : val < 0 ? 'neg' : '') + '">' + (val > 0 ? '+' : '') + val.toFixed(1) + r[2] + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    if (d.buzzerByRound && d.buzzerByRound.length) {
      html += '<div class="vs-diff"><table><thead><tr><th>抢答题</th><th>提交用时差（秒）</th><th>得分差</th></tr></thead><tbody>' +
        d.buzzerByRound.map(function (r) {
          return '<tr><td>第 ' + r.round + ' 题</td><td>' + (Number(r.ms || 0) / 1000).toFixed(2) + '</td><td>' + (r.gained > 0 ? '+' : '') + Number(r.gained || 0).toFixed(1) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    if (d.relayBySeat && Object.keys(d.relayBySeat).length) {
      html += '<div class="vs-diff"><table><thead><tr><th>接力席位</th><th>耗时差（秒）</th></tr></thead><tbody>' +
        Object.keys(d.relayBySeat).map(function (k) {
          return '<tr><td>' + esc(k) + ' 号</td><td>' + Number(d.relayBySeat[k] || 0).toFixed(1) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    box.innerHTML = html;
  }

  function setBtn(name, enabled) {
    var el = document.querySelector('[data-host="' + name + '"]');
    if (el) el.disabled = !enabled;
  }

  function findAnswer(id, arr) {
    var hit = (arr || []).filter(function (x) { return x.id === id; })[0];
    return hit || null;
  }

  function buzzPreview() {
    if (ST.phase !== 'buzzer') return '尚未发题';
    // 15 秒准备倒计时内服务端不下发题目，控场台只显示倒计时，避免题目提前外泄。
    if (ST.buzzer.reading) return '准备倒计时 ' + ST.buzzer.readingRemaining + ' 秒，结束后显示题目';
    if (!ST.buzzer.question) return '尚未发题';
    var q = ST.buzzer.question, r = (ST.review || []).find(function (x) { return x.id === q.id; });
    return '<div>' + esc(q.stem) + '</div><div>正确答案：' + esc(r ? r.answer.join('') : '—') + ' · 本题剩余 ' + fmt(ST.buzzer.remaining) + '</div><p>' + esc(ST.rankingNotice) + '</p>';
  }
  function aiPreview() {
    if (ST.phase !== 'ai') return '尚未进入作答';
    if (ST.ai.ready) return '准备倒计时 ' + ST.ai.readyRemaining + ' 秒，结束后显示第 1 题';
    if (!ST.ai.question) return '尚未进入作答';
    var q = ST.ai.question, r = (ST.review || []).find(function (x) { return x.id === q.id; });
    return '<div>' + esc(q.stem) + '</div><div>正确答案：' + esc(r ? r.answer.join('') : '—') + '</div>';
  }

  /* ---------------------------------------------------------- 动作 */

  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-host]');
    if (!btn) return;
    var action = btn.getAttribute('data-host');
    if (action === 'reset' && !confirm('确认重置对局？当前进度将清空。')) return;
    btn.disabled = true;
    post('host.' + action, {}).then(function () {
      btn.disabled = false;
    });
  });

  function post(type, payload) {
    return fetch('/api/action', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ type: type, payload: payload || {} })
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) alert(res.d.error || '操作失败');
        return res;
      })
      .catch(function () {
        alert('网络异常');
      });
  }

  $('saveCfg').addEventListener('click', function () {
    post('host.settings', {
      mode:$('cfgMode').value, autoAdvance:$('cfgControl').value==='auto',
      rankMode:$('cfgRanking').value, flow:'official'
    }).then(function(res){if(res&&res.ok)alert('训练设置已保存，正式时长与题量保持固定');});
  });

  function matchPost(type, payload, okText) {
    return post(type, payload || {}).then(function (res) {
      if (res && res.ok && okText && $('matchLog')) $('matchLog').textContent = okText;
      return res;
    });
  }
  // 页面可能被 CDN 缓存成旧版 HTML，缺元素时静默跳过而不是让整段脚本中断。
  function onMatch(id, fn) { var el = $(id); if (el) el.addEventListener('click', fn); }
  onMatch('matchApply', function () {
    var mode = $('matchMode').value;
    matchPost('match.mode', { mode: mode }, mode === 'versus'
      ? '已切换到「两队实时对抗」。请确认两队都处于未开始状态，再点「统一开赛」。'
      : '已切回训练模式，两队恢复各自独立对局。');
  });
  onMatch('matchStart', function () {
    if (!confirm('确认统一开赛？两队将同时拿到同一套 40 题并启动同一时钟。')) return;
    matchPost('match.start', { seed: $('matchSeed') ? $('matchSeed').value.trim() : '' }, '两队已同时开赛，按 11.6 流程统一推进。');
  });
  onMatch('matchSkip', function () {
    matchPost('match.skip', {}, '已跳过切换等待，两队统一放行到下一环节。');
  });
  onMatch('matchPause', function () { matchPost('match.pause', {}, '场次已暂停，两队时钟同时冻结。'); });
  onMatch('matchResume', function () { matchPost('match.resume', {}, '场次已继续。'); });
  onMatch('matchReset', function () {
    if (!confirm('确认重置对抗场次？两队当前进度都会清空。')) return;
    matchPost('match.reset', {}, '场次已重置，可重新选择模式。');
  });

  $('logoutBtn').addEventListener('click', function () {
    fetch('/api/logout', { method: 'POST', headers: headers() }).catch(function () {});
    sessionStorage.removeItem('race_token');
    location.href = '/';
  });

  /* ---------------------------------------------------------- 历史成绩 */

  var lastPhase = '';
  var historyItems = [];
  var openedHistory = -1;

  // 云端旧记录可能缺字段或存了字符串 "NaN"，展示前统一兜底，避免出现 NaN 分 / aN-aN。
  function num(v) {
    var n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }
  function dateLabel(v) {
    var t = new Date(v);
    if (!Number.isFinite(t.getTime())) return '—';
    var p = function (n) { return ('0' + n).slice(-2); };
    return p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes());
  }
  var HISTORY_STATUS = {
    correct: '答对得分', wrong: '答错', skipped: '跳题', unanswered: '未作答',
    timeout: '已打开未提交', unopened: '未打开', 'correct-slow': '答对但排名靠后',
    'pending-ranking': '得分待排名', 'pending-versus': '等待两队裁决'
  };
  var MODULE_NAME = { relay: '个人接力', buzzer: '团队抢答', ai: 'AI 专项' };

  function historyDetail(x) {
    var d = (x && x.detail && typeof x.detail === 'object') ? x.detail : {};
    var rows = Array.isArray(d.rows) ? d.rows : [];
    var used = Math.round(num(x && x.used_seconds));
    var html = '<div class="history-detail"><div class="hd-grid">' +
      [['总分', num(x && x.total) + ' 分'], ['个人接力', num(x && x.relay) + ' 分'],
        ['团队抢答', num(x && x.buzzer) + ' 分'], ['AI 专项', num(x && x.ai) + ' 分'],
        ['运行用时', Math.floor(used / 60) + ' 分 ' + (used % 60) + ' 秒'],
        ['试卷编号', d.seed || (x && x.seed) || '—']].map(function (r) {
        return '<div><span>' + r[0] + '</span><b>' + esc(r[1]) + '</b></div>';
      }).join('') + '</div>';
    if (d.relayTimes && typeof d.relayTimes === 'object') {
      html += '<p class="hd-note">接力各棒用时：' + Object.keys(d.relayTimes).sort().map(function (k) {
        return k + '号 ' + (Math.round(num(d.relayTimes[k]) * 10) / 10) + ' 秒';
      }).join(' · ') + '</p>';
    }
    if (!rows.length) {
      html += '<p class="hd-note">该场记录未保存逐题复盘（旧格式或云端精简记录），仅能展示汇总分数与用时。</p>';
    } else {
      html += '<div class="vs-diff"><table><thead><tr><th>环节 / 题号</th><th>作答</th><th>得分</th><th>用时</th><th>正确答案</th></tr></thead><tbody>' +
        rows.map(function (r) {
          var seat = r.seat && r.seat !== 'team' ? r.seat + '号 ' : '';
          var status = HISTORY_STATUS[r.status] || r.status || '—';
          // 作答与正确答案都带上选项原文：只给字母的话控场台也无法复核选项内容。
          var optMap = {};
          (Array.isArray(r.options) ? r.options : []).forEach(function (o) { if (o && o.key) optMap[o.key] = o.text; });
          function withText(keys) {
            return keys.map(function (k) { return optMap[k] ? k + '. ' + optMap[k] : k; }).join('；');
          }
          var ansKeys = Array.isArray(r.answer) ? r.answer : (r.answer ? [r.answer] : []);
          var choiceKeys = Array.isArray(r.choice) ? r.choice : [];
          var answer = ansKeys.length ? withText(ansKeys) : '—';
          var choice = choiceKeys.length ? withText(choiceKeys) : '未提交';
          return '<tr><td>' + esc(MODULE_NAME[r.module] || r.module || '—') + ' · ' + esc(seat) + '第' + (r.index == null ? '—' : num(r.index)) + '题</td>' +
            '<td><div class="hd-clip" title="' + esc(status) + '（' + esc(choice) + '）">' + esc(status) + '（' + esc(choice) + '）</div></td>' +
            '<td>' + (num(r.gained) > 0 ? '+' : '') + num(r.gained) + '</td>' +
            '<td>' + (num(r.timeMs) / 1000).toFixed(2) + 's</td>' +
            '<td><div class="hd-clip" title="' + esc(answer) + '">' + esc(answer) + '</div></td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    return html + '</div>';
  }

  function renderHistory() {
    var items = historyItems;
    $('historyCount').textContent = items.length ? '最近 ' + items.length + ' 场' : '暂无记录';
    if (!items.length) { $('historyList').innerHTML = '暂无记录'; return; }
    $('historyList').innerHTML = items.map(function (x, i) {
      var used = Math.round(num(x && x.used_seconds));
      var open = openedHistory === i;
      return '<div class="history-item clickable' + (open ? ' open' : '') + '" data-history="' + i + '" title="点击查看逐题得分与用时">' +
        '<div class="hi-top"><span class="hi-score">' + num(x && x.total) + ' 分</span>' +
        '<span class="hi-time">' + esc(dateLabel(x && x.played_at)) + '</span></div>' +
        '<div class="hi-meta">接力 ' + num(x && x.relay) + ' · 抢答 ' + num(x && x.buzzer) + ' · AI ' + num(x && x.ai) +
        '<br>用时 ' + Math.floor(used / 60) + ' 分 ' + (used % 60) + ' 秒 · ' + esc((x && x.team) || '') +
        '<span class="hi-toggle">' + (open ? '收起明细 ▲' : '点击查看逐题明细 ▼') + '</span></div>' +
        (open ? historyDetail(x) : '') + '</div>';
    }).join('');
  }

  function loadHistory() {
    if (!TOKEN) return;
    fetch('/api/history', { headers: headers() })
      .then(function (r) { return r.ok ? r.json() : { items: [] }; })
      .then(function (d) {
        historyItems = Array.isArray(d.items) ? d.items : [];
        if (openedHistory >= historyItems.length) openedHistory = -1;
        renderHistory();
      })
      .catch(function () {});
  }

  document.addEventListener('click', function (e) {
    var card = e.target.closest && e.target.closest('[data-history]');
    if (!card) return;
    var i = Number(card.getAttribute('data-history'));
    if (!Number.isFinite(i)) return;
    openedHistory = openedHistory === i ? -1 : i;
    renderHistory();
  });

  /* ---------------------------------------------------------- 题库 */

  function loadBank() {
    fetch('/api/questions', { headers: headers() })
      .then(function (r) { return r.ok ? r.json() : { items: [] }; })
      .then(function (d) {
        bank = d.items || [];
        if($('bankLog').textContent==='尚未导入题库')$('bankLog').textContent='已加载 '+bank.length+' 题';
        renderBank();
      })
      .catch(function () {});
  }

  function renderBank() {
    $('bankCount').textContent = '共 ' + bank.length + ' 题';
    var typeName = { single: '单选', multi: '多选', judge: '判断' };
    var modName = { relay: '接力', buzzer: '抢答', ai: 'AI', shared:'共用题库' };
    $('bankList').innerHTML = bank.slice(0, 60).map(function (q) {
      return (
        '<div class="bank-item">' +
        '<div class="meta"><span class="chip ' + (q.type === 'single' ? '' : q.type) + '">' + (typeName[q.type] || q.type) + '</span>' +
        '<span>' + (modName[q.module] || q.module) + '</span><span>' + q.score + ' 分</span>' +
        '<span style="margin-left:auto" class="ans">答案 ' + esc(q.answer.join('')) + '</span></div>' +
        esc(q.stem.slice(0, 90)) +
        '</div>'
      );
    }).join('');
  }

  $('bankRefresh').addEventListener('click', loadBank);

  $('bankClear').addEventListener('click', function () {
    if (!confirm('确认清空题库？此操作不可撤销。')) return;
    fetch('/api/questions/clear', { method: 'POST', headers: headers() })
      .then(function (r) { return r.json(); })
      .then(function () {
        $('bankLog').textContent = '题库已清空';
        loadBank();
      });
  });

  $('bankFile').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    $('bankLog').textContent = '正在解析 ' + file.name + ' …';

    var lower = file.name.toLowerCase();
    var reader = new FileReader();

    if (lower.slice(-4) === '.csv') {
      reader.onload = function () {
        try {
          var rows = parseCsv(String(reader.result || ''));
          sendImport(QuestionBankImport.parseSheets({CSV:rows},{fileName:file.name}), file.name);
        } catch (err) {
          $('bankLog').innerHTML = '<span class="err">CSV 解析失败：' + esc(err.message) + '</span>';
        }
      };
      reader.readAsText(file, 'utf-8');
      return;
    }

    if (typeof XLSX === 'undefined') {
      $('bankLog').innerHTML = '<span class="err">Excel 解析组件未加载（可能无外网）。请将表格另存为 CSV 后导入。</span>';
      return;
    }

    reader.onload = function () {
      try {
        var wb = XLSX.read(new Uint8Array(reader.result), { type: 'array' });
        var sheets={};
        wb.SheetNames.forEach(function(name){sheets[name]=XLSX.utils.sheet_to_json(wb.Sheets[name],{header:1,defval:'',raw:false});});
        sendImport(QuestionBankImport.parseSheets(sheets,{fileName:file.name}), file.name);
      } catch (err) {
        $('bankLog').innerHTML = '<span class="err">Excel 解析失败：' + esc(err.message) + '</span>';
      }
    };
    reader.readAsArrayBuffer(file);
  });

  function parseCsv(text) {
    text=text.replace(/^\uFEFF/,'');
    var rows=[],row=[],cell='',quoted=false;
    for(var i=0;i<text.length;i++){
      var c=text[i];
      if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}
      else if(c===','&&!quoted){row.push(cell);cell='';}
      else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);if(row.some(function(x){return x.trim();}))rows.push(row);row=[];cell='';}
      else cell+=c;
    }
    if(quoted)throw Error('CSV引号未闭合');
    row.push(cell);if(row.some(function(x){return x.trim();}))rows.push(row);
    var head=rows.shift()||[];
    return rows.map(function(cells){var r={};head.forEach(function(h,i){r[h.trim()]=(cells[i]||'').trim();});return r;});
  }

  function sendImport(parsed, filename) {
    if(parsed.errors.length){$('bankLog').textContent='尚未导入：'+parsed.errors.slice(0,12).map(function(e){return e.sheet+'第'+e.row+'行 '+e.message;}).join('；');return;}
    var items=parsed.items;
    if(!items.length){$('bankLog').textContent='未找到题目，请检查题干、答案和题型列或题型工作表。';return;}
    if(!confirm('将载入'+items.length+'道题并替换当前题库，旧题库会在服务器备份。确认？')){$('bankLog').textContent='已取消导入；已解析 '+items.length+' 题，原题库保留。';return;}
    fetch('/api/questions/import', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ items: items, mode: 'replace', source: filename, aiScope:'related' })
    })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if(d.error){$('bankLog').textContent=d.error+'；'+(d.errors||[]).map(function(e){return '第'+e.row+'行：'+e.reason;}).join('；');return;}
        var html = '导入完成：成功 ' + d.imported + ' 题，当前题库 ' + d.total + ' 题';
        if(parsed.warnings.length)html+='<br>已记录'+parsed.warnings.length+'项格式清理或题型修正。';
        if (d.errors && d.errors.length) {
          html += '<br><span class="err">有 ' + d.errors.length + ' 行未通过校验：</span>';
          html += d.errors.map(function (e) { return '<br><span class="err">第 ' + e.row + ' 行 — ' + esc(e.reason) + '</span>'; }).join('');
        }
        $('bankLog').innerHTML = html;
        loadBank();
      })
      .catch(function () {
        $('bankLog').innerHTML = '<span class="err">导入请求失败</span>';
      });
  }

  $('bankBundled').addEventListener('click',async function(){
    try{
      var r=await fetch('/api/questions/bundled',{headers:headers()}),d=await r.json();
      if(!r.ok)throw Error(d.error);
      if(!confirm('将载入随代码提供的'+d.items.length+'道题，替换当前题库，并备份旧题库。确认？'))return;
      r=await fetch('/api/questions/import',{method:'POST',headers:headers(),body:JSON.stringify({items:d.items,mode:'replace',source:d.source,aiScope:d.aiScope||'related'})});d=await r.json();
      if(!r.ok)throw Error(d.error);
      $('bankLog').textContent='已载入'+d.total+'道题';loadBank();
    }catch(e){$('bankLog').textContent=e.message;}
  });

  /* ---------------------------------------------------------- 启动 */

  if (TOKEN) {
    enter();
  } else {
    gate.classList.remove('hidden');
    loadCaptcha();
  }
})();
