'use strict';

/* ============================================================
   香格里拉行程地图 · 应用逻辑
   - 高德 JS API：地图 / 驾车路线 / POI 校准
   - Open-Meteo：逐日与逐小时天气（16 天预报，超出则去年同期参考）
   ============================================================ */

/* ---------------- 小工具 ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const pad2 = n => String(n).padStart(2, '0');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function debounce(fn, ms) {
  let timer = null;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}

/* ---------------- 常量 ---------------- */
const LS_KEYS = {
  plan: 'sl.plan.v1',
  key: 'sl.amap.key',
  sec: 'sl.amap.sec',
  geo: 'sl.poi.geo.v1',
  routes: 'sl.routes.v1',
  custom: 'sl.custom.pois.v1'
};

const MAX_DAYS = 8;

/* 当前版本（与 GitHub Release / CHANGELOG 对应） */
const APP_VERSION = '1.5.0';

/* 路段交通方式：drive/charter/other 使用高德驾车结果；其余按经验速度估算 */
const TRANSPORT_MODES = {
  drive: { label: '驾车' },
  bus: { label: '公交' },
  walk: { label: '步行' },
  bike: { label: '骑行' },
  charter: { label: '包车' },
  other: { label: '其他' }
};

/* 默认高德 Key（来自 api.txt）。首次打开即可直接加载地图；
   如需更换，用页面右上角「设置」覆盖，覆盖值存 localStorage。
   注意：JS API Key 会随网页源码暴露，这是高德网页应用的常规形态。 */
const AMAP_DEFAULTS = {
  key: '9b6da962f10e1ae2e5174ccbbc86fbcf',
  sec: 'cdc8928cd5de98814956f930a8e88323'
};

/* 分类色板顺序固定，不循环生成新色 */
const DAY_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];

const WX = {
  0: { t: '晴', i: 'sun' },
  1: { t: '晴间多云', i: 'sun-cloud' },
  2: { t: '多云', i: 'cloud' },
  3: { t: '阴', i: 'cloud' },
  45: { t: '有雾', i: 'fog' },
  48: { t: '雾凇', i: 'fog' },
  51: { t: '轻微毛毛雨', i: 'drizzle' },
  53: { t: '毛毛雨', i: 'drizzle' },
  55: { t: '浓毛毛雨', i: 'drizzle' },
  56: { t: '冻毛毛雨', i: 'sleet' },
  57: { t: '浓冻毛毛雨', i: 'sleet' },
  61: { t: '小雨', i: 'rain' },
  63: { t: '中雨', i: 'rain' },
  65: { t: '大雨', i: 'rain' },
  66: { t: '冻雨', i: 'sleet' },
  67: { t: '强冻雨', i: 'sleet' },
  71: { t: '小雪', i: 'snow' },
  73: { t: '中雪', i: 'snow' },
  75: { t: '大雪', i: 'snow' },
  77: { t: '米雪', i: 'snow' },
  80: { t: '阵雨', i: 'rain' },
  81: { t: '强阵雨', i: 'rain' },
  82: { t: '暴雨', i: 'rain' },
  85: { t: '阵雪', i: 'snow' },
  86: { t: '强阵雪', i: 'snow' },
  95: { t: '雷阵雨', i: 'thunder' },
  96: { t: '雷阵雨伴冰雹', i: 'thunder' },
  99: { t: '强雷暴伴冰雹', i: 'thunder' }
};

