'use strict';
/*
 * LARP 启动器 · 后端服务
 * 零依赖（仅使用 Node 内置模块）。负责：配置读写、环境检测、
 * 启动 larp.exe 并转发日志、退出码中文诊断、显卡修复等。
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
// 成品包放一个 portable.txt 就变成便携模式：配置跟着文件夹走，不写用户目录
const PORTABLE = fs.existsSync(path.join(ROOT, 'portable.txt'));
const DATA_DIR = PORTABLE
  ? path.join(ROOT, 'data')
  : path.join(process.env.LOCALAPPDATA || os.homedir(), 'larp-launcher');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const PROFILE_DIR = path.join(DATA_DIR, 'browser-profile');

const GAME_EXE_NAME = 'game_scarlett_master.exe';

/* 更新检测源：主源为 larp 本体，备份源为社区修复分支 DelusionFix */
const UPDATE_SOURCES = [
  {
    id: 'larp',
    label: 'LARP 官方本体',
    role: '主源 · 兼容层本体',
    owner: 'gamingwithhomie',
    repo: 'larp',
    api: 'https://api.github.com/repos/gamingwithhomie/larp/releases/latest',
    url: 'https://github.com/gamingwithhomie/larp',
    releases: 'https://github.com/gamingwithhomie/larp/releases',
    note: '上游兼容层本体，版本号与本地 BUILD.txt 直接对比。'
  },
  {
    id: 'delusionfix',
    label: 'DelusionFix 修复分支',
    role: '备份 · 社区修复 / 低显存优化',
    owner: 'DelusionalWizard',
    repo: 'DelusionFix',
    api: 'https://api.github.com/repos/DelusionalWizard/DelusionFix/releases/latest',
    url: 'https://github.com/DelusionalWizard/DelusionFix',
    releases: 'https://github.com/DelusionalWizard/DelusionFix/releases',
    note: '基于 larp 的第三方修复分支，版本号独立、不与本体互通；8 GB 显存优先 DelusionFix8GB.zip。'
  }
];
const PRIMARY_SOURCE = 'larp';
// 更新安装包统一下载到包内文件夹（与 launcher 同级），跟随解压目录、不写死盘符
const DOWNLOAD_DIR_NAME = '更新下载';

/* ------------------------------------------------------------------ */
/* 配置                                                                */
/* ------------------------------------------------------------------ */

const DEFAULTS = {
  larpDir: '',
  gameDir: '',
  larpExe: '',
  mode: 'series-x',
  launchMethod: 'auto',
  frameRate: '60',
  skipIntro: 1,
  streamBudget: null,
  cardBudget: null,
  displayMode: 'auto',
  refreshRate: '',
  hdr: 0,
  exposure: '',
  language: 'zh-CN',
  controls: 'auto',
  mouseSens: '',
  invertY: 0,
  wheelInvert: 0,
  autoCenter: 1,
  prompts: 'auto',
  dsTriggers: 0,
  dsTriggerRumble: 0,
  dsLightbar: '',
  noMods: 0,
  trainer: 0,
  preloadThreads: 'high',
  pipelineWaitMs: '',
  dstorageWorkers: '',
  dstorageStaging: '',
  amdGlassPrepass: 0,
  leaveOut: '',
  extraEnv: [],
  titleArgs: '',
  showConsole: true,
  theme: 'dark',

  /* ---- v1.1.6 新增 ---- */
  fgHudless: 1,          // LARP_FG_HUDLESS，0 = 让 UI/HUD 也参与帧生成
  perfOverlay: 0,        // LARP_PERF_OVERLAY，常显性能面板（F9 的常驻版）
  noAdvisor: 0,          // LARP_NO_ADVISOR，关掉新手提示浮层
  mouseCamera: 'auto',   // LARP_MOUSE_CAMERA，direct = 1:1 鼠标相机
  firstPerson: 0,        // LARP_FIRST_PERSON，第一人称（F7 可随时切）
  mapMouse: 1,           // LARP_MAP_MOUSE，世界地图支持鼠标
  mapDragInvert: 0,      // LARP_MAP_DRAG_INVERT
  mapWheelInvert: 0,     // LARP_MAP_WHEEL_INVERT
  keyboardDriving: 0,    // LARP_KEYBOARD_DRIVING，键盘直接驾驶
  hudScale: '',          // LARP_HUD_SCALE
  hostName: '',          // LARP_HOST_NAME，给检查主程序名的 mod 用
  skipBink: 0,           // LARP_SKIP_BINK，跳过 Bink 过场视频
  cvv: 0,                // LARP_CVV，NVAPI CPU 可见显存
  mfgUnlocker: 0         // LARP_MFG_UNLOCKER，RTX 30 系列解锁 DLSS 帧生成
};

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { /* ignore */ }
}

function loadConfig() {
  ensureDir(DATA_DIR);
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return Object.assign({}, DEFAULTS, raw, {
      extraEnv: Array.isArray(raw.extraEnv) ? raw.extraEnv : []
    });
  } catch (_) {
    return Object.assign({}, DEFAULTS);
  }
}

let cfg = loadConfig();

/** 首次运行时自动认领运行包：既支持 launcher 与 Larp 同级，也支持 launcher 就放在 Larp 里面。 */
function autoLocateLarp() {
  if (cfg.larpDir && isFile(path.join(cfg.larpDir, 'bin', 'larp.exe'))) return;
  const cands = [
    path.dirname(ROOT),            // launcher 放在 Larp 里：Larp\launcher
    path.join(ROOT, 'Larp'),
    path.join(ROOT, '..', 'Larp'),
    path.join(ROOT, '..', '..', 'Larp')
  ];
  const hit = cands.find((p) => isFile(path.join(p, 'bin', 'larp.exe')));
  if (hit) {
    cfg.larpDir = path.resolve(hit);
    saveConfig();
  }
}
autoLocateLarp();

