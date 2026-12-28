'use strict';
/* IoT Sensor Hub 網頁端：Web Serial 連線、資料解析、趨勢圖、CSV、LED 控制 */

// ---------- 小工具 ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const pad2 = n => String(n).padStart(2, '0');
const fmtDate = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fmtTime = d => `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;

// ---------- 狀態 ----------
const state = {
  port: null, reader: null, writer: null,
  readClosed: null, writeClosed: null,
  connected: false,
  ctlEnabled: false,           // 雙向控制是否啟用
  leds: { R: null, G: null, B: null },  // 以 Arduino 回報為準，null = 未知
  pending: { R: false, G: false, B: false },
  records: [],                 // {t:Date.now(), ao, dO, dhtT, dhtH, ds1, ds2}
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
  $('#ctlHint').hidden = canCtl || !state.connected ? true : false;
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

function showLatest(r) {
  const f = (v, d) => v === null ? 'NA' : v.toFixed(d);
  $('#v_ao').textContent = r.ao;
  $('#v_do').textContent = r.dO;
  $('#v_dhtT').textContent = f(r.dhtT, 1);
  $('#v_dhtH').textContent = f(r.dhtH, 1);
  $('#v_ds1').textContent = f(r.ds1, 2);
  $('#v_ds2').textContent = f(r.ds2, 2);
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
    showLatest(rec);
    updateUi();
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
  updateUi(); drawChart();
  log('已清除資料');
});

// ---------- 趨勢圖 ----------
const METRICS = {
  ao:   { label: '光敏 AO',        unit: '',   key: 'ao',   color: '#1f6feb', dec: 0, fixed: null },
  do:   { label: '光敏 DO',        unit: '',   key: 'dO',   color: '#8250df', dec: 0, fixed: [0, 1] },
  dhtT: { label: 'DHT 溫度',       unit: '°C', key: 'dhtT', color: '#e5372b', dec: 1, fixed: null },
  dhtH: { label: 'DHT 濕度',       unit: '%',  key: 'dhtH', color: '#0969da', dec: 1, fixed: null },
  ds1:  { label: 'DS18B20 #1',     unit: '°C', key: 'ds1',  color: '#d4720a', dec: 2, fixed: null },
  ds2:  { label: 'DS18B20 #2',     unit: '°C', key: 'ds2',  color: '#1a7f37', dec: 2, fixed: null },
};
const VIEWS = {
  ao: ['ao'], do: ['do'], dhtT: ['dhtT'], dhtH: ['dhtH'], ds1: ['ds1'], ds2: ['ds2'],
  temps: ['dhtT', 'ds1', 'ds2'],
};

const canvas = $('#chart');
const ctx = canvas.getContext('2d');
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
let hoverX = null;

function niceTicks(min, max, count = 5) {
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
  return { lo, hi, ticks, step };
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

  const view = VIEWS[$('#selMetric').value];
  const winMs = Number($('#selWindow').value) * 60000;
  const last = state.records.length ? state.records[state.records.length - 1].t : Date.now();
  const tEnd = state.connected ? Date.now() : last;
  // 資料不足所選時間範圍時，X 軸從第一筆資料開始 (至少 60 秒)，累積滿後才變成固定視窗滑動
  const first = state.records.length ? state.records[0].t : tEnd;
  const tStart = Math.min(Math.max(tEnd - winMs, first), tEnd - 60000);
  const span = tEnd - tStart;
  const data = state.records.filter(r => r.t >= tStart);

  // 圖例
  $('#legend').innerHTML = view.map(k => `<span><i style="background:${METRICS[k].color}"></i>${METRICS[k].label}${METRICS[k].unit ? ' (' + METRICS[k].unit + ')' : ''}</span>`).join('');

  // Y 軸範圍：依目前顯示的資料自動調整
  const fixed = view.length === 1 ? METRICS[view[0]].fixed : null;
  let ymin = Infinity, ymax = -Infinity;
  for (const k of view) for (const r of data) { const v = r[METRICS[k].key]; if (v !== null && v !== undefined) { if (v < ymin) ymin = v; if (v > ymax) ymax = v; } }
  let ticks;
  if (fixed) { ymin = fixed[0]; ymax = fixed[1]; ticks = { lo: 0, hi: 1, ticks: [0, 1] }; }
  else {
    if (!isFinite(ymin)) { ymin = 0; ymax = 1; }
    const padv = (ymax - ymin) * 0.1 || 1;
    ticks = niceTicks(ymin - padv, ymax + padv, 5);
  }

  const m = { l: 52, r: 12, t: 10, b: 26 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;
  const X = t => m.l + (t - tStart) / span * pw;
  const Y = v => m.t + (1 - (v - ticks.lo) / (ticks.hi - ticks.lo)) * ph;

  ctx.font = '12px system-ui, sans-serif';
  ctx.lineWidth = 1;
  // 橫向格線與 Y 刻度
  ctx.fillStyle = css('--muted'); ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  const unit = view.length === 1 ? METRICS[view[0]].unit : '°C';
  const dec = ticks.step !== undefined && ticks.step < 1 ? (ticks.step < 0.1 ? 2 : 1) : 0;
  for (const v of ticks.ticks) {
    const y = Y(v);
    ctx.strokeStyle = css('--grid'); ctx.beginPath(); ctx.moveTo(m.l, y); ctx.lineTo(W - m.r, y); ctx.stroke();
    ctx.fillText(v.toFixed(dec), m.l - 6, y);
  }
  ctx.save(); ctx.translate(12, m.t + ph / 2); ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center'; ctx.fillText(view.length === 1 ? METRICS[view[0]].label + (unit ? ` (${unit})` : '') : '溫度 (°C)', 0, 0); ctx.restore();

  // X 刻度（時間）：約 5 格；跨度 < 5 分鐘時用 10 秒倍數並顯示秒，否則取整分鐘
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  const showSec = span < 5 * 60000;
  let stepMs;
  if (showSec) {
    const cand = [10, 15, 30, 60].map(s => s * 1000);
    stepMs = cand.find(c => span / c <= 6) || 60000;
  } else {
    stepMs = Math.max(1, Math.round(span / 60000 / 5)) * 60000;
  }
  for (let t = Math.ceil(tStart / stepMs) * stepMs; t <= tEnd; t += stepMs) {
    const x = X(t);
    ctx.strokeStyle = css('--grid'); ctx.beginPath(); ctx.moveTo(x, m.t); ctx.lineTo(x, m.t + ph); ctx.stroke();
    const d = new Date(t);
    ctx.fillStyle = css('--muted');
    ctx.fillText(showSec ? fmtTime(d) : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`, x, m.t + ph + 6);
  }

  // 折線（缺值處斷線；點太多時抽樣）
  const stride = Math.max(1, Math.floor(data.length / (pw * 1.5)));
  for (const k of view) {
    const mk = METRICS[k];
    ctx.strokeStyle = mk.color; ctx.lineWidth = 2; ctx.lineJoin = 'round';
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i < data.length; i += stride) {
      const v = data[i][mk.key];
      if (v === null || v === undefined) { pen = false; continue; }
      const x = X(data[i].t), y = Y(v);
      if (!pen) { ctx.moveTo(x, y); pen = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  if (!data.length) {
    ctx.fillStyle = css('--muted'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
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
      ctx.strokeStyle = css('--muted'); ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(x, m.t); ctx.lineTo(x, m.t + ph); ctx.stroke(); ctx.setLineDash([]);
      const parts = view.map(k => { const v = best[METRICS[k].key]; return `${METRICS[k].label}: ${v === null ? 'NA' : v.toFixed(METRICS[k].dec)}${METRICS[k].unit}`; });
      tip.textContent = `${fmtTime(new Date(best.t))}  ${parts.join('  ')}`;
      tip.hidden = false;
      tip.style.transform = 'none';
      const tw = tip.offsetWidth;
      // 提示框預設放在游標右側，右側空間不足時改放左側，並限制在圖表範圍內
      let left = x + 10 + tw > W ? x - tw - 10 : x + 10;
      left = Math.max(4, Math.min(left, W - tw - 4));
      tip.style.left = left + 'px';
      tip.style.top = (m.t + 6) + 'px';
    } else tip.hidden = true;
  } else tip.hidden = true;
}

$('#selMetric').addEventListener('change', drawChart);
$('#selWindow').addEventListener('change', drawChart);
canvas.addEventListener('pointermove', e => { hoverX = e.clientX - canvas.getBoundingClientRect().left; drawChart(); });
canvas.addEventListener('pointerleave', () => { hoverX = null; drawChart(); });
window.addEventListener('resize', () => { if (!$('#tab2').hidden) drawChart(); });
setInterval(() => { if (!$('#tab2').hidden && state.connected) drawChart(); }, 1000);  // 時間軸隨時間右移

// ---------- PWA ----------
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(e => log('Service Worker 註冊失敗: ' + e.message));
}

updateUi();
log('就緒。請按「連線」並選擇 Arduino Nano 的序列埠。');