/* ---------------- 日期 ---------------- */
function isoToDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function toISO(dt) {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}
function todayISO() { return toISO(new Date()); }
function addDaysISO(iso, n) {
  const d = isoToDate(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
}
function diffDaysISO(a, b) {
  return Math.round((isoToDate(a) - isoToDate(b)) / 86400000);
}
function weekdayCN(dt) { return '周' + '日一二三四五六'[dt.getDay()]; }
function fmtMD(iso) {
  const d = isoToDate(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/* ---------------- 行程存储 ---------------- */
function defaultPlan() {
  return {
    startDate: todayISO(),
    days: [
      { stops: ['dukezong', 'songzanlin'], note: '' },
      { stops: ['pudacuo'], note: '' },
      { stops: ['napahai', 'shika'], note: '' },
      { stops: ['balagezong'], note: '' }
    ]
  };
}

function loadPlan() {
  try {
    const raw = localStorage.getItem(LS_KEYS.plan);
    if (raw) {
      const p = JSON.parse(raw);
      if (p && typeof p.startDate === 'string' && Array.isArray(p.days) && p.days.length) {
        p.days = p.days.slice(0, MAX_DAYS).map(d => ({
          stops: Array.isArray(d.stops)
            ? d.stops.filter(id => POIS.some(p => p.id === id) || initialCustomPois.some(p => p.id === id))
            : [],
          note: typeof d.note === 'string' ? d.note : '',
          legs: normalizeLegs(d.legs)
        }));
        return p;
      }
    }
  } catch (e) { /* 忽略损坏数据 */ }
  return defaultPlan();
}

function savePlan() {
  try { localStorage.setItem(LS_KEYS.plan, JSON.stringify(state.plan)); } catch (e) { /* 存储已满时忽略 */ }
}
const savePlanSoon = debounce(savePlan, 400);

/* 每日备注的展开/收起状态（仅界面状态，不持久化） */
const noteUi = {};

function loadGeoCache() {
  try { return JSON.parse(localStorage.getItem(LS_KEYS.geo)) || {}; } catch (e) { return {}; }
}
function loadRouteCache() {
  try { return JSON.parse(localStorage.getItem(LS_KEYS.routes)) || {}; } catch (e) { return {}; }
}

/* 自定义景点（只存在本机；坐标为 GCJ-02，标记 gcj: true） */
function loadCustomPois() {
  try {
    const arr = JSON.parse(localStorage.getItem(LS_KEYS.custom)) || [];
    if (!Array.isArray(arr)) return [];
    return arr.filter(p => p && p.id && p.name && typeof p.lng === 'number' && typeof p.lat === 'number')
      .map(p => ({ ...p, custom: true, gcj: true, area: p.area || '自定义', tags: Array.isArray(p.tags) ? p.tags : ['自定义'] }));
  } catch (e) { return []; }
}
function saveCustomPois() {
  try { localStorage.setItem(LS_KEYS.custom, JSON.stringify(state.customPois)); } catch (e) { /* ignore */ }
}

function getAmapKey() { return localStorage.getItem(LS_KEYS.key) || AMAP_DEFAULTS.key; }
function getAmapSec() { return localStorage.getItem(LS_KEYS.sec) || AMAP_DEFAULTS.sec; }

/* ---------------- 全局状态 ---------------- */
const initialCustomPois = loadCustomPois();

/* 路段数据（交通方式 + 详情）规整 */
function normalizeLegs(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(l => ({
    mode: l && TRANSPORT_MODES[l.mode] ? l.mode : 'drive',
    detail: l && typeof l.detail === 'string' ? l.detail : ''
  }));
}
function syncLegs(day) {
  const n = Math.max(0, day.stops.length - 1);
  if (!Array.isArray(day.legs)) day.legs = [];
  while (day.legs.length < n) day.legs.push({ mode: 'drive', detail: '' });
  if (day.legs.length > n) day.legs.length = n;
}

const state = {
  plan: loadPlan(),
  customPois: initialCustomPois,
  selDay: 0,
  selPoi: null,
  libDay: 0,
  map: null,
  amapReady: false,
  driving: null,
  markers: [],
  markerByPoi: new Map(),
  routeLines: [],
  routeToken: 0,
  rightToken: 0,
  summaryRoute: {},
  segInfo: {},
  dayWxStamp: {},
  weatherPromises: new Map(),
  geoCache: loadGeoCache(),
  routeCache: loadRouteCache(),
  lastWx: null
};

/* ---------------- 坐标转换（WGS-84 -> GCJ-02） ---------------- */
function wgs2gcj(lng, lat) {
  const a = 6378245.0;
  const ee = 0.00669342162296594323;

  function transformLat(x, y) {
    let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3;
    r += (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
    return r;
  }
  function transformLng(x, y) {
    let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3;
    r += (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
    return r;
  }

  let dLat = transformLat(lng - 105, lat - 35);
  let dLng = transformLng(lng - 105, lat - 35);
  const radLat = lat / 180 * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180) / ((a * (1 - ee)) / (magic * sqrtMagic) * Math.PI);
  dLng = (dLng * 180) / (a / sqrtMagic * Math.cos(radLat) * Math.PI);
  return [lng + dLng, lat + dLat];
}

function poiGeo(poi) {
  /* 自定义景点保存时已是 GCJ-02，无需转换 */
  if (poi.gcj) return [poi.lng, poi.lat];
  const c = state.geoCache[poi.id];
  if (c && typeof c.lng === 'number' && typeof c.lat === 'number') return [c.lng, c.lat];
  return wgs2gcj(poi.lng, poi.lat);
}

/* 覆盖 data.js 同名函数：内置景点 + 自定义景点一起查 */
function poiById(id) {
  const custom = state.customPois.find(p => p.id === id);
  if (custom) return custom;
  return POIS.find(p => p.id === id) || null;
}

function allPois() {
  return POIS.concat(state.customPois);
}

function haversineKm(lng1, lat1, lng2, lat2) {
  const R = 6371;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLng = (lng2 - lng1) * toRad;
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/* ---------------- 天与颜色 ---------------- */
function dayDate(i) { return addDaysISO(state.plan.startDate, i); }
function dayColor(i) { return DAY_COLORS[i % DAY_COLORS.length]; }
/* 分类色中标签文字颜色：仅黄色用深色（参考调色板规则） */
function dayInk(i) { return dayColor(i) === '#f2a600' ? '#0b0b0b' : '#ffffff'; }

/* ---------------- 格式化 ---------------- */
function fmtTemp(v) { return v == null || isNaN(v) ? '—' : `${Math.round(v)}°`; }
function fmtHM(iso) {
  if (!iso) return '—';
  const m = /T(\d{2}:\d{2})/.exec(iso);
  return m ? m[1] : '—';
}
function fmtDuration(sec) {
  const m = Math.max(1, Math.round(sec / 60));
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} 小时 ${r} 分` : `${h} 小时`;
}
function fmtDistance(meters) {
  const km = meters / 1000;
  return km >= 100 ? `${Math.round(km)}` : km.toFixed(1);
}

/* ---------------- 天气图标 ---------------- */
function wxIcon(code, size) {
  const kind = (WX[code] || WX[2]).i;
  const s = size || 44;
  const open = `<svg width="${s}" height="${s}" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">`;
  const cloud = (fill) => `<path d="M16 34.5h20a8.7 8.7 0 0 0 .8-17.4 11.9 11.9 0 0 0-23.4 2.2A8 8 0 0 0 16 34.5Z" fill="${fill || '#c7d2dc'}"/>`;
  const sunCore = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#f2a600"/>`;
  const sunRays = (cx, cy, r1, r2, w) => {
    let out = '';
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4;
      out += `<line x1="${(cx + Math.cos(a) * r1).toFixed(1)}" y1="${(cy + Math.sin(a) * r1).toFixed(1)}" x2="${(cx + Math.cos(a) * r2).toFixed(1)}" y2="${(cy + Math.sin(a) * r2).toFixed(1)}" stroke="#f2a600" stroke-width="${w || 2.4}" stroke-linecap="round"/>`;
    }
    return out;
  };
  const drops = (color) => [17, 24, 31].map(x =>
    `<line x1="${x + 1.2}" y1="37.5" x2="${x - 0.8}" y2="43" stroke="${color || '#257de0'}" stroke-width="2.4" stroke-linecap="round"/>`
  ).join('');
  const snowDots = (color) => [17, 24, 31].map(x =>
    `<circle cx="${x}" cy="40.5" r="1.9" fill="${color || '#84b9f3'}"/>`
  ).join('');
  const fogLines = `<g stroke="#9c9c9c" stroke-width="2.4" stroke-linecap="round"><line x1="13" y1="38.5" x2="35" y2="38.5"/><line x1="17" y1="43.5" x2="31" y2="43.5"/></g>`;
  const bolt = `<path d="M25.5 36.5 20.5 43h4l-2.5 4.5 8-8.5h-4l3-3Z" fill="#f2a600"/>`;

  let body = '';
  switch (kind) {
    case 'sun':
      body = sunRays(24, 24, 12.5, 16.5) + sunCore(24, 24, 8.5);
      break;
    case 'sun-cloud':
      body = sunRays(16, 16, 7.5, 10.5, 2) + sunCore(16, 16, 5.5) + cloud();
      break;
    case 'fog':
      body = cloud() + fogLines;
      break;
    case 'drizzle':
      body = cloud() + `<line x1="18" y1="37.5" x2="17" y2="43" stroke="#257de0" stroke-width="2.2" stroke-linecap="round"/><line x1="26" y1="37.5" x2="25" y2="43" stroke="#257de0" stroke-width="2.2" stroke-linecap="round"/>`;
      break;
    case 'rain':
      body = cloud() + drops();
      break;
    case 'snow':
      body = cloud() + snowDots();
      break;
    case 'sleet':
      body = cloud() + `<line x1="18.5" y1="37.5" x2="17" y2="43" stroke="#257de0" stroke-width="2.2" stroke-linecap="round"/>` + `<circle cx="28" cy="40.5" r="1.9" fill="#84b9f3"/>` + `<circle cx="33" cy="43" r="1.7" fill="#84b9f3"/>`;
      break;
    case 'thunder':
      body = cloud('#aab4bf') + bolt;
      break;
    default: /* cloud */
      body = cloud();
  }
  return open + body + '</svg>';
}

/* ---------------- Toast ---------------- */
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ============================================================
   地图
   ============================================================ */
function loadAMap() {
  const key = getAmapKey();
  if (!key || window.AMap) return;
  window._AMapSecurityConfig = { securityJsCode: getAmapSec() || '' };
  const script = document.createElement('script');
  script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(key)}&plugin=AMap.Driving,AMap.PlaceSearch`;
  script.onload = () => {
    if (!window.AMap) { toast('高德地图加载异常，请检查 Key 是否正确'); return; }
    state.amapReady = true;
    initMap();
  };
  script.onerror = () => toast('高德地图脚本加载失败，请检查网络');
  document.head.appendChild(script);
}

function initMap() {
  try {
    state.map = new AMap.Map('map', {
      zoom: 9,
      center: [99.62, 27.92],
      viewMode: '2D',
      resizeEnable: true,
      zooms: [4, 18]
    });
    const hideEmpty = $('#map-empty');
    if (hideEmpty) hideEmpty.hidden = true;

    state.driving = new AMap.Driving({
      policy: (AMap.DrivingPolicy && AMap.DrivingPolicy.LEAST_TIME) || undefined,
      extensions: 'base'
    });

    state.map.on('click', () => closeInfo());
    state.map.on('mapmove', positionInfoPopup);
    state.map.on('zoomchange', positionInfoPopup);

    renderMarkers();
    renderRoute();
    fitAll();
    calibratePOIs().then(() => {
      renderMarkers();
      renderRoute();
      fitAll();
    });
  } catch (e) {
    console.error(e);
    toast('地图初始化失败：' + e.message);
  }
}

/* POI 校准：用高德 POI 搜索修正近似坐标，结果缓存到 localStorage */
async function calibratePOIs() {
  if (!state.amapReady || !window.AMap || !AMap.PlaceSearch) return;
  const pending = POIS.filter(p => !state.geoCache[p.id]);
  if (!pending.length) return;

  let changed = false;
  for (const poi of pending) {
    try {
      const hit = await new Promise(resolve => {
        const ps = new AMap.PlaceSearch({ city: poi.city, citylimit: true, pageSize: 2 });
        ps.search(poi.keyword, (status, result) => {
          if (status === 'complete' && result && result.poiList && result.poiList.pois && result.poiList.pois.length) {
            const p = result.poiList.pois[0];
            const loc = p.location;
            resolve({
              lng: +loc.getLng().toFixed(6),
              lat: +loc.getLat().toFixed(6),
              name: p.name,
              addr: `${p.pname || ''}${p.cityname || ''}${p.adname || ''}${p.address || ''}`,
              at: Date.now()
            });
          } else {
            resolve(null);
          }
        });
      });
      if (hit) {
        state.geoCache[poi.id] = hit;
        changed = true;
        /* 逐个落盘：即使中途关闭页面，已校准的坐标也会保留 */
        try { localStorage.setItem(LS_KEYS.geo, JSON.stringify(state.geoCache)); } catch (e) { /* ignore */ }
      }
    } catch (e) { /* 单个失败不影响其他 */ }
  }
  if (changed) {
    try { localStorage.setItem(LS_KEYS.geo, JSON.stringify(state.geoCache)); } catch (e) { /* ignore */ }
  }
}

/* ---------------- 标记 ---------------- */
function renderMarkers() {
  if (!state.map) return;
  state.markers.forEach(m => { try { m.setMap(null); } catch (e) { /* ignore */ } });
  state.markers = [];
  state.markerByPoi = new Map();

  const di = state.selDay;
  const day = state.plan.days[di];
  const orderMap = new Map(day.stops.map((id, i) => [id, i]));
  const planSet = new Set(state.plan.days.flatMap(d => d.stops));

  POIS.concat(state.customPois).forEach(poi => {
    const pos = poiGeo(poi);
    const inSel = orderMap.has(poi.id);
    const inPlan = planSet.has(poi.id);
    let content, z;

    if (inSel) {
      content = `<div class="pin" style="--c:${dayColor(di)};--ink-on-pin:${dayInk(di)}"><span>${orderMap.get(poi.id) + 1}</span></div>`;
      z = 130;
    } else if (inPlan) {
      content = `<div class="dot"></div>`;
      z = 110;
    } else {
      content = `<div class="dot ghost"></div>`;
      z = 90;
    }

    const marker = new AMap.Marker({
      position: pos,
      content,
      anchor: inSel ? 'bottom-center' : 'center',
      zIndex: z
    });
    marker.on('click', () => openInfo(poi));
    marker.setMap(state.map);
    state.markers.push(marker);
    state.markerByPoi.set(poi.id, marker);
  });
}

function closeInfo() {
  if (infoPopup && infoPopup.el && infoPopup.el.parentNode) {
    infoPopup.el.parentNode.removeChild(infoPopup.el);
  }
  infoPopup = null;
}

let infoPopup = null;

function openInfo(poi) {
  if (!state.map) return;
  state.selPoi = poi.id;
  renderRightPanel();
  closeInfo();

  const dayIdx = state.plan.days.findIndex(d => d.stops.includes(poi.id));
  const el = document.createElement('div');
  el.className = 'info-pop';
  el.innerHTML = `
    <div class="info-card">
      <div class="info-head">
        <div>
          <div class="info-name">${escapeHtml(poi.name)}</div>
          <div class="info-meta">${CATEGORY_LABELS[poi.cat] || ''} · ${poi.alt != null ? '海拔 ' + poi.alt + ' m · ' : ''}${escapeHtml(poi.area || '')}</div>
        </div>
        <button class="icon-btn mini" data-close-info aria-label="关闭">✕</button>
      </div>
      <p class="info-note">${escapeHtml(poi.note)}</p>
      <div class="info-tags">${poi.tags.map(t => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</div>
      <div class="info-actions">
        ${dayIdx >= 0
          ? `<span class="info-added">已在 Day ${dayIdx + 1}</span>`
          : `<button class="btn small primary" data-add-poi="${poi.id}">加入 Day ${state.selDay + 1}</button>`}
        <button class="btn small" data-focus-wx="${poi.id}">查看天气</button>
      </div>
    </div>`;
  document.body.appendChild(el);
  infoPopup = { el, poiId: poi.id };
  positionInfoPopup();
}

function positionInfoPopup() {
  if (!infoPopup || !state.map) return;
  const poi = poiById(infoPopup.poiId);
  if (!poi) { closeInfo(); return; }

  let px = 0;
  let py = 0;
  try {
    const geo = poiGeo(poi);
    const p = state.map.lngLatToContainer(new AMap.LngLat(geo[0], geo[1]));
    px = p.getX();
    py = p.getY();
  } catch (e) { return; }

  const el = infoPopup.el;
  const w = el.offsetWidth || 272;
  const h = el.offsetHeight || 220;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  if (px < -100 || px > vw + 100 || py < -60 || py > vh + 140) {
    el.style.visibility = 'hidden';
    return;
  }
  el.style.visibility = 'visible';

  const left = clamp(px - w / 2, 10, vw - w - 10);
  let top = py - 46 - h;
  let below = false;
  if (top < 84) {
    top = Math.min(py + 46, vh - h - 12);
    below = true;
  }
  el.classList.toggle('below', below);
  el.style.left = left + 'px';
  el.style.top = top + 'px';
  el.style.setProperty('--arrow-x', clamp(px - left, 16, w - 16) + 'px');
}

/* ---------------- 路线 ---------------- */
function pairKey(a, b) {
  const [alng, alat] = poiGeo(a);
  const [blng, blat] = poiGeo(b);
  return `${a.id}@${alng.toFixed(4)},${alat.toFixed(4)}>${b.id}@${blng.toFixed(4)},${blat.toFixed(4)}`;
}

function fallbackRoute(a, b) {
  const [alng, alat] = poiGeo(a);
  const [blng, blat] = poiGeo(b);
  const km = haversineKm(alng, alat, blng, blat) * 1.45;
  return {
    src: 'estimate',
    distance: Math.round(km * 1000),
    time: Math.round(km / 45 * 3600),
    path: [[alng, alat], [blng, blat]]
  };
}

function getRoute(a, b) {
  const key = pairKey(a, b);
  const cached = state.routeCache[key];
  if (cached) return Promise.resolve(cached);
  if (!state.amapReady || !state.driving) return Promise.resolve(fallbackRoute(a, b));

  return new Promise(resolve => {
    const [alng, alat] = poiGeo(a);
    const [blng, blat] = poiGeo(b);
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; resolve(fallbackRoute(a, b)); }
    }, 9000);

    state.driving.search(new AMap.LngLat(alng, alat), new AMap.LngLat(blng, blat), (status, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (status === 'complete' && result && result.routes && result.routes[0]) {
        const route = result.routes[0];
        let rawPath = [];
        if (Array.isArray(route.path) && route.path.length) rawPath = route.path;
        else if (Array.isArray(route.steps)) {
          route.steps.forEach(step => {
            if (Array.isArray(step.path)) rawPath = rawPath.concat(step.path);
          });
        }
        const path = rawPath.map(p => Array.isArray(p)
          ? [+Number(p[0]).toFixed(5), +Number(p[1]).toFixed(5)]
          : [+p.getLng().toFixed(5), +p.getLat().toFixed(5)]
        ).filter(p => isFinite(p[0]) && isFinite(p[1]));

        if (path.length >= 2) {
          const data = {
            src: 'amap',
            distance: Math.round(route.distance),
            time: Math.round(route.time),
            path
          };
          state.routeCache[key] = data;
          saveRouteCacheSoon();
          resolve(data);
          return;
        }
      }
      resolve(fallbackRoute(a, b));
    });
  });
}

let routeSaveTimer = null;
function saveRouteCacheSoon() {
  clearTimeout(routeSaveTimer);
  routeSaveTimer = setTimeout(() => {
    try {
      const entries = Object.entries(state.routeCache);
      if (entries.length > 90) {
        entries.sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
        state.routeCache = Object.fromEntries(entries.slice(0, 90));
      }
      localStorage.setItem(LS_KEYS.routes, JSON.stringify(state.routeCache));
    } catch (e) { /* ignore */ }
  }, 500);
}

function drawRouteLine(route, color) {
  if (!state.map || !route.path || route.path.length < 2) return;
  const isEstimate = route.src !== 'amap';
  const line = new AMap.Polyline({
    path: route.path,
    strokeColor: color,
    strokeWeight: 6,
    strokeOpacity: 0.92,
    lineJoin: 'round',
    lineCap: 'round',
    isOutline: true,
    outlineColor: '#ffffff',
    borderWeight: 2,
    zIndex: 60,
    strokeStyle: isEstimate ? 'dashed' : 'solid'
  });
  line.setMap(state.map);
  state.routeLines.push(line);
}

function clearRouteLines() {
  state.routeLines.forEach(line => { try { line.setMap(null); } catch (e) { /* ignore */ } });
  state.routeLines = [];
}

function setSegText(di, i, text) {
  const el = document.getElementById(`seg-${di}-${i}`);
  if (el) {
    const t = el.querySelector('.seg-text');
    if (t) t.textContent = text;
  }
}

/* 按交通方式生成路段文案：驾车/包车/其他用高德结果，其余按经验速度估算 */
function segTextFor(di, i) {
  const day = state.plan.days[di];
  const leg = day && day.legs && day.legs[i] ? day.legs[i] : { mode: 'drive' };
  const info = state.segInfo[`${di}-${i}`];
  if (!info) return '路线计算中…';

  const label = (TRANSPORT_MODES[leg.mode] || TRANSPORT_MODES.drive).label;
  const km = info.distance / 1000;
  const dist = `${fmtDistance(info.distance)} km`;

  switch (leg.mode) {
    case 'walk':
      return `${label}约 ${fmtDuration(km / 4.5 * 3600)} · ${dist} · 估算`;
    case 'bike':
      return `${label}约 ${fmtDuration(km / 15 * 3600)} · ${dist} · 估算`;
    case 'bus':
      return `${label}约 ${fmtDuration(km / 20 * 3600 + 600)} · ${dist} · 估算`;
    default: {
      const base = `${fmtDuration(info.time)} · ${dist}${info.src !== 'amap' ? ' · 估算' : ''}`;
      return leg.mode === 'drive' ? base : `${label} ${base}`;
    }
  }
}

function updateSegText(di, i) {
  setSegText(di, i, segTextFor(di, i));
}

/* 按所选交通方式汇总当天在途时间（距离取驾车参考值） */
function computeLegTotals(di) {
  const day = state.plan.days[di];
  if (!day || day.stops.length < 2) return null;
  let time = 0;
  let distance = 0;
  let any = false;
  let estimated = false;
  for (let i = 0; i < day.stops.length - 1; i++) {
    const info = state.segInfo[`${di}-${i}`];
    if (!info) continue;
    const leg = (day.legs && day.legs[i]) || { mode: 'drive' };
    any = true;
    distance += info.distance;
    if (info.src !== 'amap') estimated = true;
    switch (leg.mode) {
      case 'walk': time += info.distance / 1000 / 4.5 * 3600; estimated = true; break;
      case 'bike': time += info.distance / 1000 / 15 * 3600; estimated = true; break;
      case 'bus': time += info.distance / 1000 / 20 * 3600 + 600; estimated = true; break;
      default: time += info.time;
    }
  }
  return any ? { time, distance, estimated } : null;
}

async function renderRoute() {
  const token = ++state.routeToken;
  clearRouteLines();
  renderSummary();

  const di = state.selDay;
  const day = state.plan.days[di];
  if (!day || day.stops.length < 2) {
    state.summaryRoute[di] = null;
    renderSummary();
    return;
  }

  const color = dayColor(di);
  const totals = { distance: 0, time: 0, estimated: false };

  for (let i = 0; i < day.stops.length - 1; i++) {
    const a = poiById(day.stops[i]);
    const b = poiById(day.stops[i + 1]);
    if (!a || !b) continue;
    setSegText(di, i, '路线计算中…');
    const r = await getRoute(a, b);
    if (token !== state.routeToken) return;

    totals.distance += r.distance;
    totals.time += r.time;
    totals.estimated = totals.estimated || r.src !== 'amap';
    state.summaryRoute[di] = { ...totals };
    state.segInfo[`${di}-${i}`] = { distance: r.distance, time: r.time, src: r.src };
    drawRouteLine(r, color);
    updateSegText(di, i);
    renderSummary();
  }
}

/* ---------------- 视野 ---------------- */
function fitMarkers(markers, maxZoom) {
  if (!state.map || !markers || !markers.length) return;
  const map = state.map;
  const mz = maxZoom || 14;

  if (markers.length === 1) {
    map.setZoomAndCenter(Math.min(mz, 11), markers[0].getPosition(), false, 300);
    return;
  }

  try {
    const size = map.getSize();
    const W = size.getWidth();
    const H = size.getHeight();
    const mobile = window.matchMedia && window.matchMedia('(max-width: 980px)').matches;
    const pad = mobile
      ? { l: 26, r: 26, t: 96, b: Math.round(H * 0.5) + 44 }
      : { l: 350, r: 370, t: 100, b: 46 };
    const availW = Math.max(80, W - pad.l - pad.r);
    const availH = Math.max(60, H - pad.t - pad.b);

    const pos = markers.map(m => m.getPosition());
    const lngs = pos.map(p => p.getLng());
    const lats = pos.map(p => p.getLat());
    const lngSpan = Math.max(...lngs) - Math.min(...lngs);
    const latSpan = Math.max(...lats) - Math.min(...lats);
    const centerLat = (Math.min(...lats) + Math.max(...lats)) / 2;
    const centerLng = (Math.min(...lngs) + Math.max(...lngs)) / 2;

    /* 在当前稳定缩放级别下测量标记像素跨度（不先改 zoom，避免读到旧投影） */
    const z0 = map.getZoom();
    const pts = pos.map(p => map.lngLatToContainer(p));
    const Sx = Math.max(1, Math.max(...pts.map(p => p.getX())) - Math.min(...pts.map(p => p.getX())));
    const Sy = Math.max(1, Math.max(...pts.map(p => p.getY())) - Math.min(...pts.map(p => p.getY())));

    /* 由像素跨度反推每度像素数，用于换算目标经纬度偏移 */
    let pxPerLng = 0;
    let pxPerLat = 0;
    if (lngSpan > 1e-5) pxPerLng = Sx / lngSpan;
    if (latSpan > 1e-5) pxPerLat = Sy / latSpan;
    const cosLat = Math.cos(centerLat * Math.PI / 180);
    if (!pxPerLng && pxPerLat) pxPerLng = pxPerLat * cosLat;
    if (!pxPerLat && pxPerLng) pxPerLat = pxPerLng / cosLat;
    if (!pxPerLng) {
      const world = 256 * Math.pow(2, z0);
      pxPerLng = world / 360;
      pxPerLat = pxPerLng / cosLat;
    }

    /* 缩放级别：像素跨度每级翻倍，向下取整保证完整放下 */
    let zoom = z0 + Math.floor(Math.log2(Math.min(availW / Sx, availH / Sy)));
    zoom = clamp(zoom, 4, mz);

    /* 把行程包围盒中心对准可用区域中心（换算成经纬度偏移后再设中心） */
    const f = Math.pow(2, zoom - z0);
    const tx = pad.l + availW / 2;
    const ty = pad.t + availH / 2;
    const newLng = centerLng + (W / 2 - tx) / (pxPerLng * f);
    const newLat = centerLat - (H / 2 - ty) / (pxPerLat * f);

    map.setZoomAndCenter(zoom, new AMap.LngLat(newLng, newLat), false, 300);
  } catch (e) {
    console.warn('[fitMarkers]', e && e.message ? e.message : e);
  }
}

function fitAll() {
  if (!state.map) return;
  const planSet = new Set(state.plan.days.flatMap(d => d.stops));
  const markers = [...planSet].map(id => state.markerByPoi.get(id)).filter(Boolean);
  fitMarkers(markers, 13);
}

function fitDay(di) {
  if (!state.map) return;
  const markers = state.plan.days[di].stops.map(id => state.markerByPoi.get(id)).filter(Boolean);
  fitMarkers(markers, 13);
}

/* ============================================================
   天气
   ============================================================ */
function wxFromOpenMeteo(json, idx, mode) {
  const d = json.daily || {};
  const grab = (arr, i) => (Array.isArray(arr) && arr[i] != null ? arr[i] : null);

  const dateStr = Array.isArray(d.time) ? d.time[idx] : '';
  const hours = [];
  const h = json.hourly || {};
  if (Array.isArray(h.time)) {
    h.time.forEach((t, i) => {
      if (typeof t === 'string' && t.slice(0, 10) === dateStr) {
        hours.push({
          h: Number(t.slice(11, 13)),
          temp: Array.isArray(h.temperature_2m) ? h.temperature_2m[i] : null,
          pop: Array.isArray(h.precipitation_probability) ? h.precipitation_probability[i] : null,
          mm: Array.isArray(h.precipitation) ? h.precipitation[i] : null
        });
      }
    });
  }

  return {
    mode,
    code: grab(d.weather_code, idx) == null ? 2 : grab(d.weather_code, idx),
    tmax: grab(d.temperature_2m_max, idx),
    tmin: grab(d.temperature_2m_min, idx),
    popMax: grab(d.precipitation_probability_max, idx),
    precipSum: grab(d.precipitation_sum, idx),
    windMax: grab(d.wind_speed_10m_max, idx),
    uv: grab(d.uv_index_max, idx),
    sunrise: fmtHM(grab(d.sunrise, idx)),
    sunset: fmtHM(grab(d.sunset, idx)),
    hours
  };
}

function fetchWeather(poi, dateIso) {
  const ck = poi.id + '|' + dateIso;
  if (state.weatherPromises.has(ck)) return state.weatherPromises.get(ck);

  const promise = (async () => {
    const [lng, lat] = poiGeo(poi);
    const d = diffDaysISO(dateIso, todayISO());
    const common = `latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}&timezone=Asia%2FShanghai`;

    if (d >= 0 && d <= 15) {
      const url = 'https://api.open-meteo.com/v1/forecast'
        + `?${common}`
        + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,sunrise,sunset,uv_index_max'
        + '&hourly=temperature_2m,precipitation_probability'
        + '&forecast_days=16';
      const res = await fetch(url);
      if (!res.ok) throw new Error('天气服务暂不可用（' + res.status + '）');
      const json = await res.json();
      const idx = Array.isArray(json.daily && json.daily.time) ? json.daily.time.indexOf(dateIso) : -1;
      if (idx >= 0) return wxFromOpenMeteo(json, idx, 'forecast');
    }

    /* 超出 16 天预报窗口：用去年同期作参考 */
    const target = d < 0 ? dateIso : addDaysISO(dateIso, -365);
    const url = 'https://archive-api.open-meteo.com/v1/archive'
      + `?${common}`
      + `&start_date=${target}&end_date=${target}`
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max,sunrise,sunset'
      + '&hourly=temperature_2m,precipitation';
    const res = await fetch(url);
    if (!res.ok) throw new Error('天气服务暂不可用（' + res.status + '）');
    const json = await res.json();
    const idx = Array.isArray(json.daily && json.daily.time) ? json.daily.time.indexOf(target) : -1;
    if (idx >= 0) return wxFromOpenMeteo(json, idx, 'archive');
    return null;
  })();

  state.weatherPromises.set(ck, promise);
  promise.catch(() => state.weatherPromises.delete(ck));
  return promise;
}

/* ============================================================
   渲染：左侧行程
   ============================================================ */
function renderTopbar() {
  const n = state.plan.days.length;
  const start = state.plan.startDate;
  const end = dayDate(n - 1);
  $('#trip-sub').textContent = n > 1
    ? `${fmtMD(start)} – ${fmtMD(end)} · ${n} 天`
    : `${fmtMD(start)} · 1 天`;
}

function renderDays() {
  const wrap = $('#days');
  const prevScroll = wrap.scrollTop;
  wrap.innerHTML = '';

  state.plan.days.forEach((day, di) => {
    const color = dayColor(di);
    const isActive = di === state.selDay;
    const date = dayDate(di);
    const stops = day.stops;
    syncLegs(day);
    const alts = stops.map(id => poiById(id)).filter(Boolean).map(p => p.alt);
    const maxAlt = alts.length ? Math.max(...alts) : null;
    const note = day.note || '';
    const noteOpen = noteUi[di] !== undefined ? noteUi[di] : !!note.trim();
    const notePreview = note.trim() ? escapeHtml(note.trim().split('\n')[0].slice(0, 42)) : '写下今天的提醒…';

    const card = document.createElement('section');
    card.className = 'day-card' + (isActive ? ' active' : '');
    card.style.setProperty('--day', color);

    const stopsHtml = stops.map((id, i) => {
      const poi = poiById(id);
      if (!poi) return '';
      return `
        <li class="stop" data-focus="${poi.id}">
          <span class="stop-num">${i + 1}</span>
          <div class="stop-main">
            <div class="stop-name">${escapeHtml(poi.name)}<span class="stop-alt">${poi.alt != null ? poi.alt + ' m' : ''}</span></div>
            <div class="stop-meta">${CATEGORY_LABELS[poi.cat] || ''}${poi.stay ? ' · 建议停留 ' + escapeHtml(poi.stay) : ''}</div>
          </div>
          <div class="stop-actions">
            <button data-move="up" data-i="${i}" title="上移" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button data-move="down" data-i="${i}" title="下移" ${i === stops.length - 1 ? 'disabled' : ''}>↓</button>
            <button data-delstop="${i}" title="移出当天" >✕</button>
          </div>
        </li>
        ${i < stops.length - 1 ? (() => {
          const leg = day.legs[i] || { mode: 'drive', detail: '' };
          const mode = TRANSPORT_MODES[leg.mode] ? leg.mode : 'drive';
          return `<li class="seg-block" id="seg-${di}-${i}" data-leg-day="${di}">
            <div class="leg-row">
              <span class="leg-arrow">↓</span>
              <select class="leg-mode" data-leg-mode="${i}" title="交通方式">
                ${Object.entries(TRANSPORT_MODES).map(([k, v]) => `<option value="${k}"${k === mode ? ' selected' : ''}>${v.label}</option>`).join('')}
              </select>
              <span class="seg-text">—</span>
            </div>
            <input class="leg-detail" data-leg-detail="${i}" value="${escapeHtml(leg.detail || '')}" placeholder="交通工具详情，如 3 路公交 / 包车电话">
          </li>`;
        })() : ''}`;
    }).join('');

    card.innerHTML = `
      <header class="day-head" data-day="${di}">
        <span class="day-dot"></span>
        <div class="day-titles">
          <div class="day-name">
            Day ${di + 1}
            <span class="day-date">${fmtMD(date)} ${weekdayCN(isoToDate(date))}</span>
            ${date === todayISO() ? '<span class="today-tag">今天</span>' : ''}
          </div>
          <div class="day-sub">${stops.length
            ? `${stops.length} 个景点${maxAlt ? ` · <span class="nw">最高 ${maxAlt} m</span>` : ''}`
            : '还没有安排景点'}</div>
        </div>
        <div class="day-wx" data-wxday="${di}" title="当天第一站的天气">…</div>
        ${note.trim() ? '<span class="day-note-badge" title="有备注">✎</span>' : ''}
        ${state.plan.days.length > 1 ? `<button class="icon-btn mini day-del" data-delday="${di}" title="删除这一天">✕</button>` : ''}
      </header>
      ${isActive ? `
        <div class="day-body">
          <ol class="stops" style="list-style:none;margin:0;padding:0;">${stopsHtml}</ol>
          <div class="day-foot">
            <button class="add-stop" data-add-stop>＋ 添加景点</button>
            <button class="day-del-inline" data-delday="${di}">删除本天</button>
          </div>
          <div class="day-note ${noteOpen ? 'open' : ''}" data-note-day="${di}">
            <button type="button" class="day-note-head" data-toggle-note="${di}">
              <span class="day-note-title">备注</span>
              <span class="day-note-preview">${notePreview}</span>
              <span class="day-note-chevron" aria-hidden="true">▾</span>
            </button>
            <div class="day-note-body" ${noteOpen ? '' : 'hidden'}>
              <textarea class="day-note-input" data-note-input="${di}" rows="3" placeholder="装备、预约、集合时间、想到的事……">${escapeHtml(note)}</textarea>
            </div>
          </div>
        </div>` : ''}`;

    wrap.appendChild(card);
  });

  wrap.scrollTop = prevScroll;
  state.plan.days.forEach((_, di) => loadDayWxBadge(di));
}

function toggleDayNote(di) {
  const wrap = document.querySelector(`.day-note[data-note-day="${di}"]`);
  if (!wrap) return;
  const body = wrap.querySelector('.day-note-body');
  if (!body) return;
  const willOpen = body.hidden;
  body.hidden = !willOpen;
  wrap.classList.toggle('open', willOpen);
  noteUi[di] = willOpen;
  if (willOpen) {
    const ta = body.querySelector('textarea');
    if (ta) {
      ta.focus();
      try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) { /* ignore */ }
    }
  }
}

async function loadDayWxBadge(di) {
  const day = state.plan.days[di];
  if (!day || !day.stops.length) {
    const el = document.querySelector(`[data-wxday="${di}"]`);
    if (el) el.textContent = '';
    return;
  }
  const poi = poiById(day.stops[0]);
  if (!poi) return;
  const date = dayDate(di);
  const stamp = date + '|' + poi.id;
  state.dayWxStamp[di] = stamp;
  try {
    const wx = await fetchWeather(poi, date);
    if (state.dayWxStamp[di] !== stamp) return;
    const el = document.querySelector(`[data-wxday="${di}"]`);
    if (el && wx) {
      el.innerHTML = `${wxIcon(wx.code, 18)}<span>${fmtTemp(wx.tmax)} / ${fmtTemp(wx.tmin)}</span>`;
    }
  } catch (e) { /* 天气拉取失败时保持 … */ }
}

/* ============================================================
   渲染：右侧天气 / 概况 / 提示
   ============================================================ */
function weatherSkeleton(poi, date) {
  return `
    <section class="wx-card">
      <div class="wx-loading">正在获取 ${escapeHtml(poi.name)} ${fmtMD(date)} 的天气…</div>
    </section>`;
}

function weatherErrorCard(poi, date) {
  return `
    <section class="wx-card">
      <div class="wx-error">
        <div class="wx-loc">${escapeHtml(poi.name)} · ${fmtMD(date)}</div>
        <p>天气数据获取失败，请检查网络后重试。</p>
        <button class="btn small" data-retry-wx>重试</button>
      </div>
    </section>`;
}

function wxStat(label, value) {
  return `<div class="wx-stat"><div class="wx-stat-label">${label}</div><div class="wx-stat-value">${value}</div></div>`;
}

function weatherCardHTML(wx, poi, date) {
  const info = WX[wx.code] || WX[2];
  const modeTag = wx.mode === 'archive'
    ? '<span class="tag ref">去年同期 · 参考</span>'
    : '<span class="tag live">天气预报</span>';
  const popLabel = wx.popMax != null ? '降水概率' : '降水量';
  const popValue = wx.popMax != null
    ? `${Math.round(wx.popMax)}%`
    : (wx.precipSum != null ? `${wx.precipSum.toFixed(1)} mm` : '—');

  return `
    <section class="wx-card">
      <div class="wx-top">
        <div class="wx-icon">${wxIcon(wx.code, 56)}</div>
        <div class="wx-main">
          <div class="wx-cond">${info.t} ${modeTag}</div>
          <div class="wx-temp">${fmtTemp(wx.tmax)}<span class="wx-low"> / ${fmtTemp(wx.tmin)}</span></div>
          <div class="wx-loc">${escapeHtml(poi.name)} · ${fmtMD(date)} ${weekdayCN(isoToDate(date))}</div>
        </div>
      </div>
      <div class="wx-stats">
        ${wxStat(popLabel, popValue)}
        ${wxStat('最大风速', wx.windMax != null ? `${Math.round(wx.windMax)} km/h` : '—')}
        ${wxStat('紫外线', wx.uv != null ? Math.round(wx.uv) : '—')}
        ${wxStat('日出', wx.sunrise)}
        ${wxStat('日落', wx.sunset)}
        ${wxStat('海拔', poi.alt != null ? `${poi.alt} m` : '—')}
      </div>
      <div class="wx-chart-wrap"><div id="wx-chart" class="wx-chart"></div></div>
    </section>`;
}

function renderSummary() {
  const el = $('#summary-slot');
  if (!el) return;
  const di = state.selDay;
  const day = state.plan.days[di];
  const stops = (day ? day.stops : []).map(poiById).filter(Boolean);
  const alts = stops.map(p => p.alt).filter(a => typeof a === 'number' && !isNaN(a));
  const maxAlt = alts.length ? Math.max(...alts) : null;
  const totals = computeLegTotals(di);

  const distTxt = totals ? fmtDistance(totals.distance) : '—';
  const timeTxt = totals ? fmtDuration(totals.time) : '—';

  let alertHTML = '';
  if (maxAlt != null && maxAlt >= 4500) {
    alertHTML = alertBlock('serious', '极高海拔', `今日最高点 ${maxAlt} m，避免剧烈运动，留意头痛、恶心等高原反应信号。`);
  } else if (maxAlt != null && maxAlt >= 3800) {
    alertHTML = alertBlock('warn', '高海拔', `今日最高点 ${maxAlt} m，行动放缓、多喝水、注意保暖。`);
  }

  const estNote = totals && totals.estimated
    ? '<div class="muted-note">时间含估算（步行 / 公交 / 骑行按经验速度；距离为驾车参考）</div>'
    : '';

  el.innerHTML = `
    <section class="summary">
      <div class="subcard-title">今日概况</div>
      <div class="stat-row">
        <div class="stat"><div class="l">最高海拔</div><div class="v">${maxAlt != null ? maxAlt : '—'}<span class="u">m</span></div></div>
        <div class="stat"><div class="l">今日在途</div><div class="v">${timeTxt}</div></div>
        <div class="stat"><div class="l">总里程</div><div class="v">${distTxt}<span class="u">km</span></div></div>
      </div>
      ${alertHTML}
      ${estNote}
    </section>`;
}

function alertBlock(kind, title, text) {
  const color = kind === 'serious' ? 'var(--serious)' : 'var(--warning)';
  return `
    <div class="alert ${kind}">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M12 3 2.5 20h19L12 3Z" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>
        <line x1="12" y1="9.5" x2="12" y2="14.5" stroke="${color}" stroke-width="2" stroke-linecap="round"/>
        <circle cx="12" cy="17.2" r="1.2" fill="${color}"/>
      </svg>
      <span><b>${title}</b> ${text}</span>
    </div>`;
}

function renderTips(wx) {
  const el = $('#tips-slot');
  if (!el) return;
  const tips = [];

  if (wx) {
    if (wx.popMax != null && wx.popMax >= 50) {
      tips.push({ k: 'rain', t: '降水概率偏高：普达措、巴拉格宗等步道湿滑，备好防滑鞋和雨具。' });
    } else if (wx.code >= 61 && wx.code <= 82) {
      tips.push({ k: 'rain', t: '有降雨：山路与栈道湿滑，行车和徒步都放慢一点。' });
    }
    if (wx.windMax != null && wx.windMax >= 30) {
      tips.push({ k: 'wind', t: '风力较大：草原和湖区开阔地带注意防风保暖。' });
    }
    if (wx.tmin != null && wx.tmin <= -3) {
      tips.push({ k: 'cold', t: '清晨气温低：路面可能有暗冰，早出发自驾减速慢行。' });
    }
    if (wx.uv != null && wx.uv >= 7) {
      tips.push({ k: 'uv', t: '紫外线强：高原日照足，SPF50+ 防晒、墨镜与帽子必备。' });
    }
    if (wx.mode === 'archive') {
      tips.push({ k: 'info', t: '该日期超出 16 天预报范围，以上为去年同期参考数据。' });
    }
  }

  tips.push({ k: 'alt', t: '高原提示：昼夜温差大，洋葱式穿搭；多喝水，首日别洗澡、别剧烈运动。' });

  el.innerHTML = `
    <section class="tips">
      <div class="subcard-title">出行提示</div>
      <ul>${tips.map(t => `<li><span class="tip-dot ${t.k}"></span>${t.t}</li>`).join('')}</ul>
    </section>`;
}

async function renderRightPanel() {
  const token = ++state.rightToken;
  const di = state.selDay;
  const day = state.plan.days[di];
  const date = dayDate(di);

  let wxPoi = state.selPoi ? poiById(state.selPoi) : null;
  if (!wxPoi) wxPoi = day.stops.length ? poiById(day.stops[0]) : poiById('dukezong');

  const slot = $('#weather-slot');
  slot.innerHTML = weatherSkeleton(wxPoi, date);

  let wx = null;
  let failed = false;
  try {
    wx = await fetchWeather(wxPoi, date);
  } catch (e) {
    failed = true;
  }
  if (token !== state.rightToken) return;

  if (failed || !wx) {
    slot.innerHTML = weatherErrorCard(wxPoi, date);
    renderTips(null);
    state.lastWx = null;
    return;
  }

  slot.innerHTML = weatherCardHTML(wx, wxPoi, date);
  renderTips(wx);
  state.lastWx = wx;
  requestAnimationFrame(() => drawWeatherChart(wx, '#wx-chart'));
}

/* ---------------- 天气图表（单轴、细线条、选择性标注、悬浮提示） ---------------- */
function drawWeatherChart(wx, sel) {
  const box = document.querySelector(sel || '#wx-chart');
  if (!box) return;
  const hours = (wx.hours || []).filter(o => o && o.temp != null && isFinite(o.temp));
  if (!hours.length) {
    box.innerHTML = '<div class="chart-empty">暂无逐小时气温数据</div>';
    return;
  }

  const W = Math.max(Math.round(box.clientWidth || 300), 240);
  const padX = 6;
  const tempH = 68;
  const gapY = 26;
  const popH = 22;
  const axisH = 18;
  const H = tempH + gapY + popH + axisH;
  const innerW = W - padX * 2;
  const xOf = h => padX + ((h + 0.5) / 24) * innerW;

  const temps = hours.map(o => o.temp);
  const tLo = Math.min(...temps);
  const tHi = Math.max(...temps);
  const span = Math.max(tHi - tLo, 2);
  const lo = tLo - span * 0.15;
  const hi = tHi + span * 0.15;
  const yOf = t => 18 + ((hi - t) / (hi - lo)) * (tempH - 30);

  const hasPop = hours.some(o => o.pop != null);
  const hasMm = hours.some(o => o.mm != null);
  const bandVal = o => hasPop ? (o.pop || 0) : (o.mm || 0);
  const bandMax = Math.max(hasPop ? 40 : 1, ...hours.map(bandVal));
  const bandTop = tempH + gapY;
  const yBand = v => bandTop + popH - (v / bandMax) * popH;

  const pts = hours.map(o => [xOf(o.h), yOf(o.temp)]);
  const pathD = 'M' + pts.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('L');

  const iHi = temps.indexOf(tHi);
  const iLo = temps.indexOf(tLo);
  const labelAt = (i, val) => {
    const x = xOf(hours[i].h);
    const y = yOf(val);
    const left = x > W * 0.62;
    const tx = left ? x - 9 : x + 9;
    const anchor = left ? 'end' : 'start';
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="#257de0" stroke="#fff" stroke-width="2"/>
      <text x="${tx.toFixed(1)}" y="${(y - 9).toFixed(1)}" text-anchor="${anchor}" font-size="11" font-weight="600" fill="#191919" paint-order="stroke" stroke="#fff" stroke-width="3" stroke-linejoin="round">${Math.round(val)}°</text>`;
  };

  let svg = `<svg class="wx-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="逐小时气温与降水图">`;

  [lo, (lo + hi) / 2, hi].forEach(t => {
    const y = yOf(t);
    svg += `<line x1="${padX}" y1="${y.toFixed(1)}" x2="${W - padX}" y2="${y.toFixed(1)}" stroke="#e7e7e7" stroke-width="1"/>`;
    svg += `<text x="${padX + 1}" y="${(y - 4).toFixed(1)}" font-size="10" fill="#9c9c9c">${Math.round(t)}°</text>`;
  });

  svg += `<path d="${pathD}L${xOf(23).toFixed(1)},${tempH}L${xOf(0).toFixed(1)},${tempH}Z" fill="#257de0" opacity="0.08"/>`;
  svg += `<path d="${pathD}" fill="none" stroke="#257de0" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  svg += labelAt(iHi, tHi);
  if (iLo !== iHi) svg += labelAt(iLo, tLo);

  if (hasPop || hasMm) {
    const slot = innerW / 24;
    const bw = Math.min(7, slot * 0.52);
    svg += `<line x1="${padX}" y1="${bandTop + popH}" x2="${W - padX}" y2="${bandTop + popH}" stroke="#e7e7e7" stroke-width="1"/>`;
    hours.forEach(o => {
      const v = bandVal(o);
      if (v <= 0) return;
      const x = xOf(o.h) - bw / 2;
      const y = yBand(v);
      svg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(bandTop + popH - y, 1).toFixed(1)}" rx="1.5" fill="${hasPop ? '#00b894' : '#257de0'}" opacity="0.85"/>`;
    });
    svg += `<text x="${padX + 1}" y="${bandTop - 8}" font-size="10" fill="#666">${hasPop ? '降水概率' : '降水量 mm'}</text>`;
  }

  [0, 6, 12, 18].forEach(h => {
    svg += `<text x="${xOf(h).toFixed(1)}" y="${H - 4}" font-size="10" fill="#9c9c9c" text-anchor="middle">${h}时</text>`;
  });
  svg += `<text x="${W - padX}" y="${H - 4}" font-size="10" fill="#9c9c9c" text-anchor="end">24时</text>`;
  svg += `<line id="wx-cross" x1="0" y1="4" x2="0" y2="${bandTop + popH}" stroke="#c2c2c2" stroke-width="1" stroke-dasharray="3 3" visibility="hidden"/>`;
  svg += '</svg>';

  box.innerHTML = svg + '<div class="chart-tip" hidden></div>';

  const tip = box.querySelector('.chart-tip');
  const cross = box.querySelector('#wx-cross');

  box.onmousemove = (e) => {
    const rect = box.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const hour = clamp(Math.floor((mx - padX) / innerW * 24), 0, 23);
    const o = hours.find(h2 => h2.h === hour);
    if (!o) { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); return; }

    const x = xOf(hour);
    cross.setAttribute('x1', x.toFixed(1));
    cross.setAttribute('x2', x.toFixed(1));
    cross.setAttribute('visibility', 'visible');

    const popLine = o.pop != null
      ? ` · 降水概率 ${Math.round(o.pop)}%`
      : (o.mm != null ? ` · 降水 ${o.mm.toFixed(1)} mm` : '');
    tip.innerHTML = `<b>${pad2(hour)}:00</b> · ${Math.round(o.temp)}°C${popLine}`;
    tip.hidden = false;

    const tw = tip.offsetWidth;
    tip.style.left = clamp(x - tw / 2, 4, W - tw - 4) + 'px';
    tip.style.top = Math.max(0, yOf(o.temp) - 36) + 'px';
  };
  box.onmouseleave = () => {
    tip.hidden = true;
    cross.setAttribute('visibility', 'hidden');
  };
}

