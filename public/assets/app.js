(function(){
'use strict';
var TOKEN=sessionStorage.getItem('race_token'),ME,ST,SEL={},lastId='',lastSig='',busy=false;
var lobby={mode:'full',autoAdvance:true,rankMode:'simulated',seed:'',flow:'official'};
var practice={list:[],index:0,picked:[],revealed:false,loaded:false};
var view=document.getElementById('view'),toastTimer;
if(!TOKEN){location.href='/';return;}
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
function fmt(sec){sec=Math.max(0,Math.ceil(Number(sec)||0));return String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0');}
function fmtClock(sec){sec=Math.max(0,Math.ceil(Number(sec)||0));return String(Math.floor(sec/3600)).padStart(2,'0')+':'+String(Math.floor(sec%3600/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0');}
function timeSpan(key,sec){return '<span data-time="'+key+'">'+fmtClock(sec)+'</span>';}
function headers(){return {'Content-Type':'application/json','X-Race-Token':TOKEN};}
function toast(msg,error){var e=document.getElementById('toast');e.textContent=msg;e.className='toast show'+(error?' err':'');clearTimeout(toastTimer);toastTimer=setTimeout(function(){e.className='toast';},3000);}
async function api(url,body){var r=await fetch(url,{method:body===undefined?'GET':'POST',headers:headers(),body:body===undefined?undefined:JSON.stringify(body)});var d=await r.json();if(!r.ok)throw Error(d.error||'操作失败');return d;}
async function act(type,p){try{return await api('/api/action',{type:type,payload:p||{}});}catch(e){toast(e.message,true);throw e;}}
function typeTag(t){return '<span class="tag '+(t==='multi'?'multi':t==='judge'?'judge':'')+'">'+({single:'单选题',multi:'多选题',judge:'判断题'})[t]+'</span>';}
// 复盘要把选项原文摊开：只给「你的答案 B / 正确答案 A」时，单选多选根本看不出选的是什么。
function reviewOptions(r){
 var mine=r.choice||[],ans=r.answer||[],opts=r.options||[];
 if(!opts.length)return '';
 return '<ul class="review-opts">'+opts.map(function(o){
  var isAns=ans.indexOf(o.key)>=0,isMine=mine.indexOf(o.key)>=0;
  var cls='review-opt'+(isAns?' answer':'')+(isMine?' mine':'')+(isMine&&!isAns?' wrong':'');
  var badges=(isAns?'<span class="ro-badge ans">正确答案</span>':'')+(isMine?'<span class="ro-badge mine">你选的</span>':'');
  return '<li class="'+cls+'"><span class="ro-key">'+esc(o.key)+'</span><span class="ro-text">'+esc(o.text)+'</span>'+badges+'</li>';
 }).join('')+'</ul>';
}
function roleName(){return ME.role==='team'?'团队端':ME.seat+'号选手';}
function mask(p){return p&&p.length>6?p.slice(0,3)+'****'+p.slice(-4):'—';}
function switchBtn(){return '<button class="btn-line" data-act="logout">切换团队账号登录</button>';}
function active(){return ['relay','buzzer','ai'].indexOf(ST.phase)>=0;}
function updateTimers(){
 document.getElementById('clock').textContent=fmt(ST.total.remaining);
 var values={seat:ST.relay.myRemaining,relay:ST.modules.relay.remaining,handoff:ST.relay.handoffRemaining,buzzer:ST.buzzer.remaining,reading:ST.buzzer.readingRemaining,aiReady:ST.ai.readyRemaining||0,ai:ST.modules.ai.remaining,total:ST.total.remaining};
 document.querySelectorAll('[data-time]').forEach(function(e){
  var v=values[e.dataset.time];
  e.textContent=e.dataset.fmt==='sec'?String(Math.max(0,Math.ceil(Number(v)||0))):fmtClock(v);
 });
 // 科技感倒计时环：--p 控制进度，最后 5 秒转暖色。
 document.querySelectorAll('[data-ring]').forEach(function(el){
  var v=Number(values[el.dataset.ring])||0,total=Number(el.dataset.total)||1;
  el.style.setProperty('--p',Math.max(0,Math.min(1,v/total)).toFixed(4));
  el.classList.toggle('hot',v>0&&v<=5);
 });
}
function updateTop(){
 document.getElementById('uName').textContent=ME.role==='team'?ST.team.name:ME.name;
 document.getElementById('uId').textContent=ME.role==='team'?ST.team.code:((ST.roster||[]).find(function(x){return x.seat===ME.seat;})||{}).account||'—';
 document.getElementById('uPhone').textContent=mask(ME.phone);
 document.getElementById('uType').textContent=ME.role==='player'?'团队个人模式':'团队模式';
 document.getElementById('avatar').textContent=roleName().slice(0,1);
 var chip=document.getElementById('modeChip');chip.classList.remove('hidden');chip.textContent=ST.settings.autoAdvance?'自动控场':'主持人控场';
 document.getElementById('pageTitle').textContent=ST.phase==='buzzer'
  ? '（彩排）2026年大学生“AI+信息素养”大赛联赛团队抢答【本科生组】'
  : (ST.phase==='idle'&&ME.role==='player'
   ? '（彩排）2026年大学生“AI+信息素养”大赛联赛个人接力【本科生组】'
   : '（'+({idle:'极速对抗',relay:'个人接力',buzzer:'团队抢答',ai:'AI专项',finished:'训练复盘'})[ST.phase]+'）2026年大学生“AI+信息素养”大赛浙江赛区决赛【本科生赛道】');
 document.getElementById('practiceBtn').classList.toggle('hidden',active());
 updateTimers();
}
function info(){
 return '<div class="info-card"><div class="info-tab">参赛信息</div><div class="info-rows">'+
 [['团队',ST.team.name],['参赛编号',ME.seat||'团队'],['参赛选手',ME.name],['机构',ST.team.school]].map(function(r){return '<div class="info-row"><span class="k">'+r[0]+'</span><span class="v">'+esc(r[1])+'</span></div>';}).join('')+
 '</div><div class="online-box">团队成员在线状态：</div><div class="online-dots">'+presenceDots()+'</div></div>';
}
function stage(title,body){return '<div class="stage-card"><div class="stage-head">— '+title+' —</div><div class="stage-body">'+body+'</div></div>';}
function options(q,picks,noCopy){
 // 选项刻意不用 <button>：Chromium 会禁止按钮内文字被拖选，导致选项无法复制。
 // 改用带 role/tabindex 的 div，点击与键盘激活仍走同一套委托。
 // 官方团队抢答环节要求选项不可复制：仅该环节加 no-copy，其余环节仍可拖选。
 return '<div class="exam-opts'+(noCopy?' no-copy':'')+'">'+q.options.map(function(o){var on=picks.indexOf(o.key)>=0;return '<div class="exam-opt '+(q.type==='multi'?'multi ':'')+(on?'sel':'')+'" data-key="'+esc(o.key)+'" role="'+(q.type==='multi'?'checkbox':'radio')+'" aria-checked="'+on+'" tabindex="0"><span class="exam-key">'+esc(o.key)+'</span><span class="exam-opt-text">'+esc(o.text)+'</span></div>';}).join('')+'</div>';
}
function card(cells){return '<div class="answer-card"><div class="answer-card-head">答题卡</div><div class="answer-grid">'+cells.map(function(c){return '<span class="ans-cell '+(c.done?'done ':'')+(c.current?'current ':'')+(c.skip?'skipped':'')+'" aria-label="第'+(c.i+1)+'题 '+(c.current?'当前':c.skip?'已跳过':c.done?'已提交':'未打开')+'">'+(c.i+1)+'</span>';}).join('')+'</div></div>';}
function shell(o){
 return '<div class="exam"><div class="exam-bar"><span class="exam-bar-title">'+esc(o.title)+'</span><span class="exam-bar-count">共'+o.count+'道题</span></div>'+
 '<div class="exam-timing"><div class="exam-timer"><span aria-hidden="true">◷</span>'+timeSpan(o.timer,o.seconds)+'</div><div class="exam-clock-note">'+(o.note||'')+'</div>'+
 (o.submit?'<button class="exam-submit" data-act="'+o.submit.act+'">'+o.submit.label+'</button>':'<span class="exam-status">'+esc(o.status||'')+'</span>')+'</div>'+
 '<div class="exam-card"><div class="exam-body">'+o.body+'</div>'+(o.foot?'<div class="exam-foot">'+o.foot+'</div>':'')+'</div>'+(o.card||'')+'</div>';
}
function question(q,index,picks,noCopy){return '<div class="exam-q"><span class="exam-no">'+index+'.</span>'+typeTag(q.type)+esc(q.stem)+'</div>'+options(q,picks,noCopy);}
function firstSeatForMode(mode){
 if(/^relay0[123]$/.test(mode))return mode.slice(-2);
 if(mode==='buzzer'||mode==='ai')return null;
 return '01';
}
function settingsFields(){
 var opts=[['full','完整模拟 · 40分30秒'],['relay','个人接力 · 18分钟'],['relay01','01号专项 · 6分钟'],['relay02','02号专项 · 6分钟'],['relay03','03号专项 · 6分钟'],['buzzer','团队抢答 · 12分30秒'],['ai','AI专项 · 10分钟']];
 return '<label>训练范围<select id="trainMode">'+opts.map(function(o){return '<option value="'+o[0]+'"'+(lobby.mode===o[0]?' selected':'')+'>'+o[1]+'</option>';}).join('')+'</select></label>'+
 '<label>控场方式<select id="trainControl"><option value="auto"'+(lobby.autoAdvance?' selected':'')+'>自动控场（无需第四人）</option><option value="host"'+(!lobby.autoAdvance?' selected':'')+'>主持人控场</option></select></label>'+
 '<label>抢答排名<select id="trainRanking"><option value="simulated"'+(lobby.rankMode==='simulated'?' selected':'')+'>84队（含本队）· 按规则计分</option><option value="timing"'+(lobby.rankMode==='timing'?' selected':'')+'>仅测用时 · 正确题得分待排名</option></select></label>'+
 '<label>试卷编号（留空随机）<input id="trainSeed" maxlength="64" value="'+esc(lobby.seed)+'" placeholder="输入同一编号可重复同一套题"></label>'+
 '<div class="shuffle-field"><span class="shuffle-label">题目顺序</span>'+
 '<button type="button" class="shuffle-toggle'+(ST.settings.shuffle?' on':'')+'" data-act="shuffle" aria-pressed="'+(ST.settings.shuffle?'true':'false')+'">'+(ST.settings.shuffle?'题目乱序：开':'题目乱序：关')+'</button>'+
 '<button type="button" class="btn-line" data-act="shuffle-refresh"'+(ST.settings.shuffle?'':' disabled')+'>换一种顺序</button>'+
 '<span class="shuffle-tip">'+(ST.settings.shuffle?'开赛按乱序发题 · 第 '+(ST.settings.shuffleSalt||0)+' 种':'题序固定为多选→单选→判断')+'</span></div>';
}
function startHint(){
 if(ST&&ST.match&&ST.match.mode==='versus')return {canStart:false,text:'本场已进入「两队实时对抗」，由总控统一开赛，请等待发令；两队将同时拿到同一套题、共用同一时钟。'};
 var first=firstSeatForMode(lobby.mode),seat=ME.seat||'';
 if(ME.role!=='player')return {canStart:true,text:'团队账号开赛后用于团队抢答与 AI 专项；个人接力请用个人账号开始。'};
 if(!first)return {canStart:false,text:'本场训练范围不含个人接力，请调整训练范围或改用团队账号开始。'};
 if(seat===first)return {canStart:true,text:'点击后总计时与 '+first+' 号 6 分钟同时开始；每棒交卷或 6 分钟到时，系统自动切换并起表下一棒。'};
 return {canStart:false,text:'本场从 '+first+' 号开始，请 '+first+' 号点击「开始比赛」；本席开赛后等待接力。'};
}
function presenceSummary(){
 var online=(ST.presence&&ST.presence.player)||{};
 var missing=(ST.roster||[]).filter(function(m){return !online[m.seat];}).map(function(m){return m.seat+' 号';});
 return missing.length?{ok:false,text:'未在线：'+missing.join('、')}:{ok:true,text:'三人全部在线，可以开始'};
}
function presenceDots(){
 var online=(ST.presence&&ST.presence.player)||{};
 return (ST.roster||[]).map(function(m){var on=!!online[m.seat];return '<div class="dot-item"><div class="dot '+(on?'on ':'')+(m.seat===ME.seat?'me':'')+'">'+m.seat+'</div><div class="st '+(on?'on':'')+'">'+(on?'在线':'离线')+'</div></div>';}).join('');
}
function presenceStrip(){
 var ps=presenceSummary();
 return '<div class="lobby-presence"><span class="lp-label">团队成员在线状态</span><div class="online-dots">'+presenceDots()+'</div><span class="lp-text '+(ps.ok?'ok':'warn')+'">'+esc(ps.text)+'</span></div>';
}
/* 官方个人接力准备页左栏：五项信息 + 三名队员在线状态，数据全部取自当前场次。 */
function officialRelayInfo(){
 var seat=ME.seat||'',member=(ST.roster||[]).find(function(m){return m.seat===seat;})||{};
 var rows=[['团队',ST.team.name],['参赛编号',seat],['参赛选手',ME.name||member.name],['登录账号',ME.account||member.account],['机构',ST.team.school]];
 return '<div class="info-card official-info"><div class="info-tab">参赛信息</div><div class="info-rows">'+
  rows.map(function(r){return '<div class="info-row"><span class="k">'+esc(r[0])+'</span><span class="v">'+esc(r[1]||'—')+'</span></div>';}).join('')+
  '</div><div class="online-box">团队成员在线状态：</div><div class="online-dots official-dots">'+presenceDots()+'</div></div>';
}
function ready(){
 var seat=ME.seat||'',start=startHint();
 return '<div class="relay-grid official-relay">'+officialRelayInfo()+
  '<div class="answer-panel official-answer"><div class="panel-tab">接力赛选手答题状态</div><div class="panel-body">'+
  '<div class="seat-orb official-seat">'+esc(seat||'—')+'</div>'+
  '<button class="btn-orange official-start" data-act="start"'+(start.canStart?'':' disabled')+'>开始接力</button>'+
  '<p class="seat-hint official-hint'+(start.canStart?'':' warn')+'">'+esc(start.text)+'</p>'+
  '<details class="rules-expand ready-settings"'+(lobby.settingsOpen?' open':'')+'><summary>训练设置</summary><div class="training-fields">'+settingsFields()+'</div></details>'+
  '</div></div></div>';
}
function idle(){
 if(ME.role==='player')return ready();
 var start=startHint();
 return '<div class="training-lobby"><div class="lobby-kicker">队内训练 · '+esc(roleName())+'</div><h2>浙江省人工智能竞赛（AI+信息素养专项赛）极速对抗模拟系统</h2><p class="lobby-intro">11.6 正式流程 · 个人接力18分钟 → 团队抢答12分30秒 → AI专项10分钟（共40分30秒，切换窗口另计）</p>'+
 '<div class="rule-metrics"><div><strong>5 / 5 / 10</strong><span>三名队员接力题量</span></div><div><strong>4 / 2.5 / 1</strong><span>多选 / 单选 / 判断分值</span></div><div><strong>50 + 25 + 25</strong><span>三环节满分</span></div></div>'+
 presenceStrip()+
 '<div class="official-notice"><b>11.6 流程须知</b>：考生 8:40 前进入赛事网址 本机训练页面，点「进入比赛」后在等待页待命；8:45 开始个人接力，第一位选手答完点「交卷并接力」，每人限时 6 分钟，到时自动切换下一位。接力结束后预留 5 分钟切换团队账号，队长须在 9:05 前登录团队账号；抢答 9:08—9:20:30 由主持人逐题发放，每题 15 秒准备倒计时（不显示题目）、60 秒作答；再预留 5 分 30 秒后进入 AI 专项 9:26—9:36。<br><b>注意：网址不要进错，团队答题时团队账号不要输错。</b></div>'+
 '<div class="training-fields">'+settingsFields()+'</div>'+

 '<button class="btn-primary start-training" data-act="start"'+(start.canStart?'':' disabled')+'>开始比赛</button>'+
 '<p class="seat-hint'+(start.canStart?'':' warn')+'">'+esc(start.text)+'</p>'+
 '<details class="rules-expand"><summary>查看正式评分规则</summary><p>01、02号各5题，基础6分钟，节余只累加给03号；03号10题。每棒交卷或6分钟到时，系统自动切换并起表下一棒。各环节按顺序作答，可跳题、不能返回。</p><p>01、02号答错、跳题、不答不扣分。03号与AI专项答错、跳题、已打开未提交扣对应全分；未打开不扣分。</p><p>抢答按 11.6 正式流程发放：每题 15 秒准备倒计时（期间不显示题干与选项）+ 60 秒作答，提交即停表。答错扣对应全分；仅正确队伍用时前50%（向上取整）得分，正确但排名靠后或不答得0分。两队实时对抗时只在两支真实队伍之间排名。</p></details></div>';
}
function relay(){
 var r=ST.relay,my=r.seats[ME.seat];
 if(ME.role!=='player'||!my)return '<div class="relay-grid">'+info()+'<div class="answer-panel"><div class="panel-tab">接力赛选手答题状态</div><div class="panel-body"><p>个人接力由对应席位独立作答</p>'+r.order.map(function(s){var x=r.seats[s];return '<p>'+s+'号：'+(x.finished?'已交卷':x.started?'作答中':r.currentSeat===s?'待开始':'等待交接')+'</p>';}).join('')+(ME.role==='team'?'<p>团队账号用于后续抢答与AI专项</p>':'')+'</div></div></div>';
 if(my.finished)return stage('交卷完成','<div class="seat-orb">'+ME.seat+'</div><p>本席位用时 '+fmt(my.timeUsed)+'，已锁定答案'+(ME.seat!=='03'?'，系统已进入 3 秒交接倒计时':'')+'。</p><p>03号累计接收节余：'+fmt(r.carrySeconds)+'</p><p>后续团队抢答、AI专项请使用团队账号。</p>'+switchBtn());
 // 国赛：交接棒有 3 秒倒计时，倒计时内不起表；本席为下一棒时展示倒计时动画。
 if(r.handoffSeat){
  if(r.handoffSeat===ME.seat)return handoffView(r);
  return '<div class="relay-grid">'+info()+'<div class="answer-panel"><div class="panel-tab">接力赛选手答题状态</div><div class="panel-body"><div class="seat-orb">'+ME.seat+'</div><p>'+r.handoffSeat+' 号交接棒倒计时 '+r.handoffRemaining+' 秒。</p><p>交接 3 秒不计入接力时间；倒计时结束后自动起表。</p></div></div></div>';
 }
 if(r.currentSeat!==ME.seat)return '<div class="relay-grid">'+info()+'<div class="answer-panel"><div class="panel-tab">接力赛选手答题状态</div><div class="panel-body"><div class="seat-orb">'+ME.seat+'</div><p>当前 '+r.currentSeat+' 号作答中；其交卷或 6 分钟到时后，系统自动切换至本席并开始计时。</p><p>基础时间6分钟'+(ME.seat==='03'?'，另接收01、02号节余时间':'')+'</p></div></div></div>';
 if(!my.started)return '<div class="relay-grid">'+info()+'<div class="answer-panel"><div class="panel-tab">接力赛选手答题状态</div><div class="panel-body"><div class="seat-orb">'+ME.seat+'</div><p class="seat-fixed">系统正在自动切换并起表…</p><p>共'+r.myTotal+'题 · 可用时间 '+fmt(r.myRemaining)+'</p><p>'+(ME.seat==='03'?'答错、跳题、已打开未提交扣全分；未打开不扣分':'答错、跳题、不答不扣分')+'</p></div></div></div>';
 var q=r.question;if(!q)return stage('加载中','<p>正在同步当前题目…</p>');
 var p=SEL[q.id]||r.answered[q.id]||[],last=r.myIndex===r.myTotal-1;
 return shell({title:'2026年大学生“AI+信息素养”大赛浙江赛区决赛 · 个人接力（'+ME.seat+'号）',count:r.myTotal,timer:'seat',seconds:r.myRemaining,
 note:'本席剩余 · '+(ME.seat==='03'?'包含接力节余 '+fmt(r.carrySeconds):'基础6分钟'),submit:{act:'submit-relay',label:'交卷'},
 body:question(q,r.myIndex+1,p),foot:'<button class="btn-primary" data-act="next-relay">下一题</button>',
 card:card(r.myIds.map(function(id,i){var x=r.myRecords[id];return {i:i,current:i===r.myIndex,done:x&&x.status!=='opened',skip:x&&x.status==='skipped'};}))});
}
/* —— 科技感倒计时 ------------------------------------------------------------
   15 秒准备、AI 入场 15 秒、接力交接 3 秒共用同一套环形仪表：
   外圈虚线自转、进度环按秒收缩、扫描光带、网格与四角框。
   倒计时数字走 data-time，进度走 data-ring 的 --p，均不触发整页重绘。 */
function techRing(key,left,total){
 var v=Math.max(0,Number(left)||0),t=Math.max(1,Number(total)||1),p=Math.min(1,v/t);
 return '<div class="tech-ring" data-ring="'+key+'" data-total="'+t+'" style="--p:'+p.toFixed(3)+'">'+
  '<svg viewBox="0 0 240 240" aria-hidden="true">'+
  '<circle class="track" cx="120" cy="120" r="104" pathLength="100"/>'+
  '<circle class="meter" cx="120" cy="120" r="104" pathLength="100"/>'+
  '<circle class="orbit" cx="120" cy="120" r="116" pathLength="100"/>'+
  '</svg>'+
  '<div class="tech-num" data-time="'+key+'" data-fmt="sec">'+Math.ceil(v)+'</div>'+
  '<div class="tech-unit">SEC</div></div>';
}
function techStage(inner){
 return '<div class="tech-stage"><span class="tech-grid"></span><span class="corner tl"></span><span class="corner tr"></span><span class="corner bl"></span><span class="corner br"></span>'+inner+'</div>';
}
/* 抢答发题后的 15 秒准备倒计时：按国赛平台口径，倒计时期间不显示题干与选项。 */
function readingView(b){
 return '<div class="exam tech-exam"><div class="exam-bar"><span class="exam-bar-title">2026年大学生“AI+信息素养”大赛浙江赛区决赛 · 团队抢答（准备）</span><span class="exam-bar-count">第'+b.round+' / '+b.rounds+'题</span></div>'+
 '<div class="exam-card"><div class="exam-body tech-body">'+techStage(
  techRing('reading',b.readingRemaining,b.readingSeconds)+
  '<div class="tech-caption">题目即将解锁</div><div class="tech-sub">倒计时结束后显示题干与选项 · 作答 60 秒</div>'
 )+'</div></div></div>';
}
/* AI 专项只在进入环节时走一次 15 秒准备倒计时，之后 10 题连续作答。 */
function aiReadyView(a){
 return '<div class="exam tech-exam"><div class="exam-bar"><span class="exam-bar-title">2026年大学生“AI+信息素养”大赛浙江赛区决赛 · AI专项（准备）</span><span class="exam-bar-count">共'+a.total+'道题</span></div>'+
 '<div class="exam-card"><div class="exam-body tech-body">'+techStage(
  techRing('aiReady',a.readyRemaining,a.readySeconds)+
  '<div class="tech-caption">AI 专项即将开始</div><div class="tech-sub">倒计时结束后显示第 1 题，之后按顺序连续作答</div>'
 )+'</div></div></div>';
}
/* 接力交接棒：3 秒倒计时，不计入 18 分钟。 */
function handoffView(r){
 return '<div class="exam tech-exam"><div class="exam-bar"><span class="exam-bar-title">2026年大学生“AI+信息素养”大赛浙江赛区决赛 · 个人接力（交接棒）</span><span class="exam-bar-count">'+r.handoffSeat+' 号准备</span></div>'+
 '<div class="exam-card"><div class="exam-body tech-body">'+techStage(
  techRing('handoff',r.handoffRemaining,r.handoffSeconds)+
  '<div class="tech-caption">交接棒 · '+r.handoffSeat+' 号选手准备</div><div class="tech-sub">倒计时结束自动起表 · 这 3 秒不计入接力总时长</div>'
 )+'</div></div></div>';
}
/* 官方决赛抢答等待页：题号网格只反映服务端当前进度；“开始抢答”纯展示，
   发题与 15 秒准备倒计时仍由主持人/场次驱动，避免队员端绕过服务端控场。 */
function buzzerWaitView(b){
 var total=Math.max(1,Number(b.rounds)||10),cur=Math.max(1,Math.min(total,Number(b.round)||1)),cells=[];
 for(var i=1;i<=total;i++)cells.push('<span class="bz-num'+(i===cur?' current':'')+'"'+(i===cur?' aria-current="step"':'')+'>'+i+'</span>');
 return '<div class="stage-card official-buzzer" data-official-buzzer="1">'+
  '<div class="stage-head">— 抢答环节 —</div>'+
  '<div class="stage-body">'+
   '<div class="bz-numbers" role="list" aria-label="抢答题号">'+cells.join('')+'</div>'+
   '<p class="hint bz-hint">此按钮用于防主持人操作后意外退出网页或未进入倒计时点击</p>'+
   '<div class="bz-start" aria-label="开始抢答（等待主持人发题）">开始抢答</div>'+
  '</div></div>';
}
function buzzer(){
 var b=ST.buzzer;
 if(b.status==='idle')return buzzerWaitView(b);
 if(ME.role!=='team')return stage('团队协作','<p>团队抢答请使用团队账号。按提交用时排名。</p>'+switchBtn());
 if(b.reading)return readingView(b);
 var q=b.question;if(!q)return stage('同步中','<p>正在同步本题…</p>');
 var p=SEL[q.id]||b.draft||[];
 if(b.status==='answered')return shell({title:'团队抢答 · 第'+b.round+'题',count:b.rounds,timer:'buzzer',seconds:0,status:'本题已结束',
 body:'<div class="result-banner neutral">本题已锁定，用时 '+(Number(b.submittedMs||0)/1000).toFixed(2)+' 秒。得分与答案将在本场结束后展示。</div><p>'+esc(ST.settings.autoAdvance?'系统即将发放下一题':'等待主持人发放下一题')+'</p>'});
 return shell({title:'2026年大学生“AI+信息素养”大赛浙江赛区决赛 · 团队抢答',count:b.rounds,timer:'buzzer',seconds:b.remaining,
 note:'本题剩余 · 提交即停表',submit:{act:'submit-buzzer',label:'交卷'},body:question(q,b.round,p,true),
 foot:'<button class="btn-primary" data-act="submit-buzzer">下一题</button>'});
}
function ai(){
 var a=ST.ai;
 if(!a.allowed)return stage('必答环节','<p>请等待主持人口令后进入AI专项。</p>');
 if(ME.role!=='team')return stage('团队协作','<p>AI专项请使用团队账号。</p>'+switchBtn());
 if(a.ready)return aiReadyView(a);
 var q=a.question;if(!q)return stage('同步中','<p>正在同步题目…</p>');
 var p=SEL[q.id]||a.draft||[];
 return shell({title:'2026年大学生“AI+信息素养”大赛浙江赛区决赛 · AI专项',count:a.total,timer:'ai',seconds:ST.modules.ai.remaining,
 note:'本环节剩余 · 按顺序作答，不可返回',submit:{act:'finish-ai',label:'交卷'},body:question(q,a.index+1,p),
 foot:'<button class="btn-primary" data-act="submit-ai">下一题</button>',
 card:card(a.flags.map(function(done,i){return {i:i,done:done,current:i===a.index};}))});
}
var statusName={unanswered:'未作答',correct:'答对得分',wrong:'答错',skipped:'跳题',timeout:'已打开未提交',unopened:'未打开','correct-slow':'答对但速度排名靠后','pending-ranking':'答对，得分待跨队排名','pending-versus':'答对，等待两队裁决'};
function safeUrl(url){try{var u=new URL(url);return /^https?:$/.test(u.protocol)?u.href:'';}catch(_){return '';}}
function versusCard(){
 var v=ST.versus;if(!v||!v.teams||v.teams.length<2)return '';
 var x=v.teams[0],y=v.teams[1],d=v.diffs||{};
 var winner=v.winner==='draw'?'平局':((v.teams.filter(function(t){return t.teamId===v.winner;})[0]||{}).name||'—');
 return '<div class="score-card versus-card"><h3>两队对抗结果</h3><p>共用试卷 '+esc(v.seed)+' · 胜方 '+esc(winner)+'（同分时按极速对抗用时短者靠前）</p>'+
 '<div class="vs-result">'+[x,y].map(function(t){
  return '<div class="'+(v.winner===t.teamId?'win':'')+'"><div class="nm">'+esc(t.name)+'</div><div class="sc">'+Number(t.score.total).toFixed(1)+' 分</div>'+
  '<div class="dt">接力 '+Number(t.score.relay).toFixed(1)+' · 抢答 '+Number(t.score.buzzer).toFixed(1)+' · AI '+Number(t.score.ai).toFixed(1)+
  '<br>极速对抗用时 '+Number(t.usedSeconds||0).toFixed(1)+' 秒 · 答对 '+(t.correctCount==null?'—':t.correctCount)+' 题</div></div>';
 }).join('')+'</div>'+
 '<div class="vs-detail"><table><thead><tr><th>对比项</th><th>'+esc(x.name)+' − '+esc(y.name)+'</th></tr></thead><tbody>'+
 [['总分','total',' 分'],['个人接力','relay',' 分'],['团队抢答','buzzer',' 分'],['AI 专项','ai',' 分'],['极速对抗用时','usedSeconds',' 秒']].map(function(r){
  var val=Number(d[r[1]]||0);return '<tr><td>'+r[0]+'</td><td>'+(val>0?'+':'')+val.toFixed(1)+r[2]+'</td></tr>';
 }).join('')+'</tbody></table></div>'+
 (d.buzzerByRound?'<div class="vs-detail"><table><thead><tr><th>抢答题</th><th>提交用时差（秒）</th><th>得分差</th></tr></thead><tbody>'+
  d.buzzerByRound.map(function(r){return '<tr><td>第 '+r.round+' 题</td><td>'+(Number(r.ms||0)/1000).toFixed(2)+'</td><td>'+(r.gained>0?'+':'')+Number(r.gained||0).toFixed(1)+'</td></tr>';}).join('')+'</tbody></table></div>':'')+
 '</div>';
}
function result(){
 var score=ST.score,rows=ST.review||[],r12=['01','02'].reduce(function(n,s){return n+(ST.relay.seats[s]?ST.relay.seats[s].timeUsed:0);},0);
 return '<div class="result-grid"><div class="score-card"><div class="score-total"><span class="num">'+score.total+'</span><span class="den"> / '+ST.maxScore+'</span><div class="cap">训练得分 · '+(ST.settings.mode==='full'?'完整模拟':'专项练习')+'</div><div class="used-time">运行用时 <b>'+fmt(ST.elapsedSeconds)+'</b>（不含暂停）</div></div>'+
 ['relay','buzzer','ai'].map(function(m){return '<div class="mod-row"><span class="name">'+({relay:'个人接力',buzzer:'团队抢答',ai:'AI专项'})[m]+'</span><span class="val">'+score[m]+'分</span></div>';}).join('')+
 '<p>01、02号用时之和：'+fmt(r12)+'</p></div>'+
 '<div class="score-card"><h3>本场复盘</h3><p>试卷编号：'+esc(ST.settings.seed)+'</p><p>扣分题 '+rows.filter(function(r){return r.gained<0;}).length+' 道 · 未打开 '+rows.filter(function(r){return r.status==='unopened';}).length+' 道</p><p>总成绩同分时，规则依次比较极速对抗用时、01与02号总用时。页面分别保留各项时间。</p>'+
 '<div class="review-actions"><button class="btn-primary" data-act="replay">新一场训练</button><button class="btn-line" data-act="same-paper">重做同卷</button><button class="btn-line" data-act="export-review">导出复盘</button></div></div></div>'+
 versusCard()+
 '<div class="review-list"><h3>逐题作答与得失分</h3>'+rows.map(function(r){var url=safeUrl(r.sourceUrl);return '<details class="review-item"><summary><span>'+({relay:'接力 '+r.seat+'号',buzzer:'团队抢答',ai:'AI专项'})[r.module]+' · 第'+r.index+'题</span><span>'+esc(statusName[r.status]||r.status)+'</span><b class="'+(r.gained<0?'loss':'gain')+'">'+(r.gained>0?'+':'')+r.gained+'分</b></summary><div class="review-content"><p>'+typeTag(r.type)+esc(r.stem)+'</p>'+reviewOptions(r)+'<p>你的答案：'+esc((r.choice||[]).join('、')||'未提交')+'　正确答案：'+esc(r.answer.join('、'))+'　用时：'+(r.timeMs/1000).toFixed(2)+'秒</p>'+
 (r.rank?'<p>模拟正确队伍排名 '+r.rank+'/'+r.correctCount+'，得分截止名次 '+r.cutoff+'</p>':'')+
 '<p>'+esc(r.analysis||'暂无解析')+'</p><p class="source-note">来源：'+esc(r.sourceName||'未提供')+(url?' <a target="_blank" rel="noopener noreferrer" href="'+esc(url)+'">查看原始来源</a>':'')+(r.verifiedAt?'；核验日期 '+esc(r.verifiedAt):'')+'</p></div></details>';}).join('')+'</div>';
}
function sig(st){
 var c=JSON.parse(JSON.stringify(st));delete c.serverNow;delete c.elapsedSeconds;delete c.log;c.total.remaining=0;
 Object.values(c.modules).forEach(function(m){m.remaining=0;});c.relay.myRemaining=0;c.relay.handoffRemaining=0;Object.values(c.relay.seats).forEach(function(s){s.remaining=0;s.timeUsed=0;});
 // 倒计时类字段每秒都在变，但只改计时文本、不改变题目 DOM，不应触发整页重绘。
 c.buzzer.remaining=0;c.buzzer.readingRemaining=0;c.buzzer.answerRemaining=0;c.ai.readyRemaining=0;
 c.switchRemaining=0;if(c.match)c.match.switchRemaining=0;if(c.versus&&c.versus.switch)c.versus.switch.remaining=0;
 return JSON.stringify(c);
}
function render(){
 if(!ST||!ME)return;
 var pos=window.scrollY;
 var exam=active()&&((ST.phase==='relay'&&ME.role==='player'&&(ST.relay.question||ST.relay.handoffSeat===ME.seat))||(ST.phase==='buzzer'&&ME.role==='team'&&(ST.buzzer.question||ST.buzzer.reading))||(ST.phase==='ai'&&ME.role==='team'&&(ST.ai.question||ST.ai.ready)));
 document.body.classList.toggle('exam-mode',!!exam);
 // 官方同款等待页需要更大的标题和卡片；其余环节沿用原布局。
 document.body.classList.toggle('official-buzzer-wait',ST.phase==='buzzer'&&ST.buzzer.status==='idle');
 document.body.classList.toggle('official-relay-ready',ST.phase==='idle'&&ME.role==='player');
 view.innerHTML=ST.phase==='idle'?idle():ST.phase==='relay'?relay():ST.phase==='buzzer'?buzzer():ST.phase==='ai'?ai():result();
 document.getElementById('pauseOverlay').classList.toggle('hidden',!ST.paused);
 document.getElementById('resumeAuto').classList.toggle('hidden',!ST.settings.autoAdvance);
 updateTop();window.scrollTo(0,pos);
}
/* —— 选区保护 ---------------------------------------------------------------
   服务端每秒广播一次状态，render() 会整块重写 #view，正在选中的题干文字会被
   销毁，Ctrl+C 因此拿不到内容。题目不变时把重绘推迟到选区释放（或 4 秒兜底），
   题目/阶段真正变化时立即重绘，避免显示与赛制脱节。只影响渲染时机。 */
var pendingSig=null,guardTimer=null,pointerSelecting=false,lastViewKey='',dragStart=null,dragMoved=false;
var GUARD_MAX_MS=4000;
function selectingInView(){
 var sel=window.getSelection&&window.getSelection();
 if(!sel||sel.isCollapsed||!sel.rangeCount||!String(sel).trim())return false;
 var n=sel.anchorNode;if(n&&n.nodeType===3)n=n.parentNode;
 if(!n)return false;
 try{if(view.contains)return view.contains(n);}catch(_){}
 return !!n.parentNode;
}
function guardActive(){return pointerSelecting||selectingInView();}
/* 选项已改为可选中元素：拖选文字后浏览器仍会补发一次 click，
   若选区落在该选项内就只当复制，不切换答案。 */
function selectionInside(el){
 var sel=window.getSelection&&window.getSelection();
 if(!sel||sel.isCollapsed||!sel.rangeCount)return false;
 var n=sel.anchorNode;if(n&&n.nodeType===3)n=n.parentNode;
 return !!(n&&el.contains(n));
}
function viewKey(){
 if(!ST)return '';
 var q=currentQ();
 return [ST.id,ST.phase,q?q.id:'',ST.relay?ST.relay.myIndex:'',ST.buzzer?ST.buzzer.round:'',ST.ai?ST.ai.index:''].join('|');
}
function renderNow(next,key){
 if(guardTimer){clearTimeout(guardTimer);guardTimer=null;}
 pendingSig=null;lastSig=next;lastViewKey=key;render();
}
function flushGuard(){
 if(pendingSig===null){if(guardTimer){clearTimeout(guardTimer);guardTimer=null;}return;}
 renderNow(pendingSig,viewKey());
}
function armGuard(){
 if(guardTimer)return;
 guardTimer=setTimeout(function(){guardTimer=null;flushGuard();},GUARD_MAX_MS);
}
function guardRender(next){
 var key=viewKey();
 if(key!==lastViewKey){renderNow(next,key);return;}
 if(guardActive()){pendingSig=next;armGuard();updateTop();return;}
 renderNow(next,key);
}
document.addEventListener('mousedown',function(e){
 dragStart={x:e.clientX||0,y:e.clientY||0};dragMoved=false;
 if(!e||!e.target||!view.contains)return;
 try{if(view.contains(e.target))pointerSelecting=true;}catch(_){}
});
document.addEventListener('mousemove',function(e){
 if(!dragStart)return;
 if(Math.abs((e.clientX||0)-dragStart.x)>4||Math.abs((e.clientY||0)-dragStart.y)>4)dragMoved=true;
});
document.addEventListener('mouseup',function(){
 dragStart=null;pointerSelecting=false;
 if(!selectingInView())flushGuard();
});
document.addEventListener('selectionchange',function(){
 if(!pointerSelecting&&!selectingInView())flushGuard();
});
var autoBeginAt=0;
function silentAct(type,p){
 return fetch('/api/action',{method:'POST',headers:headers(),body:JSON.stringify({type:type,payload:p||{}})}).then(function(r){return r.json();}).catch(function(){return {};});
}
// 旧场次快照或异常情况下，若本席已轮到但仍未起表，静默补一次 begin，不打扰用户。
function autoBeginIfNeeded(){
 if(!ST||!ME||ME.role!=='player'||ST.phase!=='relay'||ST.paused)return;
 var my=ST.relay.seats[ME.seat];
 if(!my||my.started||my.finished||ST.relay.currentSeat!==ME.seat)return;
 if(Date.now()-autoBeginAt<2000)return;
 autoBeginAt=Date.now();
 silentAct('relay.begin');
}
function apply(st){
 ST=st;if(st.id!==lastId){SEL={};lastId=st.id;lastSig='';autoBeginAt=0;practice.loaded=false;document.getElementById('practiceModal').classList.add('hidden');}
 var next=sig(st);
 if(next!==lastSig||pendingSig!==null)guardRender(next);else updateTop();
 autoBeginIfNeeded();
}
function currentQ(){return !ST?null:ST.phase==='relay'?ST.relay.question:ST.phase==='buzzer'?ST.buzzer.question:ST.ai.question;}
function chosen(q){if(SEL[q.id])return SEL[q.id];return ST.phase==='relay'?ST.relay.answered[q.id]||[]:ST[ST.phase].draft||[];}
document.addEventListener('change',function(e){
 var id=e.target.id;
 if(id==='trainMode'){lobby.mode=e.target.value;var d=e.target.closest('details');if(d)lobby.settingsOpen=d.open;render();var nd=document.querySelector('.ready-settings');if(nd&&lobby.settingsOpen)nd.open=true;return;}
 if(id==='trainControl')lobby.autoAdvance=e.target.value==='auto';if(id==='trainRanking')lobby.rankMode=e.target.value;if(id==='trainSeed')lobby.seed=e.target.value.trim();
});
/* 选项自选：把上一次点击的落点与题号一起带进来，200ms 后再落子。
   这样双击选中单词、三击选中整行时不会顺手把答案切来切去；键盘 click 与
   测试里的直接调用（detail 缺失）仍立即生效。 */
var optPickTimer=null;
function togglePick(key,qid,isPractice){
 var modal=document.getElementById('practiceModal'),live=!modal.classList.contains('hidden');
 if(isPractice!==live)return;
 var q=isPractice?practice.list[practice.index]:currentQ();
 if(!q||q.id!==qid)return;
 if(isPractice&&practice.revealed)return;
 if(!isPractice&&(ST.paused||busy))return;
 var p=isPractice?practice.picked.slice():chosen(q).slice();
 p=q.type==='multi'?(p.includes(key)?p.filter(function(k){return k!==key;}):p.concat(key)):[key];
 p.sort();
 if(isPractice){practice.picked=p;renderPractice();}
 else{SEL[q.id]=p;render();act('draft.save',{qid:q.id,choice:p}).catch(function(){});}
}
document.addEventListener('click',async function(e){
 var opt=e.target.closest('[data-key]');
 if(opt){
  if(dragMoved&&selectionInside(opt))return;
  var modal=document.getElementById('practiceModal'),isPractice=!modal.classList.contains('hidden');
  var q=isPractice?practice.list[practice.index]:currentQ();if(!q)return;
  var key=opt.dataset.key;
  if(e.detail===undefined||e.detail===0){togglePick(key,q.id,isPractice);return;}
  if(e.detail>=2)return;
  clearTimeout(optPickTimer);
  optPickTimer=setTimeout(function(){optPickTimer=null;togglePick(key,q.id,isPractice);},200);
  return;
 }
 var btn=e.target.closest('[data-act]');if(!btn||busy)return;
 var action=btn.dataset.act,q=currentQ(),p=q?chosen(q):[];
 if(action==='logout'){await api('/api/logout',{}).catch(function(){});sessionStorage.removeItem('race_token');location.href='/';return;}
 if(action==='export-review'){
  var blob=new Blob([JSON.stringify({version:ST.version,mode:ST.settings.mode,seed:ST.settings.seed,score:ST.score,ranking:ST.rankingNotice,rows:ST.review},null,2)],{type:'application/json;charset=utf-8'});
  var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='极速对抗复盘_'+ST.settings.seed+'.json';a.click();setTimeout(function(){URL.revokeObjectURL(a.href);},1000);return;
 }
 if(action==='submit-relay'&&!confirm('确认交卷并接力？当前选择会提交，未打开题目不计分，交卷后不能返回。'))return;
 if(action==='next-relay'&&!p.length&&!confirm('本题未选择答案，确认跳过？'+(ME.seat==='03'?'跳过将扣'+q.score+'分。':'本席跳过不扣分。')+'跳过后不能返回。'))return;
 if(action==='submit-ai'&&!p.length&&!confirm('本题未选择答案，确认跳过？跳过将扣'+q.score+'分，且不能返回。'))return;
 if(action==='submit-buzzer'&&!p.length&&!confirm('本题未选择答案，确认本题不作答？本题计0分，确认后等待下一题。'))return;
 if(action==='finish-ai'&&!confirm('确认交卷？'+(p.length?'当前选择会提交；':'当前已打开未提交题将扣'+q.score+'分；')+'未打开的题目不扣分，交卷后不能返回。'))return;
 if(action==='next-relay'&&p.length&&ST.relay.myIndex===ST.relay.myTotal-1&&!confirm('已是最后一题，确认提交并交卷？'))return;
 if(action==='submit-ai'&&p.length&&ST.ai.index===ST.ai.total-1&&!confirm('已是最后一题，确认提交并交卷？'))return;
 busy=true;btn.disabled=true;
 try{
  if(action==='start'){lobby.seed=document.getElementById('trainSeed').value.trim();await act('room.start',lobby);}
  if(action==='shuffle'){var rs=await act('room.shuffle');toast(rs.shuffle?'题目乱序已开启（第 '+rs.count+' 种顺序）':'题目乱序已关闭');}
  if(action==='shuffle-refresh'){var rr=await act('room.shuffleRefresh');toast('已换一种题序（第 '+rr.count+' 种）');}
  if(action==='begin')await act('relay.begin');
  if(action==='submit-relay')await act('relay.submit',{qid:q.id,choice:p});
  if(action==='next-relay')await act(p.length?'relay.next':'relay.skip',{qid:q.id,choice:p});
  if(action==='skip-relay')await act('relay.skip',{qid:q.id});
  if(action==='submit-buzzer')await act(p.length?'buzzer.answer':'buzzer.pass',{qid:q.id,choice:p});
  if(action==='submit-ai')await act(p.length?'ai.answer':'ai.skip',{qid:q.id,choice:p});
  if(action==='skip-ai')await act('ai.skip',{qid:q.id});
  if(action==='finish-ai')await act('ai.finish',{qid:q.id,choice:p});
  if(action==='resume')await act('room.resume');
  if(action==='replay'||action==='same-paper'){lobby.seed=action==='same-paper'?ST.settings.seed:'';await act('room.reset');}
 }catch(_){}finally{busy=false;if(document.contains(btn))btn.disabled=false;}
});
/* 官方团队抢答选项禁止复制：CSS 禁止选中，这里再拦截复制/剪切/右键菜单兜底；
   点击选答仍走上面的委托，题干和其他环节不受影响。 */
function inNoCopyOptions(target){
 var el=target&&target.closest&&target.closest('.exam-opts.no-copy');
 return !!el&&(view.contains?view.contains(el):true);
}
document.addEventListener('copy',function(e){if(inNoCopyOptions(e.target))e.preventDefault();});
document.addEventListener('cut',function(e){if(inNoCopyOptions(e.target))e.preventDefault();});
document.addEventListener('contextmenu',function(e){if(inNoCopyOptions(e.target))e.preventDefault();});
/* 双击 / 三击是选词复制，不切换答案。 */
document.addEventListener('dblclick',function(){if(optPickTimer){clearTimeout(optPickTimer);optPickTimer=null;}});
/* 选项不是原生按钮后，补回 Enter / 空格激活，键盘操作不受影响。 */
document.addEventListener('keydown',function(e){
 var opt=e.target&&e.target.closest&&e.target.closest('[data-key]');
 if(!opt)return;
 if(e.key===' '||e.key==='Enter'||e.key==='Spacebar'){e.preventDefault();opt.click();}
});
function renderPractice(){
 var q=practice.list[practice.index],body=document.getElementById('practiceBody');document.getElementById('practiceIndex').textContent=(q?practice.index+1:0)+' / '+practice.list.length;
 if(!q){body.innerHTML='<p>暂无练习题，请在控场台导入。</p>';return;}
 var correct=q.answer.slice().sort().join('')===practice.picked.slice().sort().join('');
 body.innerHTML=question(q,practice.index+1,practice.picked)+
 (practice.revealed?'<div class="result-banner '+(correct?'ok':'bad')+'">'+(correct?'回答正确':'回答错误')+'；正确答案 '+q.answer.join('、')+'</div><p>'+esc(q.analysis)+'</p><p class="source-note">来源：'+esc(q.sourceName||'未提供')+'</p>':'<button class="btn-primary" data-practice-submit>提交本题</button>');
}
document.addEventListener('click',function(e){if(e.target.closest('[data-practice-submit]')){if(!practice.picked.length)return toast('请先选择答案');practice.revealed=true;renderPractice();}});
async function openPractice(){
 if(active())return toast('请结束本场正式模拟后进入自由练习',true);
 try{if(!practice.loaded){var d=await api('/api/practice');practice.list=d.items;practice.loaded=true;practice.index=0;}
 document.getElementById('practiceModal').classList.remove('hidden');renderPractice();}catch(e){toast(e.message,true);}
}
document.getElementById('practiceBtn').onclick=openPractice;
document.getElementById('practiceClose').onclick=function(){document.getElementById('practiceModal').classList.add('hidden');};
['practicePrev','practiceNext'].forEach(function(id){document.getElementById(id).onclick=function(){practice.index=Math.max(0,Math.min(practice.list.length-1,practice.index+(id==='practicePrev'?-1:1)));practice.picked=[];practice.revealed=false;renderPractice();};});
document.getElementById('practiceReveal').onclick=function(){practice.revealed=!practice.revealed;renderPractice();};
document.getElementById('logoutBtn').dataset.act='logout';
api('/api/me').then(function(me){
 ME=me;if(me.role==='host'){location.href='/host';return;}
 var es=new EventSource('/api/stream/'+encodeURIComponent(TOKEN));
 es.addEventListener('state',function(e){try{apply(JSON.parse(e.data));document.getElementById('connectionStatus').textContent='已连接';}catch(err){console.error(err);}});
 es.onerror=function(){document.getElementById('connectionStatus').textContent='连接中断，正在重连；操作结果以服务器为准';};
}).catch(function(){sessionStorage.removeItem('race_token');location.href='/';});
})();
