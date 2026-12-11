'use strict';
const API = 'https://api.github.com';
const LS = localStorage;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ACTIVE = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];

let state = { repos: [], data: {}, err: null, upd: null };
let timer = null, loading = false;

const getToken = () => window.MOCK ? 'mock' : LS.getItem('bm_token');
const getManual = () => JSON.parse(LS.getItem('bm_repos') || '[]');

async function gh(path) {
  const r = await fetch(API + path, { headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + getToken() } });
  if (r.status === 401) { const e = new Error('401'); e.auth = true; throw e; }
  if (!r.ok) throw new Error(r.status + ' ' + path);
  return r.json();
}

/* ---------- 純函式：時間 / ETA ---------- */
const ms = t => t ? Date.parse(t) : null;
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return sec + ' 秒';
  const m = Math.floor(sec / 60), s = sec % 60;
  return m >= 60 ? Math.floor(m / 60) + ' 小時 ' + (m % 60) + ' 分' : m + ' 分 ' + (s ? s + ' 秒' : '');
}
const hhmm = t => new Date(t).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
function ago(t) {
  const s = (Date.now() - ms(t)) / 1000;
  if (s < 60) return '剛剛';
  if (s < 3600) return Math.floor(s / 60) + ' 分鐘前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小時前';
  return Math.floor(s / 86400) + ' 天前';
}

// 歷史 jobs → { jobs:[ [jobName, [[stepName, 中位數秒],...]] ] }
function buildModel(histRuns) {
  const order = [], map = {};
  for (const run of histRuns) for (const [jn, steps] of run) {
    if (!(jn in map)) { map[jn] = { order: [], d: {} }; order.push(jn); }
    for (const [sn, d] of steps) {
      if (!(sn in map[jn].d)) { map[jn].d[sn] = []; map[jn].order.push(sn); }
      map[jn].d[sn].push(d);
    }
  }
  return order.map(jn => [jn, map[jn].order.map(sn => [sn, median(map[jn].d[sn])])]);
}

// 計算目前 run 的進度 / ETA
function analyze(jobs, model, now) {
  const out = { cur: null, curJob: null, elapsed: 0, stuck: false, remaining: null, pct: null };
  const run = jobs.find(j => j.status === 'in_progress') || jobs.find(j => j.status === 'queued');
  if (run) {
    const st = (run.steps || []).find(s => s.status === 'in_progress');
    out.curJob = run.name;
    if (st) { out.cur = st.name; out.elapsed = (now - ms(st.started_at)) / 1000; }
    else out.cur = run.status === 'queued' ? '排隊等待中…' : '準備中…';
  } else out.cur = '等待下一個工作…';
  if (!model.length) return out;
  let total = 0, rem = 0;
  for (const [jn, steps] of model) {
    const j = jobs.find(x => x.name === jn);
    for (const [sn, med] of steps) {
      total += med;
      const s = j && (j.steps || []).find(x => x.name === sn);
      if (j && j.status === 'completed') continue;
      if (!s || s.status === 'queued' || s.status === 'pending') { rem += med; continue; }
      if (s.status === 'completed') continue;
      const el = (now - ms(s.started_at)) / 1000;
      if (el > med) rem += 60; else rem += med - el;
      if (sn === out.cur && med > 0 && el > med * 2 && el > 30) out.stuck = true;
    }
  }
  out.remaining = rem;
  out.medCur = null;
  out.pct = total > 0 ? Math.max(0, Math.min(99, (1 - rem / total) * 100)) : 0;
  return out;
}

/* ---------- 資料抓取 ---------- */
async function repoJobsCompact(full, runId) {
  const k = 'bm_j_' + runId, c = LS.getItem(k);
  if (c) return JSON.parse(c);
  const d = await gh(`/repos/${full}/actions/runs/${runId}/jobs?per_page=100`);
  const r = d.jobs.map(j => [j.name, (j.steps || []).filter(s => s.completed_at && s.started_at && s.conclusion !== 'skipped').map(s => [s.name, (ms(s.completed_at) - ms(s.started_at)) / 1000])]);
  try { LS.setItem(k, JSON.stringify(r)); } catch (e) { pruneCache(); }
  return r;
}
function pruneCache() {
  Object.keys(LS).filter(k => k.startsWith('bm_j_')).sort().slice(0, 200).forEach(k => LS.removeItem(k));
}
async function loadModel(full, workflowId) {
  const d = await gh(`/repos/${full}/actions/workflows/${workflowId}/runs?status=success&per_page=10`);
  const hist = [];
  for (const r of d.workflow_runs) hist.push(await repoJobsCompact(full, r.id));
  return buildModel(hist);
}
const models = {};