/** 首次运行且没设置游戏目录时，快速扫一遍常见位置，找到一个就用它。 */
function quickFindGame() {
  if (cfg.gameDir && findGameExe(cfg.gameDir)) return;
  const home = os.homedir();
  const roots = [
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
    home,
    'C:\\', 'D:\\', 'E:\\', 'F:\\'
  ].filter(isDir);
  const skip = /^(Windows|Program Files|Program Files \(x86\)|ProgramData|\$Recycle\.Bin|System Volume Information|AppData|node_modules|\.git)$/i;
  const seen = new Set();
  let hit = '';

  function walk(dir, depth) {
    if (hit || depth > 3) return;
    if (seen.has(dir)) return;
    seen.add(dir);
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (!e.isDirectory() || skip.test(e.name)) continue;
      const full = path.join(dir, e.name);
      if (isFile(path.join(full, GAME_EXE_NAME))) { hit = full; return; }
      walk(full, depth + 1);
      if (hit) return;
    }
  }

  for (const r of roots) {
    walk(r, 0);
    if (hit) break;
  }
  if (hit) {
    cfg.gameDir = hit;
    saveConfig();
    syncGameDirTxt();
  }
}
try { quickFindGame(); } catch (_) { /* ignore */ }

function saveConfig() {
  ensureDir(DATA_DIR);
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_PATH);
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function run(file, args, opts) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      Object.assign({ windowsHide: true, timeout: 20000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, opts || {}),
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err && typeof err.code === 'number' ? err.code : 0,
          error: err ? String(err.message || err) : '',
          stdout: stdout || '',
          stderr: stderr || ''
        });
      }
    );
  });
}

function ps(script, extraArgs) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'].concat(extraArgs || []).concat(['-Command', script]);
  return run('powershell.exe', args);
}

function isDir(p) {
  try { return !!p && fs.statSync(p).isDirectory(); } catch (_) { return false; }
}

function isFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; }
}

function sizeOf(p) {
  try { return fs.statSync(p).size; } catch (_) { return 0; }
}

function larpExePath() {
  if (cfg.larpExe && isFile(cfg.larpExe)) return cfg.larpExe;
  if (cfg.larpDir) {
    const p = path.join(cfg.larpDir, 'bin', 'larp.exe');
    if (isFile(p)) return p;
  }
  return '';
}

/* ------------------------------------------------------------------ */
/* 环境检测                                                            */
/* ------------------------------------------------------------------ */

let gpuCache = { at: 0, value: null };

async function detectGpu() {
  if (gpuCache.value && Date.now() - gpuCache.at < 60000) return gpuCache.value;
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$out=@()",
    "$keys=@(Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' | Where-Object { $_.PSChildName -match '^\\d{4}$' })",
    "$cs=@(Get-CimInstance Win32_VideoController)",
    "foreach($c in $cs){",
    "  $mb=0",
    "  if($c.AdapterRAM -gt 0){ $mb=[int][math]::Round($c.AdapterRAM/1MB) }",
    "  foreach($k in $keys){ $p=Get-ItemProperty $k.PSPath; if($p.DriverDesc -eq $c.Name -and $p.'HardwareInformation.qwMemorySize'){ $v=[int][math]::Round($p.'HardwareInformation.qwMemorySize'/1MB); if($v -gt $mb){ $mb=$v } } }",
    "  $out += [pscustomobject]@{ name=$c.Name; vramMB=$mb; driver=$c.DriverVersion }",
    "}",
    "$out | ConvertTo-Json -Compress"
  ].join('\n');

  let gpus = [];
  try {
    const r = await ps(script);
    const txt = (r.stdout || '').trim();
    if (txt) {
      const parsed = JSON.parse(txt);
      gpus = Array.isArray(parsed) ? parsed : [parsed];
    }
  } catch (_) { /* ignore */ }

  // 只保留独立/主流显卡，排除虚拟显示适配器
  const filtered = gpus.filter((g) => g && g.name && !/Virtual|Basic Display|Remote|Parsec|Meta/i.test(g.name));
  const primary = filtered.slice().sort((a, b) => (b.vramMB || 0) - (a.vramMB || 0))[0] || null;

  let vendor = 'unknown';
  if (primary) {
    const n = primary.name.toLowerCase();
    if (n.includes('nvidia') || n.includes('geforce') || n.includes('rtx') || n.includes('gtx')) vendor = 'nvidia';
    else if (n.includes('amd') || n.includes('radeon') || n.includes('rx ')) vendor = 'amd';
    else if (n.includes('intel') || n.includes('arc')) vendor = 'intel';
  }

  const value = { list: filtered, primary, vendor };
  gpuCache = { at: Date.now(), value };
  return value;
}

function recommendMode(gpu) {
  const vram = (gpu && gpu.primary && gpu.primary.vramMB) || 0;
  if (vram >= 15000) return 'series-x';
  return 'series-s';
}

function findGameExe(gameDir) {
  if (!isDir(gameDir)) return '';
  const exact = path.join(gameDir, GAME_EXE_NAME);
  if (isFile(exact)) return exact;
  let list = [];
  try { list = fs.readdirSync(gameDir); } catch (_) { return ''; }
  const exe = list.filter((f) => /\.exe$/i.test(f));
  const guess = exe.find((f) => /scarlett|master|game_/i.test(f)) || (exe.length === 1 ? exe[0] : '');
  return guess ? path.join(gameDir, guess) : '';
}

async function detectLarp() {
  const dir = cfg.larpDir || '';
  const bin = dir ? path.join(dir, 'bin') : '';
  const exe = larpExePath();
  const info = {
    dir,
    exists: isDir(dir),
    exe,
    exeExists: !!exe,
    version: '',
    seriesS: dir ? isFile(path.join(dir, 'series-s.cmd')) : false,
    seriesX: dir ? isFile(path.join(dir, 'series-x.cmd')) : false,
    configure: dir ? isFile(path.join(dir, 'configure.cmd')) : false,
    optionsIni: dir ? isFile(path.join(dir, 'options.ini')) : false,
    gameDirTxt: dir ? isFile(path.join(dir, 'game-dir.txt')) : false,
    shaderReplace: bin ? isDir(path.join(bin, 'shader-replace')) : false,
    dlss: bin ? isDir(path.join(bin, 'dlss')) : false,
    fsr: bin ? isDir(path.join(bin, 'fsr')) : false,
    cache: dir ? isDir(path.join(dir, 'cache')) : false,
    data: dir ? isDir(path.join(dir, 'data')) : false,
    logs: dir ? isDir(path.join(dir, 'logs')) : false,
    mods: dir ? isDir(path.join(dir, 'mods')) : false
  };
  if (exe) {
    const r = await run(exe, ['-V'], { timeout: 15000 });
    const txt = ((r.stdout || '') + (r.stderr || '')).trim();
    const m = txt.match(/\d+\.\d+\.\d+[\w.\-+]*/);
    info.version = m ? m[0] : (txt.split(/\r?\n/)[0] || '');
  }
  // 运行包自带的 BUILD.txt 里有更准确的构建说明（例如 amd-test 分支）
  const buildTxt = dir ? path.join(dir, 'BUILD.txt') : '';
  if (buildTxt && isFile(buildTxt)) {
    try { info.build = (fs.readFileSync(buildTxt, 'utf8').split(/\r?\n/)[0] || '').trim(); } catch (_) { info.build = ''; }
  } else {
    info.build = '';
  }
  return info;
}

