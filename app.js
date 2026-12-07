'use strict';
/* LARP 启动器 · 界面逻辑 */

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

let S = null;          // 后端状态
let logSince = 0;
let saveTimer = null;
let pollTimer = null;

/* ---------------- 基础工具 ---------------- */

function toast(msg, kind) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast show' + (kind ? ' ' + kind : '');
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.className = 'toast'; }, kind === 'err' ? 7000 : 3200);
}

async function api(path, body, method) {
  const opt = { method: method || (body ? 'POST' : 'GET'), headers: {} };
  if (body) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  const r = await fetch(path, opt);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

/* ---------------- 状态渲染 ---------------- */

function pill(el, text, cls) {
  el.textContent = text;
  el.className = 'pill' + (cls ? ' ' + cls : '');
}

function renderStatus() {
  const { larp, game, gpu, recommended, running } = S;

  const larpOk = larp.exeExists && (larp.shaderReplace || larp.seriesS || larp.seriesX);
  const larpText = larpOk
    ? '运行目录：就绪'
    : (larp.dir
      ? (larp.exeExists ? '运行目录：缺 shader-replace' : '运行目录：缺 larp.exe')
      : '运行目录：未设置');
  pill($('#pillLarp'), larpText, larpOk ? 'ok' : 'bad');
  pill($('#pillGame'), game.exeExists ? '游戏目录：' + game.exeName : (game.dir ? '游戏目录：缺主程序' : '游戏目录：未设置'), game.exeExists ? 'ok' : 'bad');

  const p = gpu && gpu.primary;
  const vram = p && p.vramMB ? Math.round(p.vramMB / 1024) + ' GB' : '未知显存';
  pill($('#pillGpu'), p ? p.name + ' · ' + vram : '显卡：未检测到', p ? '' : 'bad');

  // 推荐档位
  const rec = recommended === 'series-x' ? 'Series X（4K 高画质）' : 'Series S（1080p 低显存）';
  const vendor = gpu ? gpu.vendor : 'unknown';
  let extra = '';
  if (vendor === 'amd' && recommended === 'series-x') extra = '；AMD 显卡若崩溃请先试 Series S';
  if (vendor === 'nvidia') extra = '；记得先设置 NVIDIA 着色器堆';
  $('#recommendLine').innerHTML = '根据当前显卡推荐：<b>' + rec + '</b>' + extra + '。';

  $('#launchBtn').disabled = running;
  $('#stopBtn').disabled = !running;

  // 模式卡片
  $$('.mode-card').forEach((c) => c.classList.toggle('active', c.dataset.mode === S.config.mode));

  renderSetup();
}

function renderSetup() {
  const { larp, game, gpu, recommended } = S;
  const larpOk = larp.exeExists && (larp.shaderReplace || larp.seriesS || larp.seriesX);
  const gameOk = game.exeExists && game.rpf > 0;
  const gpuOk = !!(gpu && gpu.primary);
  const rec = recommended === 'series-x' ? 'Series X' : 'Series S';
  const items = [
    [larpOk, '① Larp 运行包', larpOk ? '已就绪' : '选择包含 bin\\larp.exe 的文件夹'],
    [gameOk, '② 游戏目录', gameOk ? '已找到主程序与资源包' : '选择包含 game_scarlett_master.exe 的文件夹'],
    [gpuOk, '③ 显卡与档位', gpuOk ? '已识别，推荐 ' + rec : '未能读取显卡信息']
  ];
  $('#setupChecks').innerHTML = items.map(([ok, name, note]) =>
    '<div class="check ' + (ok ? 'ok' : 'warn') + '"><span class="dot"></span><span>' + name + ' · ' + esc(note) + '</span></div>'
  ).join('');
}

function renderLarpChecks() {  const l = S.larp;
  const exeNote = l.exeExists
    ? (l.version || '已找到') + (l.build && /amd|nvidia|test/i.test(l.build) ? ' · ' + l.build.slice(0, 60) : '')
    : '缺失';
  const items = [
    ['bin\\larp.exe', l.exeExists, exeNote],
    ['series-s.cmd', l.seriesS, l.seriesS ? '已找到' : '缺失'],
    ['series-x.cmd', l.seriesX, l.seriesX ? '已找到' : '缺失'],
    ['bin\\shader-replace', l.shaderReplace, l.shaderReplace ? '已找到' : '缺失（必需）'],
    ['bin\\dlss', l.dlss, l.dlss ? '已找到' : '缺失'],
    ['bin\\fsr', l.fsr, l.fsr ? '已找到' : '缺失'],
    ['options.ini', l.optionsIni, l.optionsIni ? '已找到' : '缺失'],
    ['game-dir.txt', l.gameDirTxt, l.gameDirTxt ? '已找到' : '未生成'],
    ['cache\\', l.cache, l.cache ? '已存在' : '尚未创建'],
    ['data\\', l.data, l.data ? '已存在' : '尚未创建']
  ];
  $('#larpChecks').innerHTML = items.map(([name, ok, note]) =>
    '<div class="check ' + (ok ? 'ok' : 'warn') + '"><span class="dot"></span><span>' + name + ' · ' + note + '</span></div>'
  ).join('');
  $('#methodHint').textContent = S.method === 'wrapper'
    ? '当前使用「运行包脚本」方式：显存预算由 options.ini 与脚本决定，启动器负责环境变量与校验。'
    : '当前使用「直连 larp.exe」方式：显存预算、语言等参数由启动器直接传给 larp.exe。';
}

function renderGameChecks() {
  const g = S.game;
  const items = [
    ['主程序', g.exeExists, g.exeExists ? g.exeName : '缺失'],
    ['.rpf 资源包', g.rpf > 0, g.rpf + ' 个'],
    ['ttdb_graphics.ttpf', g.ttdbOk, g.ttdbOk ? '大小正确' : (g.ttdb ? '大小异常：' + g.ttdb + ' 字节' : '缺失')],
    ['子目录', g.subdirs > 0, g.subdirs + ' 个']
  ];
  $('#gameChecks').innerHTML = items.map(([name, ok, note]) =>
    '<div class="check ' + (ok ? 'ok' : 'warn') + '"><span class="dot"></span><span>' + name + ' · ' + note + '</span></div>'
  ).join('');
}

function renderGpu() {
  const g = S.gpu;
  const list = (g && g.list) || [];
  if (!list.length) {
    $('#gpuList').innerHTML = '<span class="muted small">未能读取显卡信息。</span>';
  } else {
    $('#gpuList').innerHTML = list.map((x) => {
      const isP = g.primary && x.name === g.primary.name;
      const vram = x.vramMB ? (x.vramMB >= 1024 ? (x.vramMB / 1024).toFixed(0) + ' GB' : x.vramMB + ' MB') : '显存未知';
      return '<div class="gpu-row ' + (isP ? 'primary' : '') + '"><span>' + x.name + '</span>' +
        '<span class="tag">' + vram + (x.driver ? ' · 驱动 ' + x.driver : '') + (isP ? ' · 主显卡' : '') + '</span></div>';
    }).join('');
  }
  const nvCard = $('#nvCard');
  if (g && g.vendor === 'nvidia') nvCard.style.display = '';
  else nvCard.style.display = 'none';
}

/* ---------------- 表单同步 ---------------- */

function syncForm() {
  const c = S.config;
  $$('[data-bind]').forEach((el) => {
    const key = el.dataset.bind;
    if (!(key in c)) return;
    const v = c[key];
    if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v === null || v === undefined ? '' : v;
  });
  $('#larpDir').value = c.larpDir || '';
  $('#gameDir').value = c.gameDir || '';
  const range = $('#streamRange');
  range.value = c.streamBudget || 0;
  renderEnvTable();
}

function readField(el) {
  const type = el.dataset.type;
  let v = el.type === 'checkbox' ? (el.checked ? 1 : 0) : el.value;
  if (type === 'num') {
    if (v === '' || v === null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  if (type === 'bool') return v ? 1 : 0;
  return v;
}

function patch(obj, immediate) {
  Object.assign(S.config, obj);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const r = await api('/api/config', obj);
      if (r.ok) { S = r.state; renderStatus(); renderLarpChecks(); renderGameChecks(); renderGpu(); }
    } catch (e) { toast('保存配置失败：' + e.message, 'err'); }
  }, immediate ? 0 : 350);
}