async function loadRepo(full) {
  const rs = await gh(`/repos/${full}/actions/runs?per_page=5`);
  const runs = rs.workflow_runs || [];
  const run = runs.find(r => ACTIVE.includes(r.status)) || runs[0];
  if (!run) return { full, none: true };
  const jd = await gh(`/repos/${full}/actions/runs/${run.id}/jobs?per_page=100`);
  const o = { full, run, jobs: jd.jobs };
  if (ACTIVE.includes(run.status)) {
    const mk = full + ':' + run.workflow_id;
    const hit = models[mk];
    if (!hit || Date.now() - hit.t > 300000) {
      try { models[mk] = { t: Date.now(), m: await loadModel(full, run.workflow_id) }; } catch (e) { if (e.auth) throw e; models[mk] = { t: Date.now(), m: [] }; }
    }
    o.model = models[mk].m;
  }
  return o;
}

async function refresh() {
  if (loading || !getToken()) return;
  loading = true;
  try {
    let names = getManual();
    if (!names.length) {
      const l = await gh('/user/repos?per_page=100&sort=pushed');
      names = l.filter(r => !r.archived).map(r => r.full_name);
    }
    state.repos = names;
    const res = await Promise.all(names.map(n => loadRepo(n).catch(e => { if (e.auth) throw e; return { full: n, error: e.message }; })));
    state.data = Object.fromEntries(res.map(r => [r.full, r]));
    state.err = null; state.upd = Date.now();
  } catch (e) { state.err = e.auth ? 'auth' : e.message; }
  loading = false;
  render(); schedule();
}
function schedule() {
  clearTimeout(timer);
  const busy = Object.values(state.data).some(d => d.run && ACTIVE.includes(d.run.status));
  timer = setTimeout(refresh, busy ? 15000 : 60000);
}

