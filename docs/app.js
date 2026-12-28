'use strict';
/* IoT Sensor Hub 網頁端：Web Serial 連線、資料解析、卡片顯示、趨勢圖、CSV、LED 控制 */

// ---------- 小工具 ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const pad2 = n => String(n).padStart(2, '0');
const fmtDate = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fmtTime = d => `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

// ---------- 狀態 ----------
const state = {
  port: null, reader: null, writer: null,
  readClosed: null, writeClosed: null,
  connected: false,
  ctlEnabled: false,           // 雙向控制是否啟用
  leds: { R: null, G: null, B: null },  // 以 Arduino 回報為準，null = 未知
  pending: { R: false, G: false, B: false },
  records: [],                 // {t, ao, dO, dhtT, dhtH, ds1, ds2}
  metric: 'dhtT',              // 趨勢圖目前選擇的感測資料
  windowMin: 10,               // 趨勢圖時間範圍 (分鐘)
};
const MAX_RECORDS = 200000;

// ---------- 連線訊息 ----------
const logEls = $$('[data-log]');
const logLines = [];
function log(msg) {
  const line = `${fmtTime(new Date())}  ${msg}`;
  logLines.push(line);
  if (logLines.length > 300) logLines.shift();
  const text = logLines.join('\n');
  for (const el of logEls) {
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
    el.textContent = text;
    if (atBottom) el.scrollTop = el.scrollHeight;
  }
}

// ---------- 分頁切換 ----------
$$('.tab').forEach(btn => btn.addEventListener('click', () => {
  $$('.tab').forEach(b => { b.classList.toggle('active', b === btn); b.setAttribute('aria-selected', b === btn); });
  $$('.panel').forEach(p => { const on = p.id === btn.dataset.tab; p.classList.toggle('active', on); p.hidden = !on; });
  if (btn.dataset.tab === 'tab1') renderCards();
  if (btn.dataset.tab === 'tab2') drawChart();
}));

// ---------- UI 更新 ----------
function updateUi() {
  const b = $('#badgeConn');
  b.textContent = state.connected ? '已連線' : '未連線';
  b.className = 'badge ' + (state.connected ? 'on' : 'off');
  const c = $('#badgeCtl');
  c.textContent = '雙向控制：' + (state.ctlEnabled ? '啟用' : '停止');
  c.className = 'badge ' + (state.ctlEnabled ? 'on' : 'off');

  $('#btnConnect').disabled = state.connected;
  $('#btnDisconnect').disabled = !state.connected;
  $('#baud').disabled = state.connected;

  $('#btnCtl').textContent = state.ctlEnabled ? '停止雙向控制' : '啟用雙向控制';
  $('#btnCtl').disabled = !state.connected;
  $('#ctlText').textContent = state.ctlEnabled
    ? '目前：啟用（可由網頁控制 LED）'
    : '目前：停止（僅接收資料，無法控制 LED）';

  const hasData = state.records.length > 0;
  $('#btnCsv').disabled = !hasData;
  $('#btnClear').disabled = !hasData;
  $('#recCount').textContent = state.records.length;

  const canCtl = state.connected && state.ctlEnabled;
  $('#ctlHint').hidden = canCtl || !state.connected;
  $$('.led-btn').forEach(btn => {
    const ch = btn.dataset.ch;
    btn.disabled = !canCtl || state.pending[ch];
    btn.classList.toggle('on', state.leds[ch] === 1);
    btn.classList.toggle('pending', state.pending[ch]);
    $('#st_' + ch).textContent = state.leds[ch] === null ? '—' : (state.leds[ch] ? 'ON' : 'OFF');
  });
  for (const ch of ['R', 'G', 'B']) {
    const v = state.leds[ch];
    $('#lv_' + ch).textContent = v === null ? '—' : (v ? 'HIGH (5V)' : 'LOW (0V)');
    const lp = $('#lp_' + ch);
    lp.textContent = v === null ? '—' : (v ? '亮' : '滅');
    lp.className = v === null ? '' : (v ? 'is-on' : 'is-off');
  }
}

// ---------- 分頁 1：感測器卡片 ----------
const fx = (v, d) => (v === null || v === undefined || Number.isNaN(v)) ? '—' : v.toFixed(d);

// 與約 1 分鐘前的數值比較，回傳「↑ 0.3 °C vs 1 分鐘前」
function deltaText(key, dec, unit) {
  const rs = state.records;
  if (rs.length < 2) return '';
  const last = rs[rs.length - 1];
  const cur = last[key];
  if (cur === null || cur === undefined) return '';
  const target = last.t - 60000;
  let ref = null, full = false;
  for (let i = rs.length - 2; i >= 0; i--) {
    const v = rs[i][key];
    if (v !== null && v !== undefined) ref = v;
    if (rs[i].t <= target) { full = true; break; }
  }
  if (ref === null) return '';
  const d = cur - ref;
  const arrow = Math.abs(d) < Math.pow(10, -dec) / 2 ? '→' : (d > 0 ? '↑' : '↓');
  return `${arrow} ${Math.abs(d).toFixed(dec)}${unit ? ' ' + unit : ''} vs ${full ? '1 分鐘前' : '起始'}`;
}

// 膠囊圓柱圖：取最近 n 筆 AO
function renderBars(el, vals) {
  const valid = vals.filter(v => v !== null);
  const min = Math.min(...valid), max = Math.max(...valid);
  el.innerHTML = vals.map(v => {
    const h = v === null ? 0 : (max === min ? 55 : 22 + 78 * (v - min) / (max - min));
    return `<span class="bar"><i style="height:${h}%"></i></span>`;
  }).join('');
}

// 迷你折線：取最近 n 筆
function renderSpark(el, vals, color) {
  const pts = vals.filter(v => v !== null);
  const w = el.clientWidth, h = el.clientHeight;
  if (pts.length < 2 || !w) { el.innerHTML = ''; return; }
  const min = Math.min(...pts), max = Math.max(...pts), rng = (max - min) || 1;
  const pad = 5;
  const xy = (v, i) => [pad + i / (pts.length - 1) * (w - pad * 2), pad + (1 - (v - min) / rng) * (h - pad * 2)];
  const path = pts.map((v, i) => { const [x, y] = xy(v, i); return (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1); }).join(' ');
  const [ex, ey] = xy(pts[pts.length - 1], pts.length - 1);
  el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <path d="${path}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="4" fill="${color}"/></svg>`;
}