/* ============================================================
   行程操作
   ============================================================ */
function selectDay(di) {
  if (di === state.selDay) return;
  state.selDay = clamp(di, 0, state.plan.days.length - 1);
  state.selPoi = null;
  closeMobileDrawer();
  refreshAll();
  fitDay(state.selDay);
}

function addPoiToDay(poiId, di) {
  const day = state.plan.days[di];
  if (!day) return;
  if (day.stops.includes(poiId)) {
    toast(`这个景点已在 Day ${di + 1} 里了`);
    return;
  }
  day.stops.push(poiId);
  syncLegs(day);
  state.selDay = di;
  state.selPoi = null;
  state.summaryRoute = {};
  savePlan();
  refreshAll();
  toast(`已加入 Day ${di + 1}`);
}

function removeStop(i) {
  const day = state.plan.days[state.selDay];
  if (!day || !day.stops[i]) return;
  day.stops.splice(i, 1);
  syncLegs(day);
  state.summaryRoute = {};
  savePlan();
  refreshAll();
}

function moveStop(i, dir) {
  const day = state.plan.days[state.selDay];
  if (!day) return;
  const j = dir === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= day.stops.length) return;
  const tmp = day.stops[i];
  day.stops[i] = day.stops[j];
  day.stops[j] = tmp;
  syncLegs(day);
  state.summaryRoute = {};
  savePlan();
  refreshAll();
}