/* ---------------- 环境变量表 ---------------- */

function renderEnvTable() {
  const rows = S.config.extraEnv || [];
  const host = $('#envTable');
  host.innerHTML = '';
  rows.forEach((row, i) => {
    const div = document.createElement('div');
    div.className = 'env-row';
    div.innerHTML = '<input type="text" placeholder="变量名，例如 LARP_NO_ADVISOR" value="' + esc(row.k || '') + '">' +
      '<input type="text" placeholder="值，例如 1" value="' + esc(row.v || '') + '">' +
      '<button class="del" title="删除">×</button>';
    const [k, v] = $$('input', div);
    k.addEventListener('input', () => { rows[i].k = k.value; patch({ extraEnv: rows }, true); });
    v.addEventListener('input', () => { rows[i].v = v.value; patch({ extraEnv: rows }, true); });
    $('.del', div).addEventListener('click', () => { rows.splice(i, 1); patch({ extraEnv: rows }, true); renderEnvTable(); });
    host.appendChild(div);
  });
  if (!rows.length) host.innerHTML = '<span class="muted small">还没有自定义变量。</span>';
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

/* ---------------- 日志 ---------------- */

function appendLog(lines) {
  const box = $('#console');
  if (!lines.length) return;
  if (box.textContent === '（等待启动…）') box.textContent = '';
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
  for (const l of lines) {
    const span = document.createElement('span');
    span.className = 'l-' + l.s;
    span.textContent = l.m + '\n';
    if (l.s === 'err') span.style.color = '#ff8080';
    else if (l.s === 'warn') span.style.color = '#ffc857';
    else if (l.s === 'sys') span.style.color = '#38d3bb';
    box.appendChild(span);
  }
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

function showDiag(exit) {
  const card = $('#diagCard');
  if (!exit) { card.hidden = true; return; }
  card.hidden = false;
  $('#diagTitle').textContent = exit.diag.title;
  $('#diagCode').textContent = '退出码 ' + exit.code;
  $('#diagCause').textContent = exit.diag.cause;
  $('#diagSteps').innerHTML = (exit.diag.steps || []).map((s) => '<li>' + esc(s) + '</li>').join('');
}

async function pollLog() {
  try {
    const r = await api('/api/log?since=' + logSince);
    if (!r.ok) return;
    if (r.lines.length) {
      appendLog(r.lines);
      logSince = r.total;
    }
    $('#runState').textContent = r.running ? '运行中' : '未运行';
    if (S) S.running = r.running;
    $('#launchBtn').disabled = r.running;
    $('#stopBtn').disabled = !r.running;
    if (r.lastExit && (!S || !S.lastExit || S.lastExit.code !== r.lastExit.code)) {
      showDiag(r.lastExit);
      if (S) S.lastExit = r.lastExit;
      if (!r.running) {
        toast(r.lastExit.diag.title + '，已生成排查建议。', 'err');
        switchTab('logs');
      }
    }
    if (r.hints && r.hints.length) {
      const known = new Set(($('#console').dataset.hints || '').split('|').filter(Boolean));
      for (const h of r.hints) {
        if (known.has(h.key)) continue;
        known.add(h.key);
        appendLog([{ s: 'warn', m: '[诊断] ' + h.text }]);
      }
      $('#console').dataset.hints = Array.from(known).join('|');
    }
  } catch (_) { /* ignore */ }
}

/* ---------------- 标签切换 ---------------- */

function switchTab(name) {
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  $('.main').scrollTop = 0;
  try { history.replaceState(null, '', '#' + name); } catch (_) { /* ignore */ }
}

/* ---------------- 动作 ---------------- */

async function doLaunch() {
  try {
    $('#console').dataset.hints = '';
    const r = await api('/api/launch', {});
    if (!r.ok) { toast(r.error || '启动失败', 'err'); return; }
    toast('已启动，正在等待日志…', 'ok');
    switchTab('logs');
    logSince = 0;
    $('#console').textContent = '';
    setTimeout(pollLog, 400);
  } catch (e) { toast('启动失败：' + e.message, 'err'); }
}

async function doDryRun() {
  try {
    const r = await api('/api/plan');
    $('#cmdCard').hidden = false;
    $('#cmdText').textContent = r.display;
    $('#cmdMethod').textContent = r.method === 'wrapper' ? '运行包脚本模式' : '直连 larp.exe 模式';
    $('#cmdWarn').innerHTML = (r.warnings || []).map((w) => '<li>' + esc(w) + '</li>').join('');
    if (!r.warnings.length) $('#cmdWarn').innerHTML = '';
  } catch (e) { toast('预览失败：' + e.message, 'err'); }
}

async function act(name) {
  if (name === 'cleanCache') {
    if (!confirm('将删除 Larp\\cache 下的着色器缓存（不会动存档 data 目录）。继续？')) return;
    const r = await api('/api/cleancache', {});
    toast(r.ok ? (r.message || '已清理') : r.error, r.ok ? 'ok' : 'err');
    return;
  }
  if (name === 'openLogs') {
    const r = await api('/api/open', { target: 'logs' });
    if (!r.ok) toast(r.error, 'err');
    return;
  }
  if (name === 'openLarp') {
    const r = await api('/api/open', { target: 'larp' });
    if (!r.ok) toast(r.error, 'err');
    return;
  }
  if (name === 'zipLogs') {
    toast('正在打包日志…');
    const r = await api('/api/ziplogs', {});
    toast((r.message || '完成') + (r.path ? '\n' + r.path : ''), r.ok ? 'ok' : 'err');
    return;
  }
}

async function browse(kind) {
  try {
    const r = await api('/api/browse', { kind });
    if (r.cancelled) return;
    if (!r.ok) { toast(r.error || '选择失败', 'err'); return; }
    S = r.state;
    syncForm(); renderStatus(); renderLarpChecks(); renderGameChecks(); renderGpu();
    toast('已设置：' + r.path, 'ok');
  } catch (e) { toast('选择失败：' + e.message, 'err'); }
}

async function nvAction(action, mb) {
  if (action === 'set' && !confirm('将请求管理员权限，为 larp.exe 写入 NVIDIA 着色器堆配置。继续？')) return;
  toast('正在执行，请在系统弹窗中允许管理员权限…');
  const r = await api('/api/nv', { action, mb });
  toast(r.ok ? (r.message || '完成') : (r.error || '执行失败'), r.ok ? 'ok' : 'err');
  if (r.ok) refreshNv();
}

async function refreshNv() {
  try {
    const r = await api('/api/nv', {});
    const st = r.status || {};
    $('#nvState').textContent = st.available ? (st.heap ? '当前：' + st.heap + ' MiB' : '已检测') : '未检测到 NVIDIA 驱动';
    $('#nvText').textContent = st.text || '';
  } catch (e) { $('#nvState').textContent = '检测失败'; }
}

async function loadOptionsIni() {
  const r = await api('/api/optionsini');
  $('#optionsIni').value = r.ok ? r.text : '';
  $('#optionsStatus').textContent = r.ok ? '已读取 ' + r.path : (r.error || '');
}

async function saveOptionsIni() {
  const r = await api('/api/optionsini', { text: $('#optionsIni').value });
  $('#optionsStatus').textContent = r.ok ? '已保存 ' + r.path : (r.error || '保存失败');
  toast(r.ok ? 'options.ini 已保存' : (r.error || '保存失败'), r.ok ? 'ok' : 'err');
}

/* ---------------- 自动更新 ---------------- */

let upTimer = null;

function statusText(st) {
  return ({
    'up-to-date': '当前已是最新版本。',
    branch: '可选修复分支。',
    error: '检测失败。',
    unknown: '本地版本未知。',
    available: '发现新版本。'
  })[st] || '';
}

function sourceCardHtml(s) {
  const tag = esc(s.tag || '—');
  const pub = s.publishedAt ? new Date(s.publishedAt).toLocaleDateString() : '';
  const dlVisible = !!s.asset && (s.status === 'available' || s.status === 'branch' || s.status === 'unknown');
  const progVisible = s.status === 'downloading' || s.status === 'done';
  const percent = s.percent || 0;
  const pillCls = s.status === 'available' ? 'ok' : (s.status === 'error' ? 'bad' : '');
  const downloading = s.status === 'downloading';
  return `
  <div class="card src-card" data-id="${s.id}">
    <div class="card-head">
      <h2>${esc(s.label)}</h2>
      <span class="pill">${esc(s.role)}</span>
    </div>
    <div class="btn-row" style="margin-top:0">
      <span class="pill ${pillCls}">最新版本：${tag}</span>
      ${pub ? `<span class="pill">${pub}</span>` : ''}
    </div>
    <p class="muted small" data-field="message">${esc(s.message || statusText(s.status))}</p>
    <div class="up-progress" data-field="progress" ${progVisible ? '' : 'hidden'}>
      <div class="up-bar"><div class="up-bar-fill" data-field="bar" style="width:${percent}%"></div></div>
      <span class="muted small" data-field="percent">${percent}%</span>
    </div>
    <p class="muted small" data-field="path" ${s.path ? '' : 'hidden'}>${esc('保存到：' + (s.path || ''))}</p>
    ${s.note ? `<p class="muted small">${esc(s.note)}</p>` : ''}
    <div class="btn-row">
      <button class="ghost-btn" data-dl="${s.id}" ${dlVisible ? '' : 'hidden'} ${downloading ? 'disabled' : ''}>下载更新包</button>
      <a class="ghost-btn" href="#" data-open-url="${esc(s.url)}">仓库</a>
      <a class="ghost-btn" href="#" data-open-url="${esc(s.releases)}">Releases</a>
    </div>
  </div>`;
}

function renderUpdate(u) {
  const list = $('#sourceList');
  if (!u) { list.innerHTML = ''; $('#upLocal').textContent = '当前版本：检测中'; return; }
  pill($('#upLocal'), '当前版本：' + (u.localVersion || '未知'), (u.localVersion && u.localVersion !== '未知') ? 'ok' : 'bad');
  list.innerHTML = (u.sources || []).map(sourceCardHtml).join('');
  $$('[data-dl]', list).forEach((b) =>
    b.addEventListener('click', () => doDownloadUpdate(b.dataset.dl)));
  $$('[data-open-url]', list).forEach((a) =>
    a.addEventListener('click', async (ev) => {
      ev.preventDefault();
      const r = await api('/api/open', { target: a.dataset.openUrl });
      if (!r.ok) toast(r.error, 'err');
    }));
}

async function refreshUpdate() {
  try {
    const r = await api('/api/update');
    renderUpdate(r.update);
    if ((r.update && r.update.sources || []).some((s) => s.status === 'downloading')) startUpPoll();
  } catch (e) { toast('无法连接启动器服务。', 'err'); }
}

function startUpPoll() {
  if (upTimer) return;
  upTimer = setInterval(async () => {
    try {
      const r = await api('/api/update');
      renderUpdate(r.update);
      const downloading = (r.update && r.update.sources || []).some((s) => s.status === 'downloading');
      if (!downloading) { clearInterval(upTimer); upTimer = null; }
    } catch (_) { /* ignore */ }
  }, 1000);
}

async function doCheckUpdate() {
  $('#upCheck').disabled = true;
  try {
    const r = await api('/api/update/check', {});
    renderUpdate(r.update);
    const av = (r.update && r.update.sources || []).find((s) => s.status === 'available');
    if (av) toast('发现新版本 ' + av.tag, 'ok');
  } catch (e) { toast('检查失败：' + e.message, 'err'); }
  finally { $('#upCheck').disabled = false; }
}

async function doDownloadUpdate(sourceId) {
  const r = await api('/api/update/download', { sourceId });
  if (!r.ok) { toast(r.error || '下载失败', 'err'); return; }
  toast('开始下载更新包…', 'ok');
  refreshUpdate();
  startUpPoll();
}

/* ---------------- 初始化 ---------------- */

async function init() {
  try {
    const r = await api('/api/state');
    S = r.state;
  } catch (e) {
    toast('无法连接启动器服务，请重新双击启动。', 'err');
    return;
  }

  document.documentElement.dataset.theme = S.config.theme || 'dark';

  syncForm();
  renderStatus();
  renderLarpChecks();
  renderGameChecks();
  renderGpu();
  refreshNv();
  loadOptionsIni();

  // 导航
  $$('.nav-item').forEach((b) => b.addEventListener('click', () => {
    switchTab(b.dataset.tab);
    if (b.dataset.tab === 'update') refreshUpdate();
  }));

  // 模式卡片
  $$('.mode-card').forEach((c) => c.addEventListener('click', () => {
    patch({ mode: c.dataset.mode }, true);
    $$('.mode-card').forEach((x) => x.classList.toggle('active', x === c));
  }));

  // 通用绑定
  $$('[data-bind]').forEach((el) => {
    el.addEventListener('change', () => {
      const key = el.dataset.bind;
      patch({ [key]: readField(el) });
      if (key === 'streamBudget') $('#streamRange').value = el.value || 0;
    });
  });

  $('#streamRange').addEventListener('input', () => {
    const v = Number($('#streamRange').value);
    const input = $('[data-bind="streamBudget"]');
    input.value = v || '';
    patch({ streamBudget: v || null });
  });

  // 路径输入
  $('#larpDir').addEventListener('change', () => {
    patch({ larpDir: $('#larpDir').value.trim() }, true);
    setTimeout(async () => { const r = await api('/api/state'); S = r.state; renderStatus(); renderLarpChecks(); renderGpu(); refreshNv(); loadOptionsIni(); }, 300);
  });
  $('#gameDir').addEventListener('change', () => {
    patch({ gameDir: $('#gameDir').value.trim() }, true);
    setTimeout(async () => { const r = await api('/api/state'); S = r.state; renderStatus(); renderGameChecks(); }, 300);
  });

  $$('[data-browse]').forEach((b) => b.addEventListener('click', () => browse(b.dataset.browse)));
  $$('[data-open]').forEach((b) => b.addEventListener('click', async () => {
    const r = await api('/api/open', { target: b.dataset.open });
    if (!r.ok) toast(r.error, 'err');
  }));
  $$('[data-open-url]').forEach((a) => a.addEventListener('click', async (ev) => {
    ev.preventDefault();
    const r = await api('/api/open', { target: a.dataset.openUrl });
    if (!r.ok) toast(r.error, 'err');
  }));
  $$('[data-action]').forEach((b) => b.addEventListener('click', () => act(b.dataset.action)));
  $$('[data-nv]').forEach((b) => b.addEventListener('click', () => {
    const v = b.dataset.nv;
    nvAction(v === 'remove' ? 'remove' : 'set', v === 'remove' ? null : Number(v));
  }));

  $('#launchBtn').addEventListener('click', doLaunch);
  $('#dryRunBtn').addEventListener('click', doDryRun);
  $('#stopBtn').addEventListener('click', async () => {
    const r = await api('/api/stop', {});
    toast(r.ok ? '已请求结束游戏' : r.error, r.ok ? 'ok' : 'err');
  });
  $('#clearLog').addEventListener('click', async () => {
    await api('/api/clearlog', {});
    $('#console').textContent = '（等待启动…）';
    $('#console').dataset.hints = '';
    logSince = 0;
    showDiag(null);
  });
  $('#saveOptions').addEventListener('click', saveOptionsIni);
  $('#reloadOptions').addEventListener('click', loadOptionsIni);
  $('#nvRefresh').addEventListener('click', refreshNv);
  $('#upCheck').addEventListener('click', doCheckUpdate);
  $('#addEnv').addEventListener('click', () => {
    const rows = S.config.extraEnv || [];
    rows.push({ k: '', v: '' });
    patch({ extraEnv: rows }, true);
    renderEnvTable();
  });
  $('#openGraphics').addEventListener('click', () => api('/api/open', { target: 'graphicsSettings' }));
  $('#openGraphics2').addEventListener('click', () => api('/api/open', { target: 'graphicsSettings' }));
  $('#themeBtn').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    patch({ theme: next }, true);
  });
  $('#quitBtn').addEventListener('click', async () => {
    if (!confirm('关闭启动器界面？（不影响正在运行的游戏）')) return;
    await api('/api/quit', {});
    document.body.innerHTML = '<div style="display:grid;place-items:center;height:100vh;color:#8b98ab;font-family:Microsoft YaHei">启动器已退出，可关闭此窗口。</div>';
  });

  // 自动搜索
  $('#scanBtn').addEventListener('click', async () => {
    $('#scanResult').hidden = false;
    $('#scanBody').textContent = '正在搜索常见目录（可能需要十几秒）…';
    const r = await api('/api/autoscan', {});
    if (!r.ok) { $('#scanBody').textContent = '搜索失败'; return; }
    const { larp, game } = r.found;
    const html = [];
    if (larp.length) {
      html.push('<div><b>找到运行目录：</b></div>');
      larp.forEach((p) => html.push('<div><a href="#" data-pick="larp" data-path="' + esc(p) + '">' + esc(p) + '</a></div>'));
    }
    if (game.length) {
      html.push('<div style="margin-top:8px"><b>找到游戏目录：</b></div>');
      game.forEach((p) => html.push('<div><a href="#" data-pick="game" data-path="' + esc(p) + '">' + esc(p) + '</a></div>'));
    }
    if (!html.length) html.push('<div>没有自动找到，请手动「浏览…」选择。</div>');
    $('#scanBody').innerHTML = html.join('');
    $$('[data-pick]', $('#scanBody')).forEach((a) => a.addEventListener('click', async (ev) => {
      ev.preventDefault();
      const kind = a.dataset.pick;
      const body = kind === 'larp' ? { larpDir: a.dataset.path } : { gameDir: a.dataset.path };
      const rr = await api('/api/config', body);
      S = rr.state;
      syncForm(); renderStatus(); renderLarpChecks(); renderGameChecks(); renderGpu(); refreshNv(); loadOptionsIni();
      toast('已应用：' + a.dataset.path, 'ok');
    }));
  });

  // 心跳 + 日志轮询
  setInterval(() => { fetch('/api/ping').catch(() => {}); }, 5000);
  pollTimer = setInterval(pollLog, 900);
  pollLog();

  const hash = (location.hash || '').replace('#', '');
  if (hash && $('#tab-' + hash)) switchTab(hash);
}

document.addEventListener('DOMContentLoaded', init);