function renderCards() {
  const rs = state.records;
  if ($('#tab1').hidden || !rs.length) return;
  const r = rs[rs.length - 1];

  // 光敏
  $('#v_ao').textContent = r.ao;
  $('#v_do').textContent = r.dO ? 'HIGH' : 'LOW';
  $('#d_ao').textContent = deltaText('ao', 0, '');
  const recent = rs.filter(x => x.t >= r.t - 60000).map(x => x.ao);
  $('#ao_max').textContent = Math.max(...recent);
  $('#ao_min').textContent = Math.min(...recent);
  $('#ao_avg').textContent = Math.round(recent.reduce((a, b) => a + b, 0) / recent.length);
  const barsN = $('#barsAo').clientWidth > 280 ? 16 : 12;
  const tail = rs.slice(-barsN).map(x => x.ao);
  while (tail.length < barsN) tail.unshift(null);
  renderBars($('#barsAo'), tail);

  // 濕度圓環
  $('#v_dhtH').textContent = fx(r.dhtH, 0);
  $('#d_dhtH').textContent = deltaText('dhtH', 1, '%');
  const pct = r.dhtH === null ? 0 : Math.max(0, Math.min(100, r.dhtH));
  $('#ringFg').style.strokeDashoffset = (351.86 * (1 - pct / 100)).toFixed(2);

  // 三張溫度卡
  const spec = [['dhtT', 'DhtT', 1], ['ds1', 'Ds1', 2], ['ds2', 'Ds2', 2]];
  for (const [key, id, dec] of spec) {
    $('#v_' + key).textContent = fx(r[key], dec);
    $('#d_' + key).textContent = deltaText(key, dec, '°C');
    renderSpark($('#sp' + id), rs.slice(-60).map(x => x[key]), 'currentColor');
  }
}

// ---------- 資料解析 ----------
const num = s => (s === 'NA' || s === '' || s === undefined) ? null : Number(s);

function setLeds(r, g, b) {
  state.leds.R = r; state.leds.G = g; state.leds.B = b;
  state.pending = { R: false, G: false, B: false };
}