function addDay() {
  if (state.plan.days.length >= MAX_DAYS) {
    toast(`最多支持 ${MAX_DAYS} 天`);
    return;
  }
  state.plan.days.push({ stops: [], note: '' });
  state.selDay = state.plan.days.length - 1;
  state.selPoi = null;
  state.summaryRoute = {};
  savePlan();
  refreshAll();
}

function removeDay(di) {
  if (state.plan.days.length <= 1) return;
  const ok = window.confirm(`删除 Day ${di + 1}？该天的景点会一并移除。`);
  if (!ok) return;
  state.plan.days.splice(di, 1);
  state.selDay = clamp(state.selDay, 0, state.plan.days.length - 1);
  state.selPoi = null;
  state.summaryRoute = {};
  state.dayWxStamp = {};
  Object.keys(noteUi).forEach(k => { delete noteUi[k]; });
  savePlan();
  refreshAll();
}

function refreshAll() {
  closeInfo();
  renderTopbar();
  const dateInput = $('#start-date');
  if (dateInput && dateInput.value !== state.plan.startDate) dateInput.value = state.plan.startDate;
  renderDays();
  renderMarkers();
  renderRoute();
  renderRightPanel();
}

/* ============================================================
   景点库
   ============================================================ */
function openLibrary(di) {
  state.libDay = clamp(typeof di === 'number' ? di : state.selDay, 0, state.plan.days.length - 1);
  const overlay = $('#library');
  overlay.hidden = false;
  const search = $('#lib-search');
  search.value = '';
  renderLibrary('');
  setTimeout(() => search.focus(), 30);
}