function detectGame() {
  const dir = cfg.gameDir || '';
  const exe = findGameExe(dir);
  let rpf = 0;
  let subdirs = 0;
  if (isDir(dir)) {
    try {
      const list = fs.readdirSync(dir);
      rpf = list.filter((f) => /\.rpf$/i.test(f)).length;
      subdirs = list.filter((f) => {
        try { return fs.statSync(path.join(dir, f)).isDirectory(); } catch (_) { return false; }
      }).length;
    } catch (_) { /* ignore */ }
  }
  const ttdb = dir ? path.join(dir, 'data', 'ttdb', 'graphics', 'ttdb_graphics.ttpf') : '';
  const ttdbSize = sizeOf(ttdb);
  return {
    dir,
    exists: isDir(dir),
    exe,
    exeExists: !!exe,
    exeName: exe ? path.basename(exe) : '',
    rpf,
    subdirs,
    ttdb: ttdbSize,
    ttdbOk: ttdbSize === 34411776
  };
}

async function nvStatus() {
  const exe = larpExePath();
  if (!exe) return { available: false, text: '未找到 larp.exe', heap: null };
  const r = await run(exe, ['nv-profile'], { timeout: 20000 });
  const text = ((r.stdout || '') + (r.stderr || '')).trim();
  if (/not on this PC|no NVIDIA/i.test(text)) return { available: false, text, heap: null };
  let heap = null;
  const m = text.match(/(\d{3,5})\s*MiB/i);
  if (m) heap = parseInt(m[1], 10);
  return { available: true, text, heap };
}

async function buildState() {
  const gpu = await detectGpu();
  const larp = await detectLarp();
  const game = detectGame();
  const method = resolveMethod(larp);
  return {
    config: cfg,
    larp,
    game,
    gpu,
    recommended: recommendMode(gpu),
    method,
    running: !!state.proc,
    lastExit: state.lastExit,
    hints: state.hints,
    app: { version: require('./package.json').version, dataDir: DATA_DIR, port: state.port }
  };
}

function resolveMethod(larp) {
  if (cfg.launchMethod === 'wrapper' || cfg.launchMethod === 'direct') return cfg.launchMethod;
  // 自动：完整运行包优先直连（能实时看日志、所有设置生效），只有脚本没有 bin 时才用脚本
  if (larp.exeExists && larp.shaderReplace) return 'direct';
  if (larp.seriesS || larp.seriesX) return 'wrapper';
  return 'direct';
}

/* ------------------------------------------------------------------ */
/* 启动 / 进程                                                         */
/* ------------------------------------------------------------------ */

const state = {
  port: 0,
  proc: null,
  log: [],
  hints: [],
  lastExit: null,
  lastPing: Date.now(),
  update: null
};

/** 优先按 UTF-8 解码，失败则退回 GBK（cmd / 旧版脚本输出）。 */
function decodeText(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (_) {
    try {
      return new TextDecoder('gbk').decode(buf);
    } catch (e) {
      return Buffer.from(buf).toString('utf8');
    }
  }
}

function pushLog(stream, text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    if (!line) continue;
    state.log.push({ t: Date.now(), s: stream, m: line });
    if (state.log.length > 5000) state.log.splice(0, state.log.length - 5000);
    scanHint(line);
  }
}

const HINT_RULES = [
  { re: /no replacement shaders/i, key: 'shader', text: '缺少 shader-replace 文件夹：larp.exe 必须放在完整运行包的 Larp\\bin\\ 目录里（与 shader-replace、dlss、fsr 同级）。' },
  { re: /game-dir\.txt|no game dir|game dir is not set|LARP_GAME_DIR/i, key: 'gamedir', text: '游戏目录未设置：请在上方「路径与检测」里选择包含 game_scarlett_master.exe 的文件夹。' },
  { re: /amdxc64|0xC0000005/i, key: 'amd', text: 'AMD 着色器编译器崩溃：请更新到 v2 以上版本的 larp.exe，并删除 Larp\\cache 后重启。' },
  { re: /WaterTarget/i, key: 'water', text: 'WaterTarget 失败：通常是走了核显或显存不足。请把 larp.exe 设为「高性能」显卡，并改用 Series S + 更低的显存预算。' },
  { re: /DEVICE_REMOVED|0x887A0005/i, key: 'devremoved', text: '显卡设备丢失：NVIDIA 请设置着色器堆 1024/2048 MiB；显存紧张请降低 stream_budget 并清理缓存。' },
  { re: /ttdb_graphics\.ttpf/i, key: 'ttdb', text: '游戏缺少 data\\ttdb\\graphics\\ttdb_graphics.ttpf（应为 34,411,776 字节），请补齐游戏文件。' },
  { re: /pipelines?:/i, key: 'pipeline', text: '正在预编译着色器，进度到 100% 前键鼠手柄会被锁定，属正常现象。' }
];

function scanHint(line) {
  for (const rule of HINT_RULES) {
    if (rule.re.test(line) && !state.hints.some((h) => h.key === rule.key)) {
      state.hints.push({ key: rule.key, text: rule.text });
    }
  }
}