/* ---------- 畫面 ---------- */
function stepIcon(s) {
  if (s.status === 'completed') return s.conclusion === 'success' ? '✅' : s.conclusion === 'skipped' ? '➖' : '❌';
  return s.status === 'in_progress' ? '⏳' : '⬜';
}
function card(d) {
  const name = `<span class="name">${esc(d.full)}</span>`;
  if (d.error) return `<div class="card"><div class="top">${name}<span class="badge bad">讀取失敗</span></div><p class="sub">${esc(d.error)}</p></div>`;
  if (d.none) return `<div class="card"><div class="top">${name}<span class="badge">無紀錄</span></div><p class="sub">尚無任何 Actions 執行紀錄</p></div>`;
  const r = d.run, now = Date.now(), active = ACTIVE.includes(r.status);
  const link = `<a class="btn" href="${esc(r.html_url)}" target="_blank" rel="noopener">在 GitHub 查看</a>`;
  if (active) {
    const a = analyze(d.jobs, d.model || [], now);
    let eta;
    if (a.remaining == null) eta = '第一次打包，無法估算時間';
    else eta = `預計還要 <b>${Math.max(1, Math.ceil(a.remaining / 60))} 分鐘</b>，約 ${hhmm(now + a.remaining * 1000)} 完成`;
    const steps = d.jobs.map(j => `<div class="jobn">${esc(j.name)}</div><ul class="steps">` + (j.steps && j.steps.length
      ? j.steps.map(s => `<li class="${s.status === 'in_progress' ? 'now' : s.status === 'completed' ? (s.conclusion === 'failure' ? 'bad' : '') : 'todo'}">${stepIcon(s)} ${esc(s.name)}</li>`).join('')
      : `<li class="todo">${j.status === 'queued' ? '⬜ 排隊中' : '⏳ 準備中'}</li>`) + '</ul>').join('');
    return `<div class="card ${a.stuck ? 'stuck' : 'running'}"><div class="top">${name}<span class="badge ${a.stuck ? 'warn' : 'running'}">${a.stuck ? '可能卡住' : '打包中'}</span></div>
<div class="cur">${esc(a.cur)}</div>
<div class="sub">${a.curJob ? esc(a.curJob) + '・' : ''}此步驟已跑 ${fmtDur(a.elapsed)}・總計 ${fmtDur((now - ms(r.run_started_at || r.created_at)) / 1000)}</div>
${a.stuck ? '<div class="warnbox">⚠️ 此步驟已超過歷史中位數的 2 倍，可能卡住了</div>' : ''}
<div class="bar"><i style="width:${a.pct ?? 0}%"></i></div><div class="eta">${eta}</div>${steps}${link}</div>`;
  }
  if (r.conclusion === 'success') return `<div class="card"><div class="top">${name}<span class="badge ok">成功</span></div><p class="sub">上次打包 ${ago(r.updated_at)}（${hhmm(ms(r.updated_at))}）・耗時 ${fmtDur((ms(r.updated_at) - ms(r.run_started_at || r.created_at)) / 1000)}</p></div>`;
  let fj = null, fs = null;
  for (const j of d.jobs) { const s = (j.steps || []).find(x => x.conclusion === 'failure'); if (s || j.conclusion === 'failure') { fj = j; fs = s; break; } }
  const txt = r.conclusion === 'cancelled' ? '已取消' : '失敗';
  return `<div class="card failed"><div class="top">${name}<span class="badge bad">${txt}</span></div><p class="sub">${ago(r.updated_at)}（${hhmm(ms(r.updated_at))}）</p>
${r.conclusion === 'cancelled' ? '' : `<div class="errbox">❌ 失敗步驟：<b>${esc(fs ? fs.name : fj ? fj.name : '未知')}</b>${fj ? `<br><span class="sub">${esc(fj.name)}</span>` : ''}</div>`}
<a class="btn danger" href="${esc((fj || r).html_url)}" target="_blank" rel="noopener">查看失敗的 job</a></div>`;
}
function rank(d) {
  if (d.run && ACTIVE.includes(d.run.status)) return 0;
  if (d.run && d.run.conclusion === 'failure') return 1;
  return 2;
}
function render() {
  const el = $('#app');
  $('#upd').textContent = state.upd ? '更新 ' + new Date(state.upd).toLocaleTimeString('zh-TW', { hour12: false }) : '—';
  if (!getToken()) {
    el.innerHTML = `<div class="msg card"><h2>請貼上 GitHub token</h2><p>需要 fine-grained 唯讀 token（Actions: Read、Metadata: Read）。只存在這個瀏覽器，不會上傳。</p>
<input id="tk" type="password" placeholder="github_pat_…" autocomplete="off"><br><button class="btn" id="tkb">儲存</button></div>`;
    $('#tkb').onclick = () => { const v = $('#tk').value.trim(); if (v) { LS.setItem('bm_token', v); refresh(); } };
    return;
  }
  if (state.err === 'auth') { el.innerHTML = `<div class="msg card"><h2>⚠️ token 失效或已過期</h2><p>請到 GitHub 重新建立 token，然後貼上。</p><input id="tk" type="password" placeholder="github_pat_…" autocomplete="off"><br><button class="btn" id="tkb">更新 token</button></div>`;
    $('#tkb').onclick = () => { const v = $('#tk').value.trim(); if (v) { LS.setItem('bm_token', v); state.err = null; refresh(); } }; return; }
  if (!state.upd) { el.innerHTML = `<div class="msg">${state.err ? '讀取失敗：' + esc(state.err) : '載入中…'}</div>`; return; }
  const list = state.repos.map(n => state.data[n]).filter(Boolean).sort((a, b) => rank(a) - rank(b));
  el.innerHTML = (state.err ? `<div class="msg errbox">更新失敗（${esc(state.err)}），顯示的是舊資料</div>` : '')
    + (list.length ? list.map(card).join('') : '<div class="msg">沒有可顯示的 repo。請按右上 ⚙ 手動加入 owner/name。</div>');
}

/* ---------- 設定 ---------- */
$('#menu').onclick = () => $('#dlg').showModal();
$('#dlg').addEventListener('close', () => {
  const v = $('#dlg').returnValue;
  if (v === 'tok') { LS.removeItem('bm_token'); state = { repos: [], data: {}, err: null, upd: null }; render(); }
  else if (v === 'add') {
    const n = prompt('輸入 owner/name（多個用逗號分隔，留空清除手動清單）', getManual().join(','));
    if (n !== null) { LS.setItem('bm_repos', JSON.stringify(n.split(',').map(s => s.trim()).filter(s => /^[\w.-]+\/[\w.-]+$/.test(s)))); refresh(); }
  } else if (v === 'clear') { Object.keys(LS).filter(k => k.startsWith('bm_')).forEach(k => LS.removeItem(k)); state = { repos: [], data: {}, err: null, upd: null }; render(); }
  $('#dlg').returnValue = '';
});

function start() {
  render();
  setInterval(() => { if (state.upd && state.err !== 'auth') render(); }, 1000);
  if (getToken()) refresh();
}
if (/[?&]mock=/.test(location.search)) {
  const s = document.createElement('script'); s.src = 'mock.js'; s.onload = start; document.head.appendChild(s);
} else start();