function closeLibrary() {
  $('#library').hidden = true;
}

function renderLibrary(query) {
  state.libDay = clamp(state.libDay, 0, state.plan.days.length - 1);
  const q = (query || '').trim();
  const list = allPois().filter(p => {
    if (!q) return true;
    const hay = p.name + (p.short || '') + p.tags.join('') + (p.note || '') + (p.area || '');
    return hay.includes(q);
  });

  $('#lib-target').innerHTML = state.plan.days.map((_, i) =>
    `<option value="${i}" ${i === state.libDay ? 'selected' : ''}>Day ${i + 1}（${fmtMD(dayDate(i))}）</option>`
  ).join('');

  const grid = $('#lib-grid');
  grid.innerHTML = list.map(p => {
    const dayIdx = state.plan.days.findIndex(d => d.stops.includes(p.id));
    const inTarget = state.plan.days[state.libDay].stops.includes(p.id);
    return `
      <article class="poi-card">
        <div class="poi-card-head">
          <div>
            <div class="poi-name">${escapeHtml(p.name)}</div>
            <div class="poi-meta">${CATEGORY_LABELS[p.cat] || ''} · ${escapeHtml(p.area || '')}${p.alt != null ? ' · 海拔 ' + p.alt + ' m' : ''}${p.custom ? ' · 自定义' : ''}</div>
          </div>
          <div class="poi-actions">
            ${inTarget
              ? `<span class="tag added">已在 Day ${state.libDay + 1}</span>`
              : `<button class="btn small primary" data-lib-add="${p.id}">加入</button>`}
            ${p.custom ? `<button class="icon-btn mini" data-del-custom="${p.id}" title="删除自定义景点">✕</button>` : ''}
          </div>
        </div>
        ${dayIdx >= 0 && !inTarget ? `<div class="poi-where">已在 Day ${dayIdx + 1}</div>` : ''}
        <p class="poi-note">${escapeHtml(p.note || '')}</p>
        <div class="poi-tags">${(p.tags || []).map(t => `<span class="tag">${escapeHtml(t)}</span>`).join('')}</div>
      </article>`;
  }).join('') || '<div class="lib-empty">没有匹配的景点</div>';
}