const EXIT_DIAG = {
  '-2005270523': {
    title: '显卡设备丢失（0x887A0005）',
    cause: '显存或着色器堆不足，驱动重置了显卡。',
    steps: [
      'NVIDIA 显卡：在「显卡修复」页一键设置着色器堆为 2048 MiB（8GB 显卡用 1024 MiB）。',
      '改用 Series S 模式，并把显存预算降到 2500 MB 左右。',
      '清理一次着色器缓存后重试；确认 BIOS 已开启 Resizable BAR。'
    ]
  },
  '-1073741819': {
    title: '访问冲突（0xC0000005）',
    cause: 'AMD 驱动 amdxc64.dll 在编译着色器时崩溃（RX 9060 XT / 9070 / 9070 XT 常见）。',
    steps: [
      '把 larp.exe 换成 v2 以上版本。',
      '必须删除整个 Larp\\cache 文件夹后重新启动（旧缓存会继续喂给编译器）。',
      '用 Series S 模式启动；仍崩溃可在「高级」里用 LARP_LEAVE_OUT 跳过对应着色器哈希。'
    ]
  },
  '-1073740791': {
    title: '启动中止（0xC0000409 / WaterTarget）',
    cause: '无法为 WaterTarget 分配宿主纹理，通常是用了核显或显存不足。',
    steps: [
      'Windows 设置 → 系统 → 显示 → 显卡 → 添加 larp.exe → 设为「高性能」。',
      'Series S 模式，显存预算 2000~2500 MB。',
      '关闭浏览器、壁纸引擎等占用显存的程序。'
    ]
  },
  '-2147483645': {
    title: '引擎断言中断（0x80000003）',
    cause: '游戏内部断点，常见于缺少 ttdb_graphics.ttpf 或改过分辨率。',
    steps: [
      '检查 data\\ttdb\\graphics\\ttdb_graphics.ttpf 是否存在且为 34,411,776 字节。',
      '若改过分辨率：删除 Larp\\data\\7952987A\\settings.ini 里的 resolution 行，改用 F10 菜单的放大倍率。',
      '把 crashes.log 里的 +0x... 偏移对照「日志与诊断」页的对照表。'
    ]
  }
};

function diagFor(code) {
  const key = String(code);
  if (EXIT_DIAG[key]) return Object.assign({ code }, EXIT_DIAG[key]);
  return {
    code,
    title: '进程已退出（代码 ' + code + '）',
    cause: code === 0 ? '游戏正常结束。' : '未能匹配已知错误码，请查看下方日志中的最后几行。',
    steps: code === 0 ? [] : ['复制完整日志（「生成日志包」）后到社区对照排查。', '确认运行包完整、驱动为最新版本。']
  };
}

function buildLaunch() {
  const larp = cfg.larpDir;
  const exe = larpExePath();
  const method = resolveMethod({
    exeExists: !!exe,
    shaderReplace: !!larp && isDir(path.join(larp, 'bin', 'shader-replace')),
    seriesS: !!larp && isFile(path.join(larp, 'series-s.cmd')),
    seriesX: !!larp && isFile(path.join(larp, 'series-x.cmd'))
  });
  const gameExe = findGameExe(cfg.gameDir);
  const env = Object.assign({}, process.env);
  const warnings = [];

  if (!larp || !isDir(larp)) warnings.push('尚未设置有效的 Larp 运行目录。');
  if (!exe) warnings.push('未找到 larp.exe（应为 <运行目录>\\bin\\larp.exe）。');
  if (!gameExe) warnings.push('未找到游戏主程序（game_scarlett_master.exe）。');

  if (method === 'wrapper') {
    const ps1 = path.join(larp, 'bin', 'launch.ps1');
    const cmdName = cfg.mode === 'series-s' ? 'series-s.cmd' : 'series-x.cmd';
    const cmdPath = path.join(larp, cmdName);
    const extra = cfg.skipIntro ? [] : ['-Intro'];
    // 直接调 launch.ps1：绕开 .cmd 结尾的 pause（否则进程永远不退出，启动器会以为游戏还在跑）
    if (isFile(ps1)) {
      const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1];
      if (cfg.mode === 'series-s') args.push('-SeriesS');
      args.push(...extra);
      return {
        method,
        cmd: 'powershell.exe',
        args,
        cwd: larp,
        env: applyEnv(env),
        display: 'powershell -File "' + ps1 + '"' + (cfg.mode === 'series-s' ? ' -SeriesS' : '') + (extra.length ? ' -Intro' : ''),
        warnings
      };
    }
    if (!isFile(cmdPath)) warnings.push('缺少 ' + cmdName + '，请改用「直连模式」。');
    return {
      method,
      cmd: 'cmd.exe',
      args: ['/d', '/s', '/c', '"' + cmdPath + '"'],
      windowsVerbatimArguments: true,
      cwd: larp,
      env: applyEnv(env),
      display: 'cmd.exe /c "' + cmdPath + '"',
      warnings
    };
  }

  // 直连模式：自己准备 larp.exe 需要的环境（等价于 launch.ps1，但不写死日志路径）
  const bin = path.join(larp, 'bin');
  env.LARP_GAME_DIR = cfg.gameDir || '';
  env.LARP_CACHE_DIR = path.join(larp, 'cache');
  env.LARP_DATA_DIR = path.join(larp, 'data');
  if (cfg.frameRate) env.LARP_FRAME_RATE = String(cfg.frameRate);
  if (isDir(path.join(bin, 'dlss'))) env.LARP_DLSS_PATH = path.join(bin, 'dlss');
  if (isDir(path.join(bin, 'fsr'))) env.LARP_FSR_PATH = path.join(bin, 'fsr');
  if (isDir(path.join(bin, 'shader-replace'))) env.LARP_SHADER_REPLACE = path.join(bin, 'shader-replace');
  else warnings.push('缺少 bin\\shader-replace，larp.exe 会直接报「no replacement shaders」。请使用完整运行包。');

  const args = [];
  if (cfg.language) args.push('--lang', cfg.language);
  args.push('run', gameExe || '<游戏主程序>', '--execute', '--console', cfg.mode === 'series-s' ? 'series-s' : 'series-x');
  if (cfg.streamBudget) args.push('--stream-budget', String(cfg.streamBudget));
  if (cfg.cardBudget) args.push('--card-budget', String(cfg.cardBudget));

  const titleArgs = [];
  if (cfg.skipIntro) titleArgs.push('-skipToIIS');
  if (cfg.titleArgs && cfg.titleArgs.trim()) titleArgs.push(...cfg.titleArgs.trim().split(/\s+/));
  if (titleArgs.length) args.push('--', ...titleArgs);

  applyEnv(env);
  return {
    method,
    cmd: exe || '<larp.exe>',
    args,
    cwd: bin,
    env,
    display: '"' + (exe || 'larp.exe') + '" ' + args.map((a) => (/\s/.test(a) ? '"' + a + '"' : a)).join(' '),
    warnings
  };
}