function handleLine(line) {
  line = line.trim();
  if (!line) return;
  if (line.startsWith('D,')) {
    const p = line.split(',');
    if (p.length !== 11) { log('資料欄位數不符，已略過: ' + line); return; }
    const rec = {
      t: Date.now(), ao: Number(p[2]), dO: Number(p[3]),
      dhtT: num(p[4]), dhtH: num(p[5]), ds1: num(p[6]), ds2: num(p[7]),
    };
    state.records.push(rec);
    if (state.records.length > MAX_RECORDS) state.records.shift();
    setLeds(Number(p[8]), Number(p[9]), Number(p[10]));
    updateUi();
    renderCards();
    if (!$('#tab2').hidden) drawChart();
  } else if (line.startsWith('S,')) {
    const p = line.split(',');
    if (p.length === 4) { setLeds(Number(p[1]), Number(p[2]), Number(p[3])); updateUi(); }
    log('<- ' + line);
  } else {
    log('<- ' + line);   // [BOOT] [INFO] [WARN] [CMD] 等程式運作訊息
  }
}

// ---------- Web Serial ----------
async function connect() {
  if (!('serial' in navigator)) { log('此瀏覽器不支援 Web Serial'); return; }
  try {
    state.port = await navigator.serial.requestPort();
    const baudRate = Number($('#baud').value);
    await state.port.open({ baudRate });
    log(`序列埠已開啟，速率 ${baudRate}`);

    const dec = new TextDecoderStream();
    state.readClosed = state.port.readable.pipeTo(dec.writable).catch(() => {});
    state.reader = dec.readable.getReader();

    const enc = new TextEncoderStream();
    state.writeClosed = enc.readable.pipeTo(state.port.writable).catch(() => {});
    state.writer = enc.writable.getWriter();

    state.connected = true;
    state.leds = { R: null, G: null, B: null };
    updateUi();
    log('等待 Arduino 重啟（約 2 秒）…');
    readLoop();
  } catch (e) {
    log('連線失敗: ' + (e && e.message ? e.message : e));
    state.connected = false;
    updateUi();
  }
}