/* ============================================================
   自定义景点
   ============================================================ */
let cpResults = [];

function openCustomPoi() {
  cpResults = [];
  const overlay = $('#custom');
  if (!overlay) return;
  overlay.hidden = false;
  $('#cp-name').value = '';
  $('#cp-keyword').value = '';
  $('#cp-lng').value = '';
  $('#cp-lat').value = '';
  $('#cp-alt').value = '';
  $('#cp-note').value = '';
  $('#cp-results').innerHTML = '';
  $('#cp-selected').hidden = true;
  $('#cp-cat').innerHTML = Object.entries(CATEGORY_LABELS)
    .map(([k, v]) => `<option value="${k}"${k === 'scenic' ? ' selected' : ''}>${v}</option>`)
    .join('');
  setTimeout(() => $('#cp-name').focus(), 40);
}

function closeCustomPoi() {
  const overlay = $('#custom');
  if (overlay) overlay.hidden = true;
}

async function searchCustomPlaces() {
  if (!state.amapReady || !window.AMap || !AMap.PlaceSearch) {
    toast('请先配置高德 Key，再使用位置搜索');
    return;
  }
  const keyword = ($('#cp-keyword').value.trim() || $('#cp-name').value.trim());
  if (!keyword) { toast('先填写名称或搜索关键词'); return; }

  const box = $('#cp-results');
  box.innerHTML = '<div class="hint">搜索中…</div>';

  const runSearch = (opts) => new Promise(resolve => {
    try {
      const ps = new AMap.PlaceSearch(opts);
      ps.search(keyword, (status, result) => {
        const pois = (status === 'complete' && result && result.poiList && result.poiList.pois)
          ? result.poiList.pois : [];
        resolve(pois);
      });
    } catch (e) { resolve([]); }
  });

  let pois = await runSearch({ city: '533400', citylimit: false, pageSize: 8 });
  if (!pois.length) pois = await runSearch({ pageSize: 8 });
  cpResults = pois;

  if (!pois.length) {
    box.innerHTML = '<div class="hint">没有找到相关地点，可直接手动填写经纬度</div>';
    return;
  }

  box.innerHTML = pois.map((p, i) => {
    const lng = p.location ? p.location.getLng() : null;
    const lat = p.location ? p.location.getLat() : null;
    const addr = `${p.pname || ''}${p.cityname || ''}${p.adname || ''}${p.address || ''}`;
    return `<button type="button" class="cp-result" data-cp-i="${i}">
      <b>${escapeHtml(p.name || '')}</b>
      <span class="addr">${escapeHtml(addr)}</span>
      <span class="addr">${lng != null ? lng.toFixed(6) + ', ' + lat.toFixed(6) : ''}</span>
    </button>`;
  }).join('');
}