/** 把游戏目录同步进运行包的 game-dir.txt（原版 configure.cmd / launch.ps1 靠它找游戏）。 */
function syncGameDirTxt() {
  if (!cfg.larpDir || !isDir(cfg.larpDir) || !cfg.gameDir) return false;
  if (!findGameExe(cfg.gameDir)) return false;
  try {
    fs.writeFileSync(path.join(cfg.larpDir, 'game-dir.txt'), '\ufeff' + cfg.gameDir + '\r\n', 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

function applyEnv(env) {
  const set = (k, v) => {
    if (v === '' || v === null || v === undefined) delete env[k];
    else env[k] = String(v);
  };
  set('LARP_DISPLAY_MODE', cfg.displayMode === 'auto' ? '' : cfg.displayMode);
  set('LARP_DISPLAY_REFRESH', cfg.refreshRate);
  set('LARP_HDR', cfg.hdr ? '1' : '');
  set('LARP_EXPOSURE', cfg.exposure);
  set('LARP_LANGUAGE', cfg.language);
  set('LARP_CONTROLS', cfg.controls === 'auto' ? '' : cfg.controls);
  set('LARP_MOUSE_SENS', cfg.mouseSens);
  set('LARP_MOUSE_INVERT_Y', cfg.invertY ? '1' : '');
  set('LARP_WHEEL_SCROLL_INVERT', cfg.wheelInvert ? '1' : '');
  set('LARP_VEHICLE_AUTO_CENTER', cfg.autoCenter ? '' : '0');
  set('LARP_PROMPTS', cfg.prompts === 'auto' ? '' : cfg.prompts);
  set('LARP_DS_TRIGGERS', cfg.dsTriggers ? '1' : '');
  set('LARP_DS_TRIGGER_RUMBLE', cfg.dsTriggerRumble ? '1' : '');
  set('LARP_DS_LIGHTBAR', cfg.dsLightbar);
  set('LARP_NO_MODS', cfg.noMods ? '1' : '');
  set('LARP_TRAINER', cfg.trainer ? '1' : '');
  set('LARP_PRELOAD_THREADS', cfg.preloadThreads === 'high' ? '' : cfg.preloadThreads);
  set('LARP_PIPELINE_WAIT_MS', cfg.pipelineWaitMs);
  set('LARP_DSTORAGE_WORKERS', cfg.dstorageWorkers);
  set('LARP_DSTORAGE_STAGING_MB', cfg.dstorageStaging);
  set('LARP_AMD_GLASS_PREPASS', cfg.amdGlassPrepass ? '1' : '');
  set('LARP_LEAVE_OUT', cfg.leaveOut);

  /* ---- v1.1.6 ---- */
  set('LARP_FG_HUDLESS', cfg.fgHudless ? '' : '0');
  set('LARP_PERF_OVERLAY', cfg.perfOverlay ? '1' : '');
  set('LARP_NO_ADVISOR', cfg.noAdvisor ? '1' : '');
  set('LARP_MOUSE_CAMERA', cfg.mouseCamera === 'direct' ? 'direct' : '');
  set('LARP_FIRST_PERSON', cfg.firstPerson ? '1' : '');
  set('LARP_MAP_MOUSE', cfg.mapMouse ? '' : '0');
  set('LARP_MAP_DRAG_INVERT', cfg.mapDragInvert ? '1' : '');
  set('LARP_MAP_WHEEL_INVERT', cfg.mapWheelInvert ? '1' : '');
  set('LARP_KEYBOARD_DRIVING', cfg.keyboardDriving ? '1' : '');
  set('LARP_HUD_SCALE', cfg.hudScale);
  set('LARP_HOST_NAME', cfg.hostName);
  set('LARP_SKIP_BINK', cfg.skipBink ? '1' : '');
  set('LARP_CVV', cfg.cvv ? '1' : '');
  set('LARP_MFG_UNLOCKER', cfg.mfgUnlocker ? '1' : '');
  for (const pair of cfg.extraEnv || []) {
    if (pair && pair.k) set(String(pair.k).trim(), pair.v);
  }
  return env;
}

async function launch(dryRun) {
  if (state.proc) return { ok: false, error: '游戏已经在运行了。' };
  syncGameDirTxt();
  const plan = buildLaunch();
  if (plan.warnings.length) {
    const fatal = !larpExePath() || !findGameExe(cfg.gameDir) || !isDir(cfg.larpDir);
    if (fatal) return { ok: false, error: plan.warnings.join('\n'), plan: { display: plan.display, method: plan.method } };
  }
  if (dryRun) return { ok: true, dryRun: true, plan: { display: plan.display, method: plan.method, cwd: plan.cwd, warnings: plan.warnings } };

  state.log = [];
  state.hints = [];
  state.lastExit = null;

  pushLog('sys', '[启动器] 启动方式：' + (plan.method === 'wrapper' ? '运行包脚本' : '直连 larp.exe'));
  pushLog('sys', '[启动器] 工作目录：' + plan.cwd);
  pushLog('sys', '[启动器] 命令行：' + plan.display);
  for (const w of plan.warnings) pushLog('warn', '[提示] ' + w);

  let child;
  try {
    child = spawn(plan.cmd, plan.args, {
      cwd: plan.cwd && isDir(plan.cwd) ? plan.cwd : undefined,
      env: plan.env,
      windowsHide: !cfg.showConsole,
      windowsVerbatimArguments: !!plan.windowsVerbatimArguments,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false
    });
  } catch (e) {
    pushLog('err', '[启动器] 无法启动进程：' + e.message);
    return { ok: false, error: '无法启动进程：' + e.message };
  }

  state.proc = child;
  const buf = { out: Buffer.alloc(0), err: Buffer.alloc(0) };
  const onData = (stream, chunk) => {
    buf[stream] = Buffer.concat([buf[stream], Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    let idx = buf[stream].lastIndexOf(0x0a);
    while (idx !== -1) {
      const line = buf[stream].subarray(0, idx + 1);
      buf[stream] = buf[stream].subarray(idx + 1);
      pushLog(stream, decodeText(line));
      idx = buf[stream].lastIndexOf(0x0a);
    }
    if (buf[stream].length > 65536) { pushLog(stream, decodeText(buf[stream])); buf[stream] = Buffer.alloc(0); }
  };
  child.stdout.on('data', (d) => onData('out', d));
  child.stderr.on('data', (d) => onData('err', d));
  child.on('error', (e) => pushLog('err', '[启动器] 进程错误：' + e.message));
  child.on('exit', (code, signal) => {
    state.proc = null;
    state.lastExit = { code: code === null ? -1 : code, signal: signal || '', diag: diagFor(code === null ? -1 : code) };
    pushLog('sys', '[启动器] 游戏进程已退出，退出码 ' + (code === null ? '未知' : code));
  });
  return { ok: true, plan: { display: plan.display, method: plan.method } };
}

function stopGame() {
  if (!state.proc) return { ok: false, error: '当前没有正在运行的游戏。' };
  try {
    // 结束整棵进程树，避免 launcher 子进程残留
    spawn('taskkill', ['/PID', String(state.proc.pid), '/T', '/F'], { windowsHide: true });
    pushLog('sys', '[启动器] 已请求结束游戏进程。');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/* ------------------------------------------------------------------ */
/* 其它动作                                                            */
/* ------------------------------------------------------------------ */

async function pickFolder(desc) {
  const script =
    'Add-Type -AssemblyName System.Windows.Forms;' +
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog;' +
    '$d.Description = "' + String(desc).replace(/"/g, '') + '";' +
    '$d.ShowNewFolderButton = $false;' +
    'if($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK){ Write-Output $d.SelectedPath }';
  const r = await ps(script, ['-STA']);
  const out = (r.stdout || '').trim().split(/\r?\n/).pop();
  return out || '';
}

async function autoScan() {
  const roots = [];
  const home = os.homedir();
  for (const base of [path.join(home, 'Downloads'), path.join(home, 'Desktop'), path.join(home, 'Documents'), home]) {
    if (isDir(base)) roots.push(base);
  }
  for (const drive of ['C:\\', 'D:\\', 'E:\\', 'F:\\']) {
    if (isDir(drive)) roots.push(drive);
  }
  const found = { larp: [], game: [] };
  const seen = new Set();
  const maxDepth = 3;

  function walk(dir, depth) {
    if (depth > maxDepth || found.larp.length >= 8 || seen.has(dir)) return;
    seen.add(dir);
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = path.join(dir, e.name);
      if (e.name === 'bin' && isFile(path.join(full, 'larp.exe'))) {
        const root = path.dirname(full);
        if (!found.larp.includes(root)) found.larp.push(root);
        continue;
      }
      if (isFile(path.join(full, GAME_EXE_NAME))) {
        if (!found.game.includes(full)) found.game.push(full);
        continue;
      }
      if (/^(Windows|Program Files|Program Files \(x86\)|ProgramData|\$Recycle\.Bin|System Volume Information|node_modules|AppData)$/i.test(e.name)) continue;
      walk(full, depth + 1);
    }
  }

  for (const r of roots) walk(r, 0);
  return found;
}

async function openTarget(target) {
  const map = {
    larp: cfg.larpDir,
    game: cfg.gameDir,
    logs: cfg.larpDir ? path.join(cfg.larpDir, 'logs') : '',
    cache: cfg.larpDir ? path.join(cfg.larpDir, 'cache') : '',
    data: cfg.larpDir ? path.join(cfg.larpDir, 'data') : '',
    dataDir: DATA_DIR,
    downloads: resolveDownloadDir(),
    graphicsSettings: 'ms-settings:display-advancedgraphics'
  };
  const p = map[target] || target;
  if (!p) return { ok: false, error: '路径为空。' };
  if (p.startsWith('ms-settings:')) {
    spawn('cmd.exe', ['/c', 'start', '', p], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    return { ok: true };
  }
  if (/^https?:\/\//i.test(p)) {
    spawn('cmd.exe', ['/c', 'start', '', p], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    return { ok: true };
  }
  if (!fs.existsSync(p)) return { ok: false, error: '路径不存在：' + p };
  spawn('explorer.exe', [p], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  return { ok: true };
}

/* ---------------- 更新检测 ---------------- */

function parseVersion(str) {
  if (!str) return null;
  const m = String(str).match(/v?(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)];
}

function compareVersion(a, b) {
  for (let i = 0; i < 3; i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

function localVersionInfo() {
  const dir = cfg.larpDir || '';
  const buildTxt = dir ? path.join(dir, 'BUILD.txt') : '';
  let build = '';
  if (buildTxt && isFile(buildTxt)) {
    try { build = fs.readFileSync(buildTxt, 'utf8').split(/\r?\n/)[0] || ''; } catch (_) { /* ignore */ }
  }
  return { build, version: parseVersion(build) };
}

function httpsRequest(urlStr, redirects) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.get(u, {
      headers: { 'User-Agent': 'larp-launcher', 'Accept': 'application/vnd.github+json' },
      timeout: 20000
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if ((redirects || 0) >= 5) return reject(new Error('重定向次数过多'));
        return resolve(httpsRequest(new URL(res.headers.location, u).href, (redirects || 0) + 1));
      }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

async function fetchLatestRelease(source) {
  const res = await httpsRequest(source.api, 0);
  if (res.statusCode !== 200) throw new Error('GitHub 返回状态 ' + res.statusCode);
  const chunks = [];
  for await (const c of res) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function selectAsset(source, rel) {
  const assets = rel.assets || [];
  if (source.id === 'delusionfix') {
    const g8 = assets.find((a) => /^DelusionFix8GB\.zip$/i.test(a.name));
    if (g8) return g8;
    return assets.find((a) => /^DelusionFix\.zip$/i.test(a.name)) || null;
  }
  const upd = assets.find((a) => /windows-UPDATE\.zip$/i.test(a.name) && !/amd/i.test(a.name));
  if (upd) return upd;
  return assets.find((a) => /windows-FULL\.zip$/i.test(a.name) && !/amd/i.test(a.name)) || null;
}

function resolveDownloadDir() {
  // 包内可移植目录：外壳/运行包根目录（与 launcher 同级）下的「更新下载」
  const dir = path.join(path.dirname(ROOT), DOWNLOAD_DIR_NAME);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function checkSource(source, local) {
  let rel;
  try {
    rel = await fetchLatestRelease(source);
  } catch (e) {
    return {
      id: source.id, label: source.label, role: source.role, url: source.url,
      releases: source.releases, note: source.note, status: 'error',
      message: '检测失败：' + e.message, tag: '', version: '', publishedAt: '',
      hasUpdate: false, asset: null
    };
  }
  const latestVer = parseVersion(rel.tag_name);
  const asset = selectAsset(source, rel);
  let status = 'up-to-date';
  let hasUpdate = false;
  let message = '';
  if (source.id === PRIMARY_SOURCE) {
    if (!latestVer) { status = 'error'; message = '无法解析最新版本号'; }
    else if (!local.version) { status = 'unknown'; message = '未能读取本地 BUILD.txt 版本号'; }
    else if (compareVersion(latestVer, local.version) > 0) { status = 'available'; hasUpdate = true; }
  } else {
    status = 'branch';
    message = '可选修复分支，版本号与本体独立，按需手动下载。';
  }
  return {
    id: source.id, label: source.label, role: source.role, url: source.url,
    releases: source.releases, note: source.note, status, message,
    tag: rel.tag_name,
    version: latestVer ? latestVer.join('.') : rel.tag_name,
    publishedAt: rel.published_at || '',
    hasUpdate,
    asset: asset ? { name: asset.name, size: asset.size, url: asset.browser_download_url } : null
  };
}

async function checkUpdate() {
  const local = localVersionInfo();
  const sources = [];
  for (const src of UPDATE_SOURCES) sources.push(await checkSource(src, local));
  state.update = {
    localBuild: local.build,
    localVersion: local.version ? local.version.join('.') : '未知',
    primary: PRIMARY_SOURCE,
    sources
  };
  return state.update;
}

function downloadUpdate(sourceId) {
  const list = (state.update && state.update.sources) || [];
  const src = list.find((s) => s.id === sourceId) || list[0];
  if (!src || !src.asset) return { ok: false, error: '没有可下载的安装包。' };
  if (src.status === 'downloading') return { ok: true, started: true };

  const dir = resolveDownloadDir();
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, src.asset.name);
  src.status = 'downloading';
  src.percent = 0;
  src.path = dest;
  src.message = '正在下载 ' + src.asset.name + ' …';
  state.update.downloadingId = src.id;

  (async () => {
    try {
      const res = await httpsRequest(src.asset.url, 0);
      if (res.statusCode !== 200) throw new Error('下载状态 ' + res.statusCode);
      const total = parseInt(res.headers['content-length'] || '0', 10) || src.asset.size || 0;
      const out = fs.createWriteStream(dest);
      let received = 0;
      res.on('data', (c) => {
        received += c.length;
        src.percent = total ? Math.min(99, Math.round((received / total) * 100)) : 0;
      });
      res.pipe(out);
      await new Promise((resolve, reject) => {
        out.on('finish', resolve);
        out.on('error', reject);
        res.on('error', reject);
      });
      src.status = 'done';
      src.percent = 100;
      src.message = '下载完成';
      src.path = dest;
      src.sizeBytes = fs.statSync(dest).size;
    } catch (e) {
      src.status = 'error';
      src.message = '下载失败：' + e.message;
    }
  })();
  return { ok: true, started: true };
}

async function cleanCache() {
  const cache = cfg.larpDir ? path.join(cfg.larpDir, 'cache') : '';
  if (!cache || !isDir(cache)) return { ok: false, error: '没有找到 cache 文件夹（' + (cache || '未设置运行目录') + '）' };
  if (state.proc) return { ok: false, error: '请先退出游戏再清理缓存。' };
  try {
    fs.rmSync(cache, { recursive: true, force: true });
    fs.mkdirSync(cache, { recursive: true });
    pushLog('sys', '[启动器] 已清理着色器缓存：' + cache);
    return { ok: true, message: '已清理：' + cache };
  } catch (e) {
    return { ok: false, error: '清理失败：' + e.message };
  }
}

async function zipLogs() {
  const exe = larpExePath();
  if (!exe) return { ok: false, error: '未找到 larp.exe。' };
  const r = await run(exe, ['zip-logs'], {
    timeout: 60000,
    cwd: cfg.larpDir || undefined,
    env: Object.assign({}, process.env, {
      LARP_GAME_DIR: cfg.gameDir || '',
      LARP_CACHE_DIR: cfg.larpDir ? path.join(cfg.larpDir, 'cache') : '',
      LARP_DATA_DIR: cfg.larpDir ? path.join(cfg.larpDir, 'data') : ''
    })
  });
  const text = ((r.stdout || '') + (r.stderr || '')).trim();
  const m = text.match(/[A-Za-z]:\\[^\r\n]*?\.zip/i);
  return { ok: r.ok, message: text || '已生成日志包', path: m ? m[0] : '' };
}

async function nvSet(mb, remove) {
  const exe = larpExePath();
  if (!exe) return { ok: false, error: '未找到 larp.exe。' };
  const argList = remove ? 'nv-profile","--remove' : 'nv-profile","--mb","' + String(mb) + '"';
  const script =
    'try { $p = Start-Process -FilePath "' + exe.replace(/"/g, '') + '" -ArgumentList "' + argList +
    '" -Verb RunAs -PassThru -Wait -WindowStyle Hidden; exit $p.ExitCode } catch { Write-Error $_.Exception.Message; exit 1 }';
  const r = await ps(script);
  if (!r.ok) return { ok: false, error: (r.stderr || r.stdout || '提权被取消或执行失败').trim() };
  return { ok: true, message: remove ? '已移除 NVIDIA「Larp (shader heap)」配置。' : '已设置为 ' + mb + ' MiB，建议重启一次游戏。' };
}

/* ------------------------------------------------------------------ */
/* options.ini                                                        */
/* ------------------------------------------------------------------ */

function optionsIniPath() {
  return cfg.larpDir ? path.join(cfg.larpDir, 'options.ini') : '';
}

function readOptionsIni() {
  const p = optionsIniPath();
  if (!p || !isFile(p)) return { ok: false, error: '未找到 options.ini（直连模式下由启动器接管，可忽略）', text: '' };
  try {
    return { ok: true, text: fs.readFileSync(p, 'utf8'), path: p };
  } catch (e) {
    return { ok: false, error: e.message, text: '' };
  }
}

function writeOptionsIni(text) {
  const p = optionsIniPath();
  if (!p) return { ok: false, error: '未设置运行目录。' };
  try {
    fs.writeFileSync(p, text, 'utf8');
    return { ok: true, path: p };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/* ------------------------------------------------------------------ */
/* HTTP                                                               */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, obj, code) {
  const body = JSON.stringify(obj);
  res.writeHead(code || 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 2 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (_) { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;

  try {
    if (p.startsWith('/api/')) {
      state.lastPing = Date.now();

      if (p === '/api/ping') return sendJson(res, { ok: true });

      if (p === '/api/state') return sendJson(res, { ok: true, state: await buildState() });

      if (p === '/api/config' && req.method === 'POST') {
        const body = await readBody(req);
        for (const [k, v] of Object.entries(body || {})) {
          if (k in DEFAULTS || k === 'extraEnv') cfg[k] = v;
        }
        saveConfig();
        syncGameDirTxt();
        gpuCache.at = 0;
        return sendJson(res, { ok: true, state: await buildState() });
      }

      if (p === '/api/browse') {
        const body = await readBody(req);
        const picked = await pickFolder(body.kind === 'game' ? '选择游戏目录（包含 game_scarlett_master.exe）' : '选择 Larp 运行目录（包含 bin\\larp.exe）');
        if (!picked) return sendJson(res, { ok: false, cancelled: true });
        if (body.kind === 'game') cfg.gameDir = picked;
        else cfg.larpDir = picked;
        saveConfig();
        return sendJson(res, { ok: true, path: picked, state: await buildState() });
      }

      if (p === '/api/autoscan') {
        const found = await autoScan();
        return sendJson(res, { ok: true, found });
      }

      if (p === '/api/plan') {
        const plan = buildLaunch();
        return sendJson(res, { ok: true, display: plan.display, method: plan.method, cwd: plan.cwd, warnings: plan.warnings });
      }

      if (p === '/api/launch') {
        const body = await readBody(req);
        const r = await launch(!!body.dryRun);
        return sendJson(res, r);
      }

      if (p === '/api/stop') return sendJson(res, stopGame());

      if (p === '/api/log') {
        const since = parseInt(url.searchParams.get('since') || '0', 10);
        return sendJson(res, {
          ok: true,
          lines: state.log.slice(since),
          total: state.log.length,
          running: !!state.proc,
          hints: state.hints,
          lastExit: state.lastExit
        });
      }

      if (p === '/api/clearlog') {
        state.log = [];
        state.hints = [];
        state.lastExit = null;
        return sendJson(res, { ok: true });
      }

      if (p === '/api/nv') {
        const body = await readBody(req);
        if (body.action === 'set') return sendJson(res, await nvSet(body.mb || 2048, false));
        if (body.action === 'remove') return sendJson(res, await nvSet(0, true));
        return sendJson(res, { ok: true, status: await nvStatus() });
      }

      if (p === '/api/cleancache') return sendJson(res, await cleanCache());
      if (p === '/api/ziplogs') return sendJson(res, await zipLogs());
      if (p === '/api/open') {
        const body = await readBody(req);
        return sendJson(res, await openTarget(body.target));
      }

      if (p === '/api/optionsini') {
        if (req.method === 'POST') {
          const body = await readBody(req);
          return sendJson(res, writeOptionsIni(body.text || ''));
        }
        return sendJson(res, readOptionsIni());
      }

      if (p === '/api/update') {
        if (!state.update) await checkUpdate();
        return sendJson(res, { ok: true, update: state.update });
      }

      if (p === '/api/update/check') {
        const u = await checkUpdate();
        return sendJson(res, { ok: true, update: u });
      }

      if (p === '/api/update/download') {
        const body = await readBody(req);
        const r = downloadUpdate(body.sourceId);
        return sendJson(res, r);
      }

      if (p === '/api/quit') {
        sendJson(res, { ok: true });
        setTimeout(() => process.exit(0), 300);
        return;
      }

      return sendJson(res, { ok: false, error: '未知接口：' + p }, 404);
    }

    // 静态资源
    let rel = p === '/' ? '/index.html' : p;
    const file = path.join(WEB, path.normalize(rel).replace(/^([/\\])+/, ''));
    if (!file.startsWith(WEB)) {
      res.writeHead(403);
      return res.end('forbidden');
    }
    if (!isFile(file)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('未找到：' + rel);
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    sendJson(res, { ok: false, error: String((e && e.message) || e) }, 500);
  }
});

/* ------------------------------------------------------------------ */
/* 启动                                                               */
/* ------------------------------------------------------------------ */

function findBrowser() {
  const cands = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe')
  ];
  return cands.find((c) => isFile(c)) || '';
}

function openWindow(port) {
  const url = 'http://127.0.0.1:' + port + '/';
  const browser = findBrowser();
  ensureDir(PROFILE_DIR);
  // 专用配置目录首次启动会弹 Edge 欢迎向导，放一个 First Run 标记跳过它
  try {
    const sentinel = path.join(PROFILE_DIR, 'First Run');
    if (!fs.existsSync(sentinel)) fs.writeFileSync(sentinel, '');
  } catch (_) { /* ignore */ }
  if (browser) {
    const child = spawn(
      browser,
      [
        '--app=' + url,
        '--window-size=1280,860',
        '--user-data-dir=' + PROFILE_DIR,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-mode',
        '--no-service-autorun',
        '--disable-features=Translate,msEdgeTranslate',
        '--disable-sync',
        '--lang=zh-CN'
      ],
      { windowsHide: false, detached: true, stdio: 'ignore' }
    );
    child.on('error', () => {});
    // 应用窗口关闭（Edge 主进程退出）后，连带退出本地服务，避免 node 残留导致下次双击打不开
    child.on('exit', () => { try { process.exit(0); } catch (_) { /* ignore */ } });
    child.unref();
    return true;
  }
  spawn('cmd.exe', ['/c', 'start', '', url], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  return false;
}

server.listen(0, '127.0.0.1', () => {
  state.port = server.address().port;
  state.lastPing = Date.now();
  console.log('[larp-launcher] 服务已启动：http://127.0.0.1:' + state.port);
  if (!process.env.LARP_LAUNCHER_NO_OPEN) openWindow(state.port);

  // 窗口关闭后自动退出：界面每 5 秒心跳一次，5 分钟没有任何心跳才退出
  setInterval(() => {
    if (state.proc) return;
    if (Date.now() - state.lastPing > 300000) {
      console.log('[larp-launcher] 界面已关闭，退出。');
      process.exit(0);
    }
  }, 15000);
});

process.on('uncaughtException', (e) => {
  console.error('[larp-launcher] 未捕获异常：', e);
});