async function readLoop() {
  let buf = '';
  try {
    while (true) {
      const { value, done } = await state.reader.read();
      if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        handleLine(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
      if (buf.length > 2000) buf = '';   // 防止異常資料塞爆緩衝
    }
  } catch (e) {
    log('讀取中斷: ' + (e && e.message ? e.message : e));
  } finally {
    if (state.connected) await disconnect(true);
  }
}

async function disconnect(fromLoop = false) {
  const wasConnected = state.connected;
  state.connected = false;
  state.ctlEnabled = false;
  try { if (state.reader && !fromLoop) await state.reader.cancel(); } catch (_) {}
  try { if (state.reader) state.reader.releaseLock(); } catch (_) {}
  try { if (state.writer) await state.writer.close(); } catch (_) {}
  try { await state.readClosed; } catch (_) {}
  try { await state.writeClosed; } catch (_) {}
  try { if (state.port) await state.port.close(); } catch (_) {}
  state.port = state.reader = state.writer = null;
  state.pending = { R: false, G: false, B: false };
  if (wasConnected) log('序列埠已關閉');
  updateUi();
}

async function sendCmd(cmd) {
  if (!state.connected || !state.writer) return;
  try {
    await state.writer.write(cmd + '\n');
    log('-> ' + cmd);
  } catch (e) {
    log('傳送失敗: ' + (e && e.message ? e.message : e));
  }
}

if ('serial' in navigator) {
  navigator.serial.addEventListener('disconnect', () => { log('偵測到 USB 已拔除'); if (state.connected) disconnect(true); });
} else {
  $('#unsupported').hidden = false;
  $('#btnConnect').disabled = true;
}

// ---------- 按鈕事件 ----------
$('#btnConnect').addEventListener('click', connect);
$('#btnDisconnect').addEventListener('click', () => disconnect(false));

function toggleCtl() {
  if (!state.connected) return;
  state.ctlEnabled = !state.ctlEnabled;
  log('雙向控制：' + (state.ctlEnabled ? '已啟用' : '已停止'));
  if (state.ctlEnabled) sendCmd('?');   // 啟用時向 Arduino 同步 LED 狀態
  updateUi();
}
$('#btnCtl').addEventListener('click', toggleCtl);
$('#btnCtlQuick').addEventListener('click', toggleCtl);

$$('.led-btn').forEach(btn => btn.addEventListener('click', () => {
  const ch = btn.dataset.ch;
  if (!state.connected || !state.ctlEnabled) return;
  const next = state.leds[ch] === 1 ? 0 : 1;      // 目前亮就關，其餘情況就開
  state.pending[ch] = true;
  updateUi();
  sendCmd(ch + next);
  setTimeout(() => { if (state.pending[ch]) { state.pending[ch] = false; log(`${ch} 未收到 Arduino 回報`); updateUi(); } }, 3000);
}));

// ---------- CSV ----------
$('#btnCsv').addEventListener('click', () => {
  const head = '日期,時間,光敏AO,光敏DO,DHT溫度,濕度,ds1溫度,ds2溫度';
  const cell = v => v === null ? '' : v;
  const rows = state.records.map(r => {
    const d = new Date(r.t);
    return [fmtDate(d), fmtTime(d), r.ao, r.dO, cell(r.dhtT), cell(r.dhtH), cell(r.ds1), cell(r.ds2)].join(',');
  });
  const blob = new Blob(['\ufeff' + head + '\n' + rows.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
  const now = new Date();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `sensor_${fmtDate(now)}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  log(`已下載 CSV，共 ${rows.length} 筆`);
});
$('#btnClear').addEventListener('click', () => {
  if (!confirm('確定清除所有已記錄的資料？（尚未下載的 CSV 將無法復原）')) return;
  state.records = [];
  for (const id of ['v_ao', 'v_do', 'ao_max', 'ao_min', 'ao_avg', 'v_dhtH', 'v_dhtT', 'v_ds1', 'v_ds2']) $('#' + id).textContent = '—';
  for (const id of ['d_ao', 'd_dhtH', 'd_dhtT', 'd_ds1', 'd_ds2']) $('#' + id).textContent = '';
  for (const id of ['barsAo', 'spDhtT', 'spDs1', 'spDs2']) $('#' + id).innerHTML = '';
  $('#ringFg').style.strokeDashoffset = '351.86';
  updateUi(); drawChart();
  log('已清除資料');
});

// ---------- 趨勢圖 ----------
const METRICS = {
  ao:   { label: '光敏 AO',    unit: '',   key: 'ao',   color: '#2f6fed', dec: 0, fixed: null },
  do:   { label: '光敏 DO',    unit: '',   key: 'dO',   color: '#8250df', dec: 0, fixed: [0, 1] },
  dhtT: { label: 'DHT 溫度',   unit: '°C', key: 'dhtT', color: '#e5372b', dec: 1, fixed: null },
  dhtH: { label: 'DHT 濕度',   unit: '%',  key: 'dhtH', color: '#0b6bcb', dec: 1, fixed: null },
  ds1:  { label: 'DS18B20 #1', unit: '°C', key: 'ds1',  color: '#d4720a', dec: 2, fixed: null },
  ds2:  { label: 'DS18B20 #2', unit: '°C', key: 'ds2',  color: '#1f9d55', dec: 2, fixed: null },
};
const VIEWS = {
  ao: ['ao'], do: ['do'], dhtT: ['dhtT'], dhtH: ['dhtH'], ds1: ['ds1'], ds2: ['ds2'],
  temps: ['dhtT', 'ds1', 'ds2'],
};

$$('#chipMetric .chip').forEach(btn => btn.addEventListener('click', () => {
  state.metric = btn.dataset.m;
  $$('#chipMetric .chip').forEach(b => b.classList.toggle('active', b === btn));
  drawChart();
}));
$$('#segWindow button').forEach(btn => btn.addEventListener('click', () => {
  state.windowMin = Number(btn.dataset.w);
  $$('#segWindow button').forEach(b => b.classList.toggle('active', b === btn));
  drawChart();
}));

const canvas = $('#chart');
const ctx = canvas.getContext('2d');
let hoverX = null;

function niceTicks(min, max, count = 5) {
  if (min === max) { min -= 1; max += 1; }
  const raw = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
  return { lo, hi, ticks, step };
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
}

function drawChart() {
  const wrap = canvas.parentElement;
  const dpr = window.devicePixelRatio || 1;
  const W = wrap.clientWidth, H = wrap.clientHeight;
  if (!W || !H) return;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const view = VIEWS[state.metric];
  const winMs = state.windowMin * 60000;
  const last = state.records.length ? state.records[state.records.length - 1].t : Date.now();
  const tEnd = state.connected ? Date.now() : last;
  // 資料不足所選時間範圍時，X 軸從第一筆資料開始 (至少 60 秒)，累積滿後才變成固定視窗滑動
  const first = state.records.length ? state.records[0].t : tEnd;
  const tStart = Math.min(Math.max(tEnd - winMs, first), tEnd - 60000);
  const span = tEnd - tStart;
  const data = state.records.filter(r => r.t >= tStart);
  const single = view.length === 1 ? METRICS[view[0]] : null;

  // 標題、現值、圖例
  $('#chTitle').textContent = single ? `${single.label}${single.unit ? ' (' + single.unit + ')' : ''}` : '三組溫度比較 (°C)';
  const lastRec = data.length ? data[data.length - 1] : null;
  if (single) {
    $('#chNow').hidden = false; $('#chDelta').hidden = false;
    $('#chNow').textContent = lastRec ? fx(lastRec[single.key], single.dec) + (single.unit ? ' ' + single.unit : '') : '—';
    $('#chDelta').textContent = deltaText(single.key, single.dec, single.unit);
  } else {
    $('#chNow').hidden = true; $('#chDelta').hidden = true;
  }
  $('#legend').innerHTML = view.map(k => {
    const mk = METRICS[k];
    const v = lastRec ? lastRec[mk.key] : null;
    return `<span><i style="background:${mk.color}"></i>${mk.label}　${v === null || v === undefined ? '—' : v.toFixed(mk.dec) + (mk.unit ? ' ' + mk.unit : '')}</span>`;
  }).join('');

  // 統計：所選時間範圍內
  const all = [];
  for (const k of view) for (const r of data) { const v = r[METRICS[k].key]; if (v !== null && v !== undefined) all.push(v); }
  const sd = single ? single.dec : 1;
  $('#st_max').textContent = all.length ? Math.max(...all).toFixed(sd) : '—';
  $('#st_min').textContent = all.length ? Math.min(...all).toFixed(sd) : '—';
  $('#st_avg').textContent = all.length ? (all.reduce((a, b) => a + b, 0) / all.length).toFixed(sd) : '—';
  $('#st_n').textContent = data.length;

  // Y 軸範圍：依目前顯示的資料自動調整
  const fixed = single ? single.fixed : null;
  let ymin = Infinity, ymax = -Infinity;
  for (const v of all) { if (v < ymin) ymin = v; if (v > ymax) ymax = v; }
  let ticks;
  if (fixed) { ymin = fixed[0]; ymax = fixed[1]; ticks = { lo: 0, hi: 1, ticks: [0, 1], step: 1 }; }
  else {
    if (!isFinite(ymin)) { ymin = 0; ymax = 1; }
    const padv = (ymax - ymin) * 0.12 || 1;
    ticks = niceTicks(ymin - padv, ymax + padv, 4);
  }

  const m = { l: 44, r: 16, t: 12, b: 28 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;
  const X = t => m.l + (t - tStart) / span * pw;
  const Y = v => m.t + (1 - (v - ticks.lo) / (ticks.hi - ticks.lo)) * ph;
  const muted = css('--muted'), grid = css('--grid'), cardBg = css('--card');

  ctx.font = '12px system-ui, "Noto Sans TC", sans-serif';
  // 橫向虛線格線與 Y 刻度
  ctx.fillStyle = muted; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  const dec = ticks.step < 1 ? (ticks.step < 0.1 ? 2 : 1) : 0;
  ctx.lineWidth = 1; ctx.setLineDash([3, 5]);
  for (const v of ticks.ticks) {
    const y = Y(v);
    ctx.strokeStyle = grid; ctx.beginPath(); ctx.moveTo(m.l, y); ctx.lineTo(W - m.r, y); ctx.stroke();
    ctx.fillText(v.toFixed(dec), m.l - 8, y);
  }
  ctx.setLineDash([]);

  // X 刻度（時間）：約 5 格；跨度 < 5 分鐘時用秒，否則取整分鐘
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  const showSec = span < 5 * 60000;
  // 標籤數量依圖寬決定，避免窄螢幕擠在一起（每個標籤至少預留約 90px / 62px）
  const maxTicks = Math.max(2, Math.min(6, Math.floor(pw / (showSec ? 90 : 62))));
  const cands = showSec ? [10, 15, 30, 60, 120, 300] : [1, 2, 5, 10, 15, 30, 60];
  const unitMs = showSec ? 1000 : 60000;
  const stepMs = (cands.find(c => span / (c * unitMs) <= maxTicks) || cands[cands.length - 1]) * unitMs;
  for (let t = Math.ceil(tStart / stepMs) * stepMs; t <= tEnd; t += stepMs) {
    const x = X(t);
    const d = new Date(t);
    ctx.fillStyle = muted;
    ctx.fillText(showSec ? fmtTime(d) : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`, x, m.t + ph + 8);
  }

  // 單一資料：平均值虛線
  if (single && all.length && !fixed) {
    const avg = all.reduce((a, b) => a + b, 0) / all.length;
    ctx.strokeStyle = muted; ctx.lineWidth = 1; ctx.setLineDash([5, 4]); ctx.globalAlpha = .7;
    ctx.beginPath(); ctx.moveTo(m.l, Y(avg)); ctx.lineTo(W - m.r, Y(avg)); ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 1;
  }

  // 折線（缺值處斷線；點太多時抽樣）
  const stride = Math.max(1, Math.floor(data.length / (pw * 1.5)));
  for (const k of view) {
    const mk = METRICS[k];
    const pts = [];
    for (let i = 0; i < data.length; i += stride) {
      const v = data[i][mk.key];
      pts.push(v === null || v === undefined ? null : [X(data[i].t), Y(v)]);
    }
    // 單一資料：下方淡色漸層面積
    if (single && pts.length > 1) {
      const g = ctx.createLinearGradient(0, m.t, 0, m.t + ph);
      g.addColorStop(0, hexA(mk.color, .18)); g.addColorStop(1, hexA(mk.color, 0));
      ctx.fillStyle = g;
      let seg = [];
      const flush = () => {
        if (seg.length > 1) {
          ctx.beginPath(); ctx.moveTo(seg[0][0], m.t + ph);
          for (const p of seg) ctx.lineTo(p[0], p[1]);
          ctx.lineTo(seg[seg.length - 1][0], m.t + ph); ctx.closePath(); ctx.fill();
        }
        seg = [];
      };
      for (const p of pts) { if (p === null) flush(); else seg.push(p); }
      flush();
    }
    ctx.strokeStyle = mk.color; ctx.lineWidth = 2.6; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath();
    let pen = false;
    for (const p of pts) {
      if (p === null) { pen = false; continue; }
      if (!pen) { ctx.moveTo(p[0], p[1]); pen = true; } else ctx.lineTo(p[0], p[1]);
    }
    ctx.stroke();
    // 最新點：實心圓 + 外圈
    const lp = [...pts].reverse().find(p => p !== null);
    if (lp) {
      ctx.fillStyle = cardBg; ctx.beginPath(); ctx.arc(lp[0], lp[1], 6.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = mk.color; ctx.beginPath(); ctx.arc(lp[0], lp[1], 4.5, 0, Math.PI * 2); ctx.fill();
    }
  }

  if (!data.length) {
    ctx.fillStyle = muted; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('尚無資料（請先連線）', m.l + pw / 2, m.t + ph / 2);
  }

  // 游標提示
  const tip = $('#tip');
  if (hoverX !== null && data.length) {
    const tt = tStart + (hoverX - m.l) / pw * span;
    let best = data[0];
    for (const r of data) if (Math.abs(r.t - tt) < Math.abs(best.t - tt)) best = r;
    const x = X(best.t);
    if (x >= m.l && x <= W - m.r) {
      ctx.strokeStyle = muted; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(x, m.t); ctx.lineTo(x, m.t + ph); ctx.stroke(); ctx.setLineDash([]);
      const parts = view.map(k => { const v = best[METRICS[k].key]; return `${METRICS[k].label} ${v === null ? 'NA' : v.toFixed(METRICS[k].dec)}${METRICS[k].unit}`; });
      tip.textContent = `${fmtTime(new Date(best.t))}　${parts.join('　')}`;
      tip.hidden = false;
      const tw = tip.offsetWidth;
      // 提示框預設放在游標右側，右側空間不足時改放左側，並限制在圖表範圍內
      let left = x + 12 + tw > W ? x - tw - 12 : x + 12;
      left = Math.max(4, Math.min(left, W - tw - 4));
      tip.style.left = left + 'px';
      tip.style.top = (m.t + 6) + 'px';
    } else tip.hidden = true;
  } else tip.hidden = true;
}

canvas.addEventListener('pointermove', e => { hoverX = e.clientX - canvas.getBoundingClientRect().left; drawChart(); });
canvas.addEventListener('pointerleave', () => { hoverX = null; drawChart(); });
window.addEventListener('resize', () => { if (!$('#tab2').hidden) drawChart(); else renderCards(); });
setInterval(() => { if (!$('#tab2').hidden && state.connected) drawChart(); }, 1000);  // 時間軸隨時間右移

// ---------- PWA ----------
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(e => log('Service Worker 註冊失敗: ' + e.message));
}

updateUi();
log('就緒。請按「連線」並選擇 Arduino Nano 的序列埠。');