function pickCustomResult(i) {
  const p = cpResults[i];
  if (!p || !p.location) return;
  const lng = p.location.getLng();
  const lat = p.location.getLat();
  $('#cp-lng').value = lng.toFixed(6);
  $('#cp-lat').value = lat.toFixed(6);
  if (!$('#cp-name').value.trim() && p.name) $('#cp-name').value = p.name;
  const sel = $('#cp-selected');
  sel.hidden = false;
  sel.textContent = `已选位置：${p.name}（${lng.toFixed(6)}, ${lat.toFixed(6)}）`;
}

function saveCustomPoi() {
  const name = $('#cp-name').value.trim();
  const lng = parseFloat($('#cp-lng').value);
  const lat = parseFloat($('#cp-lat').value);
  const altRaw = $('#cp-alt').value.trim();
  const alt = altRaw === '' ? null : Number(altRaw);
  const cat = $('#cp-cat').value || 'scenic';
  const note = $('#cp-note').value.trim();

  if (!name) { toast('请填写名称'); return; }
  if (!isFinite(lng) || !isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90) {
    toast('请先搜索位置，或手动填写经纬度');
    return;
  }

  const poi = {
    id: 'custom-' + Date.now().toString(36),
    name,
    cat,
    lng: +lng.toFixed(6),
    lat: +lat.toFixed(6),
    alt: Number.isFinite(alt) ? alt : null,
    area: '自定义',
    stay: '',
    hours: '',
    tags: ['自定义'],
    note: note || '自定义添加的景点。',
    custom: true,
    gcj: true,
    created: Date.now()
  };
  state.customPois.push(poi);
  saveCustomPois();
  closeCustomPoi();
  if (!$('#library').hidden) renderLibrary($('#lib-search').value);
  renderMarkers();
  toast(`已加入景点库：${name}`);
}

function deleteCustomPoi(id) {
  const poi = state.customPois.find(p => p.id === id);
  if (!poi) return;
  if (!window.confirm(`删除自定义景点「${poi.name}」？它也会从行程中移除。`)) return;
  state.customPois = state.customPois.filter(p => p.id !== id);
  saveCustomPois();
  state.plan.days.forEach(d => { d.stops = d.stops.filter(s => s !== id); });
  savePlan();
  state.summaryRoute = {};
  if (state.selPoi === id) state.selPoi = null;
  refreshAll();
  if (!$('#library').hidden) renderLibrary($('#lib-search').value);
  toast('已删除');
}

/* ============================================================
   设备间同步（数据编码进链接，无需服务器）
   ============================================================ */
