(function () {
  'use strict';

  var state = { phoneCapId: '', teamCapId: '', mode: 'phone' };

  var phoneForm = document.getElementById('phoneForm');
  var teamForm = document.getElementById('teamForm');

  /* ---------------------------------------------------------- 视口适配 */

  function fit() {
    var wrap = document.querySelector('.login-content-wrap');
    if (!wrap) return;
    var need = 1120; // 1100 卡片 + 左右留白
    var scale = Math.min(1, window.innerWidth / need);
    wrap.style.setProperty('--fit-scale', scale.toFixed(4));
  }
  window.addEventListener('resize', fit);
  fit();

  /* ---------------------------------------------------------- 模式切换 */

  function applyMode(mode) {
    state.mode = mode === 'team' ? 'team' : 'phone';
    var isTeam = state.mode === 'team';
    phoneForm.classList.toggle('hidden', isTeam);
    teamForm.classList.toggle('hidden', !isTeam);
    document.title = isTeam ? '学工号/团队账号登录' : '手机号登录';
    if (isTeam && !state.teamCapId) loadCaptcha('team');
    if (!isTeam && !state.phoneCapId) loadCaptcha('phone');
    fit();
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-mode]'), function (el) {
    el.addEventListener('click', function () {
      var m = el.getAttribute('data-mode');
      applyMode(m);
      history.replaceState(null, '', m === 'team' ? '/?mode=team' : '/');
    });
  });

  /* ---------------------------------------------------------- 验证码 */

  function loadCaptcha(which) {
    var img = document.getElementById(which === 'team' ? 'teamCapImg' : 'phoneCapImg');
    if (!img) return;
    img.style.opacity = '0.35';
    fetch('/api/captcha', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (which === 'team') state.teamCapId = data.id;
        else state.phoneCapId = data.id;
        img.src = data.image;
        img.style.opacity = '1';
      })
      .catch(function () { img.style.opacity = '1'; });
  }

  document.getElementById('phoneCapImg').addEventListener('click', function () { loadCaptcha('phone'); });
  document.getElementById('teamCapImg').addEventListener('click', function () { loadCaptcha('team'); });

  /* ---------------------------------------------------------- 密码可见 */

  Array.prototype.forEach.call(document.querySelectorAll('.eye'), function (btn) {
    btn.addEventListener('click', function () {
      var input = document.getElementById(btn.dataset.target);
      if (!input) return;
      input.type = input.type === 'password' ? 'text' : 'password';
      btn.style.opacity = input.type === 'text' ? '1' : '0.9';
    });
  });

  /* ---------------------------------------------------------- 提交 */

  function setError(which, msg) {
    var el = document.getElementById(which + 'Err');
    if (el) el.textContent = msg || '';
  }

  function submit(which, payload, btn) {
    btn.classList.add('loading');
    var origin = btn.textContent;
    btn.textContent = '登录中…';
    fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
      .then(function (res) {
        if (!res.ok) {
          setError(which, res.data.error || '登录失败，请重试');
          loadCaptcha(which);
          document.getElementById(which === 'team' ? 'teamCap' : 'phoneCap').value = '';
          btn.classList.remove('loading');
          btn.textContent = origin;
          return;
        }
        sessionStorage.setItem('race_token', res.data.token);
        sessionStorage.setItem('race_role', res.data.role);
        sessionStorage.setItem('race_seat', res.data.seat || '');
        sessionStorage.setItem('race_name', res.data.name || '');
        location.href = res.data.redirect || '/room';
      })
      .catch(function () {
        setError(which, '网络异常，请稍后再试');
        loadCaptcha(which);
        btn.classList.remove('loading');
        btn.textContent = origin;
      });
  }

  document.getElementById('phoneSubmit').addEventListener('click', function () {
    setError('phone', '');
    var phone = document.getElementById('phone').value.trim();
    var pwd = document.getElementById('phonePwd').value;
    var cap = document.getElementById('phoneCap').value.trim();
    if (!/^1\d{10}$/.test(phone)) return setError('phone', '请输入 11 位手机号');
    if (!pwd) return setError('phone', '请输入密码');
    if (!cap) return setError('phone', '请输入验证码');
    submit('phone', { mode: 'phone', phone: phone, password: pwd, captcha: cap, captchaId: state.phoneCapId }, this);
  });

  document.getElementById('teamSubmit').addEventListener('click', function () {
    setError('team', '');
    var account = document.getElementById('teamAccount').value.trim();
    var pwd = document.getElementById('teamPwd').value;
    var cap = document.getElementById('teamCap').value.trim();
    if (!account) return setError('team', '请输入学工号/团队账号');
    if (!pwd) return setError('team', '请输入密码');
    if (!cap) return setError('team', '请输入验证码');
    submit('team', {
      mode: 'team',
      school: document.getElementById('school').value,
      account: account,
      password: pwd,
      captcha: cap,
      captchaId: state.teamCapId
    }, this);
  });

  [phoneForm, teamForm].forEach(function (form) {
    form.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        form.querySelector('.btn-login').click();
      }
    });
  });

  /* ---------------------------------------------------------- 初始化 */

  var params = new URLSearchParams(location.search);
  applyMode(params.get('mode') === 'team' ? 'team' : 'phone');

  var token = sessionStorage.getItem('race_token');
  if (token) {
    fetch('/api/me', { headers: { 'X-Race-Token': token } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (me) {
        if (!me) {
          sessionStorage.removeItem('race_token');
          return;
        }
        location.href = me.role === 'host' ? '/host' : '/room';
      })
      .catch(function () {});
  }
})();