function b64urlEncode(str) {
  return btoa(unescape(encodeURIComponent(str)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function b64urlDecode(str) {
  let s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return decodeURIComponent(escape(atob(s)));
}

function buildSyncLink() {
  const payload = { v: 1, at: Date.now(), plan: state.plan, customPois: state.customPois };
  return `${location.origin}${location.pathname}#sync=${b64urlEncode(JSON.stringify(payload))}`;
}

function openSyncModal() {
  const overlay = $('#sync');
  if (!overlay) return;
  overlay.hidden = false;
  const input = $('#sync-link');
  input.value = '';
  input.placeholder = '生成中…';
  setTimeout(() => {
    try { input.value = buildSyncLink(); } catch (e) { toast('生成同步链接失败'); }
  }, 0);
}
function closeSyncModal() {
  const overlay = $('#sync');
  if (overlay) overlay.hidden = true;
}

function fallbackCopy(input, done) {
  input.removeAttribute('readonly');
  input.select();
  try { input.setSelectionRange(0, input.value.length); } catch (e) { /* ignore */ }
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  input.setAttribute('readonly', 'readonly');
  if (ok) done(); else toast('复制失败：请长按/右键手动复制');
}

function copySyncLink() {
  const input = $('#sync-link');
  if (!input || !input.value) return;
  const done = () => toast('链接已复制，发给自己即可');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(input.value).then(done).catch(() => fallbackCopy(input, done));
  } else {
    fallbackCopy(input, done);
  }
}

function parseSyncHash(hash) {
  const h = hash || location.hash || '';
  const m = /^#sync=([A-Za-z0-9\-_]+)$/.exec(h);
  if (!m) return null;
  try {
    const data = JSON.parse(b64urlDecode(m[1]));
    if (!data || !data.plan || typeof data.plan.startDate !== 'string' || !Array.isArray(data.plan.days)) return null;
    return data;
  } catch (e) { return null; }
}

function sanitizeImportedPois(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(p => p && p.id && p.name && typeof p.lng === 'number' && typeof p.lat === 'number')
    .map(p => ({ ...p, custom: true, gcj: true, area: p.area || '自定义', tags: Array.isArray(p.tags) ? p.tags : ['自定义'] }));
}

function applySyncData(data) {
  const custom = sanitizeImportedPois(data.customPois);
  const ids = new Set(POIS.map(p => p.id).concat(custom.map(p => p.id)));
  const days = data.plan.days.slice(0, MAX_DAYS).map(d => ({
    stops: Array.isArray(d.stops) ? d.stops.filter(id => ids.has(id)) : [],
    note: typeof d.note === 'string' ? d.note : '',
    legs: normalizeLegs(d.legs)
  }));
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(data.plan.startDate) ? data.plan.startDate : todayISO();

  state.plan = { startDate, days: days.length ? days : defaultPlan().days };
  state.customPois = custom;
  state.selDay = 0;
  state.selPoi = null;
  state.summaryRoute = {};
  state.dayWxStamp = {};
  Object.keys(noteUi).forEach(k => { delete noteUi[k]; });
  savePlan();
  saveCustomPois();
  refreshAll();
}

function maybeImportFromHash() {
  const data = parseSyncHash();
  if (!data) return;

  const startOk = /^\d{4}-\d{2}-\d{2}$/.test(data.plan.startDate);
  const n = data.plan.days.length;
  const count = Array.isArray(data.customPois) ? data.customPois.length : 0;
  const label = startOk ? fmtMD(data.plan.startDate) + ' 起 ' : '';
  const ok = window.confirm(
    `检测到同步数据：${label}${n} 天${count ? '，含 ' + count + ' 个自定义景点' : ''}。\n导入会覆盖本机当前行程，继续吗？`
  );
  if (ok) {
    applySyncData(data);
    toast('已导入最新行程');
  }
  try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { location.hash = ''; }
}

/* ============================================================
   设置
   ============================================================ */
function openSettings() {
  const overlay = $('#settings');
  overlay.hidden = false;
  $('#input-key').value = getAmapKey();
  $('#input-sec').value = getAmapSec();
  setTimeout(() => $('#input-key').focus(), 40);
}

function closeSettings() {
  $('#settings').hidden = true;
}

function saveSettings() {
  const key = $('#input-key').value.trim();
  const sec = $('#input-sec').value.trim();
  if (!key) {
    toast('请先填写高德 Key');
    return;
  }
  try {
    localStorage.setItem(LS_KEYS.key, key);
    localStorage.setItem(LS_KEYS.sec, sec);
  } catch (e) { /* ignore */ }
  location.reload();
}

/* ============================================================
   事件绑定与启动
   ============================================================ */
function bindEvents() {
  /* 行程列表 */
  $('#days').addEventListener('click', e => {
    const noteToggle = e.target.closest('[data-toggle-note]');
    if (noteToggle) { toggleDayNote(Number(noteToggle.dataset.toggleNote)); return; }

    const delDayBtn = e.target.closest('[data-delday]');
    if (delDayBtn) { removeDay(Number(delDayBtn.dataset.delday)); return; }

    const addStopBtn = e.target.closest('[data-add-stop]');
    if (addStopBtn) { openLibrary(state.selDay); return; }

    const moveBtn = e.target.closest('[data-move]');
    if (moveBtn) { moveStop(Number(moveBtn.dataset.i), moveBtn.dataset.move); return; }

    const delStopBtn = e.target.closest('[data-delstop]');
    if (delStopBtn) { removeStop(Number(delStopBtn.dataset.delstop)); return; }

    const focusEl = e.target.closest('[data-focus]');
    if (focusEl) {
      const poi = poiById(focusEl.dataset.focus);
      if (poi) focusPoi(poi);
      return;
    }

    const head = e.target.closest('[data-day]');
    if (head) { selectDay(Number(head.dataset.day)); }
  });

  /* 每日备注输入（防抖保存，避免打断输入） */
  $('#days').addEventListener('input', e => {
    const ta = e.target.closest('[data-note-input]');
    if (!ta) return;
    const di = Number(ta.dataset.noteInput);
    const day = state.plan.days[di];
    if (!day) return;
    day.note = ta.value;
    const wrap = ta.closest('.day-note');
    const preview = wrap ? wrap.querySelector('.day-note-preview') : null;
    if (preview) {
      const firstLine = ta.value.trim().split('\n')[0].slice(0, 42);
      preview.textContent = firstLine || '写下今天的提醒…';
    }
    savePlanSoon();
  });

  /* 路段交通方式切换 */
  $('#days').addEventListener('change', e => {
    const sel = e.target.closest('[data-leg-mode]');
    if (!sel) return;
    const wrap = sel.closest('[data-leg-day]');
    if (!wrap) return;
    const di = Number(wrap.dataset.legDay);
    const i = Number(sel.dataset.legMode);
    const day = state.plan.days[di];
    if (!day) return;
    syncLegs(day);
    if (!day.legs[i]) day.legs[i] = { mode: 'drive', detail: '' };
    day.legs[i].mode = TRANSPORT_MODES[sel.value] ? sel.value : 'drive';
    savePlanSoon();
    updateSegText(di, i);
    renderSummary();
  });

  /* 路段交通详情（手动填写，随计划保存） */
  $('#days').addEventListener('input', e => {
    const input = e.target.closest('[data-leg-detail]');
    if (!input) return;
    const wrap = input.closest('[data-leg-day]');
    if (!wrap) return;
    const di = Number(wrap.dataset.legDay);
    const i = Number(input.dataset.legDetail);
    const day = state.plan.days[di];
    if (!day) return;
    syncLegs(day);
    if (!day.legs[i]) day.legs[i] = { mode: 'drive', detail: '' };
    day.legs[i].detail = input.value;
    savePlanSoon();
  });

  $('#btn-add-day').addEventListener('click', addDay);
  $('#btn-sync').addEventListener('click', openSyncModal);
  $('#btn-copy-sync').addEventListener('click', copySyncLink);
  const syncOverlay = $('#sync');
  syncOverlay.addEventListener('click', e => {
    if (e.target === syncOverlay || e.target.closest('[data-close-sync]')) closeSyncModal();
  });

  $('#start-date').addEventListener('change', e => {
    const v = e.target.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
    state.plan.startDate = v;
    state.summaryRoute = {};
    state.dayWxStamp = {};
    savePlan();
    refreshAll();
  });

  /* 顶栏 / 设置 / 地图控件 */
  $('#btn-settings').addEventListener('click', openSettings);
  $('#btn-open-settings').addEventListener('click', openSettings);
  $('#btn-save-key').addEventListener('click', saveSettings);
  $('#btn-fit').addEventListener('click', fitAll);

  $('#btn-reset-plan').addEventListener('click', () => {
    if (!window.confirm('恢复为示例行程？当前行程会被覆盖。')) return;
    try { localStorage.removeItem(LS_KEYS.plan); } catch (e) { /* ignore */ }
    state.plan = defaultPlan();
    state.selDay = 0;
    state.selPoi = null;
    state.summaryRoute = {};
    state.dayWxStamp = {};
    Object.keys(noteUi).forEach(k => { delete noteUi[k]; });
    state.selPoi = null;
    savePlan();
    refreshAll();
    closeSettings();
    toast('已恢复示例行程');
  });

  $('#btn-clear-cache').addEventListener('click', () => {
    try {
      localStorage.removeItem(LS_KEYS.geo);
      localStorage.removeItem(LS_KEYS.routes);
    } catch (e) { /* ignore */ }
    state.geoCache = {};
    state.routeCache = {};
    renderMarkers();
    renderRoute();
    toast('已清除坐标校准与路线缓存');
  });

  /* 弹窗关闭 */
  const libraryOverlay = $('#library');
  libraryOverlay.addEventListener('click', e => {
    if (e.target === libraryOverlay || e.target.closest('[data-close-library]')) closeLibrary();
  });
  libraryOverlay.addEventListener('change', e => {
    if (e.target.id === 'lib-target') {
      state.libDay = Number(e.target.value) || 0;
      renderLibrary($('#lib-search').value);
    }
  });
  libraryOverlay.addEventListener('click', e => {
    const delBtn = e.target.closest('[data-del-custom]');
    if (delBtn) {
      deleteCustomPoi(delBtn.dataset.delCustom);
      return;
    }
    const addBtn = e.target.closest('[data-lib-add]');
    if (addBtn) {
      addPoiToDay(addBtn.dataset.libAdd, state.libDay);
      renderLibrary($('#lib-search').value);
    }
  });
  $('#lib-search').addEventListener('input', debounce(e => renderLibrary(e.target.value), 120));

  /* 自定义景点 */
  $('#btn-custom-poi').addEventListener('click', openCustomPoi);
  $('#btn-cp-search').addEventListener('click', searchCustomPlaces);
  $('#btn-cp-save').addEventListener('click', saveCustomPoi);
  $('#cp-results').addEventListener('click', e => {
    const item = e.target.closest('[data-cp-i]');
    if (item) pickCustomResult(Number(item.dataset.cpI));
  });
  const customOverlay = $('#custom');
  customOverlay.addEventListener('click', e => {
    if (e.target === customOverlay || e.target.closest('[data-close-custom]')) closeCustomPoi();
  });
  ['cp-name', 'cp-keyword'].forEach(id => {
    const input = document.getElementById(id);
    if (input) input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); searchCustomPlaces(); }
    });
  });

  const settingsOverlay = $('#settings');
  settingsOverlay.addEventListener('click', e => {
    if (e.target === settingsOverlay || e.target.closest('[data-close-settings]')) closeSettings();
  });

  /* 地图信息窗 & 天气卡上的按钮（内容动态生成，挂在 document 上代理） */
  document.addEventListener('click', e => {
    const addBtn = e.target.closest('[data-add-poi]');
    if (addBtn) {
      addPoiToDay(addBtn.dataset.addPoi, state.selDay);
      closeInfo();
      return;
    }
    const wxBtn = e.target.closest('[data-focus-wx]');
    if (wxBtn) {
      const poi = poiById(wxBtn.dataset.focusWx);
      if (poi) { closeInfo(); focusPoi(poi); }
      return;
    }
    if (e.target.closest('[data-close-info]')) { closeInfo(); return; }

    if (e.target.closest('[data-retry-wx]')) { renderRightPanel(); return; }
  });

  /* 移动端：左侧行程抽屉 */
  $('#btn-toggle-left').addEventListener('click', () => {
    $('#panel-left').classList.toggle('open');
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      closeLibrary();
      closeSettings();
      closeCustomPoi();
      closeSyncModal();
      closeInfo();
    }
  });

  window.addEventListener('resize', debounce(() => {
    if (state.lastWx) drawWeatherChart(state.lastWx, '#wx-chart');
  }, 160));
}

function focusPoi(poi) {
  state.selPoi = poi.id;
  closeMobileDrawer();
  renderRightPanel();
  if (state.map) {
    const pos = poiGeo(poi);
    state.map.setZoomAndCenter(Math.max(state.map.getZoom(), 12), pos, false, 400);
    openInfo(poi);
  } else {
    toast(`${poi.name} · 海拔 ${poi.alt} m（地图未加载）`);
  }
}

function closeMobileDrawer() {
  const panel = $('#panel-left');
  if (panel) panel.classList.remove('open');
}

let booted = false;
function boot() {
  if (booted) return;
  booted = true;
  bindEvents();

  const versionLine = $('#version-line');
  if (versionLine) {
    versionLine.innerHTML = `当前版本 v${APP_VERSION} · <a href="https://github.com/lingning418/shangrila-trip-map/releases" target="_blank" rel="noreferrer">更新日志</a>`;
  }
  $('#start-date').value = state.plan.startDate;

  refreshAll();
  maybeImportFromHash();

  if (!getAmapKey()) {
    $('#map-empty').hidden = false;
    openSettings();
  } else {
    loadAMap();
  }
}

document.addEventListener('DOMContentLoaded', boot);