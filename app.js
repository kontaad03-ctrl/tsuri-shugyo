"use strict";
/* 釣り修行 PWA
   仮説→結果→振り返りの一直線。記録は端末内（IndexedDB）に保存し、
   非公開GitHubリポジトリへ自動バックアップする（オフライン時はキュー）。 */

const PREFS = ["北海道","青森県","岩手県","宮城県","秋田県","山形県","福島県",
  "茨城県","栃木県","群馬県","埼玉県","千葉県","東京都","神奈川県","新潟県",
  "富山県","石川県","福井県","山梨県","長野県","岐阜県","静岡県","愛知県",
  "三重県","滋賀県","京都府","大阪府","兵庫県","奈良県","和歌山県","鳥取県",
  "島根県","岡山県","広島県","山口県","徳島県","香川県","愛媛県","高知県",
  "福岡県","佐賀県","長崎県","熊本県","大分県","宮崎県","鹿児島県","沖縄県"];
const METHODS = ["アジング","エギング","ショアジギング","その他"];
const SPECIES = ["アジ","アオリイカ","コウイカ","ヤリイカ","ブリ（青物）","サバ",
  "シイラ","アイナメ","メバル","ソイ","クロダイ","マダイ","その他"];
const WIND_DIRS = ["北","北北東","北東","東北東","東","東南東","南東","南南東",
  "南","南南西","南西","西南西","西","西北西","北西","北北西"];
const BACKUP_PATH = "backup/tsuri-shugyo-backup.json";
const PHOTO_MAX_LONG_SIDE = 1280;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad2 = (n) => String(n).padStart(2, "0");
function dateStr(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function addDays(ds, n) {
  const d = new Date(ds + "T00:00:00");
  d.setDate(d.getDate() + n);
  return dateStr(d);
}
const WEEKDAYS = ["日","月","火","水","木","金","土"];
function dateLabel(ds) {
  const d = new Date(ds + "T00:00:00");
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEKDAYS[d.getDay()]}）`;
}
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}
let toastTimer = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3400);
}

/* ---------- IndexedDB ---------- */
const DB_NAME = "tsuri-shugyo";
let dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("trips", { keyPath: "id" });
        db.createObjectStore("photos", { keyPath: "id" });
        db.createObjectStore("queue", { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}
async function idb(store, mode, run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = run(tx.objectStore(store));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
const dbGetAll = (store) => idb(store, "readonly", (s) => s.getAll());
const dbGet = (store, key) => idb(store, "readonly", (s) => s.get(key));
const dbPut = (store, val) => idb(store, "readwrite", (s) => s.put(val));
const dbDelete = (store, key) => idb(store, "readwrite", (s) => s.delete(key));

/* ---------- 設定（localStorage） ---------- */
const settings = {
  get station() {
    try { return JSON.parse(localStorage.getItem("ts_station") || "null"); }
    catch { return null; }
  },
  set station(v) { localStorage.setItem("ts_station", JSON.stringify(v)); },
  get backupEnabled() { return localStorage.getItem("ts_backup_enabled") === "1"; },
  set backupEnabled(v) { localStorage.setItem("ts_backup_enabled", v ? "1" : "0"); },
  get backupRepo() { return localStorage.getItem("ts_backup_repo") || ""; },
  set backupRepo(v) { localStorage.setItem("ts_backup_repo", v); },
  get backupToken() { return localStorage.getItem("ts_backup_token") || ""; },
  set backupToken(v) {
    if (v) localStorage.setItem("ts_backup_token", v);
    else localStorage.removeItem("ts_backup_token");
  },
  get lastBackupAt() { return localStorage.getItem("ts_last_backup_at") || ""; },
  set lastBackupAt(v) { localStorage.setItem("ts_last_backup_at", v); },
};

/* ---------- 状態 ---------- */
let stations = [];           // {pc,hc,name,lat,lon,pref}
let stationSource = "";
let currentStation = null;
let tideDays = [];           // [{date,title,range,flood:[{time,cm}],edd:[...],hourly:[cm...]}]
let tideAvg = null;          // {avg, spring, neap, note}
let tideFetchedAt = null;
let weatherDays = new Map(); // date -> summary
let weatherSource = "";
let weatherFetchedAt = null;
let selectedDate = dateStr(new Date());
let trips = [];
let openTripId = null;
const photoUrls = new Map();

/* ---------- 地点選択 ---------- */
async function loadStations() {
  const res = await fetch("data/jma-stations.json");
  const data = await res.json();
  stationSource = data.source || "";
  stations = data.stations.map((s) => ({
    code: s[0], name: s[1], pref: s[2], city: s[3], lat: s[4], lon: s[5],
  }));
  const prefSel = $("prefSelect");
  const prefsWithStations = PREFS.filter((p) => stations.some((s) => s.pref === p));
  prefSel.innerHTML = prefsWithStations
    .map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
  const saved = settings.station;
  const initial = (saved && stations.find((s) => s.code === saved.code)) ||
    stations.find((s) => s.code === "AO") || stations[0];
  selectStation(initial, false);
}
function stationsOfPref(pref) {
  return stations.filter((s) => s.pref === pref)
    .sort((a, b) => b.lat - a.lat || a.name.localeCompare(b.name, "ja"));
}
function fillStationSelect(pref, selected) {
  const list = stationsOfPref(pref);
  $("stationSelect").innerHTML = list.map((s) =>
    `<option value="${esc(s.code)}"${selected && s.code === selected.code ? " selected" : ""}>${esc(s.name)}（${esc(s.city)}）</option>`
  ).join("");
}
function selectStation(station, reload = true) {
  if (!station) return;
  currentStation = station;
  settings.station = { code: station.code };
  $("prefSelect").value = station.pref;
  fillStationSelect(station.pref, station);
  $("stationInfo").textContent =
    `${station.pref}・${station.name}（${station.city}／気象庁地点記号 ${station.code}）の潮汐と天気を表示します。`;
  if (reload) refreshConditions();
}
function bindStationUi() {
  $("prefSelect").addEventListener("change", (e) => {
    const list = stationsOfPref(e.target.value);
    if (list.length) selectStation(list[0]);
  });
  $("stationSelect").addEventListener("change", (e) => {
    selectStation(stations.find((s) => s.code === e.target.value));
  });
  $("stationSearch").addEventListener("input", (e) => {
    const q = e.target.value.trim();
    const box = $("stationSearchResults");
    if (!q) { box.innerHTML = ""; return; }
    const hits = stations.filter((s) =>
      s.name.includes(q) || s.city.includes(q) || s.pref.includes(q)).slice(0, 24);
    box.innerHTML = hits.length
      ? hits.map((s) =>
          `<button type="button" data-code="${esc(s.code)}">${esc(s.pref)}・${esc(s.name)}</button>`).join("")
      : `<span class="note">見つかりませんでした</span>`;
    box.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      selectStation(stations.find((s) => s.code === b.dataset.code));
      box.innerHTML = "";
      $("stationSearch").value = "";
    }));
  });
}

/* ---------- 天気・風・波・水温 ---------- */
const WEATHER_CODES = {
  0: "快晴", 1: "晴れ", 2: "晴れ時々曇り", 3: "曇り", 45: "霧", 48: "霧",
  51: "弱い霧雨", 53: "霧雨", 55: "強い霧雨", 56: "着氷性の霧雨", 57: "着氷性の霧雨",
  61: "弱い雨", 63: "雨", 65: "強い雨", 66: "着氷性の雨", 67: "着氷性の雨",
  71: "弱い雪", 73: "雪", 75: "強い雪", 77: "雪粒",
  80: "弱いにわか雨", 81: "にわか雨", 82: "強いにわか雨",
  85: "にわか雪", 86: "強いにわか雪", 95: "雷雨", 96: "雹を伴う雷雨", 99: "雹を伴う雷雨",
};
async function fetchWeather(station) {
  const lat = station.lat.toFixed(3), lon = station.lon.toFixed(3);
  const fcUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m` +
    `&forecast_days=7&timezone=Asia%2FTokyo&wind_speed_unit=ms`;
  const marUrl = `https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}` +
    `&hourly=wave_height,wave_direction,wave_period,sea_surface_temperature&forecast_days=7&timezone=Asia%2FTokyo`;
  let fc = null, mar = null;
  try { const r = await fetch(fcUrl); if (r.ok) fc = await r.json(); } catch {}
  try { const r = await fetch(marUrl); if (r.ok) mar = await r.json(); } catch {}
  weatherSource = "Open-Meteo";
  if (!fc?.hourly?.time?.length) {
    fc = await fetchMetNorway(station);
    if (fc) weatherSource = "MET Norway（予備。波・突風なし）";
  }
  weatherFetchedAt = new Date();
  weatherDays = summarizeWeather(fc, mar);
}
async function fetchMetNorway(station) {
  try {
    const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${station.lat.toFixed(3)}&lon=${station.lon.toFixed(3)}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const hourly = { time: [], temperature_2m: [], precipitation_probability: [],
      precipitation_amount: [], weather_code: [], wind_speed_10m: [],
      wind_direction_10m: [], wind_gusts_10m: [] };
    for (const ts of data?.properties?.timeseries || []) {
      const jst = new Date(new Date(ts.time).getTime() + 9 * 3600 * 1000);
      hourly.time.push(`${jst.getUTCFullYear()}-${pad2(jst.getUTCMonth() + 1)}-${pad2(jst.getUTCDate())}T${pad2(jst.getUTCHours())}:00`);
      const d = ts.data?.instant?.details || {};
      hourly.temperature_2m.push(d.air_temperature ?? null);
      const amt = ts.data?.next_1_hours?.details?.precipitation_amount;
      hourly.precipitation_probability.push(null);
      hourly.precipitation_amount.push(amt ?? null);
      hourly.weather_code.push(null);
      hourly.wind_speed_10m.push(d.wind_speed ?? null);
      hourly.wind_direction_10m.push(d.wind_from_direction ?? null);
      hourly.wind_gusts_10m.push(null);
    }
    return { hourly };
  } catch { return null; }
}
function summarizeWeather(fc, mar) {
  const days = new Map();
  const get = (ds) => {
    if (!days.has(ds)) days.set(ds, {
      temps: [], windMax: null, windDirAtMax: null, gustMax: null,
      precipMax: null, precipAmountMax: null, waveMax: null, ssts: [], codes: [],
      hours: Array.from({ length: 24 }, () => null),
    });
    return days.get(ds);
  };
  const getHour = (t) => {
    const ds = t.slice(0, 10), h = Number(t.slice(11, 13));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ds) || !(h >= 0 && h < 24)) return null;
    const d = get(ds);
    if (!d.hours[h]) d.hours[h] = { hour: h };
    return d.hours[h];
  };
  const fh = fc?.hourly;
  if (fh?.time) fh.time.forEach((t, i) => {
    const d = get(t.slice(0, 10));
    const hr = getHour(t);
    const temp = fh.temperature_2m?.[i];
    if (temp != null) d.temps.push(temp);
    if (hr) {
      hr.temp = temp ?? null;
      hr.code = fh.weather_code?.[i] ?? null;
      hr.wind = fh.wind_speed_10m?.[i] ?? null;
      hr.windDir = fh.wind_direction_10m?.[i] ?? null;
      hr.gust = fh.wind_gusts_10m?.[i] ?? null;
      hr.precip = fh.precipitation_probability?.[i] ?? null;
      hr.precipAmount = fh.precipitation_amount?.[i] ?? null;
    }
    const wind = fh.wind_speed_10m?.[i];
    if (wind != null && (d.windMax == null || wind > d.windMax)) {
      d.windMax = wind;
      d.windDirAtMax = fh.wind_direction_10m?.[i] ?? null;
    }
    const gust = fh.wind_gusts_10m?.[i];
    if (gust != null) d.gustMax = Math.max(d.gustMax ?? 0, gust);
    const precip = fh.precipitation_probability?.[i];
    if (precip != null) d.precipMax = Math.max(d.precipMax ?? 0, precip);
    const precipAmount = fh.precipitation_amount?.[i];
    if (precipAmount != null)
      d.precipAmountMax = Math.max(d.precipAmountMax ?? 0, precipAmount);
    const h = Number(t.slice(11, 13));
    const code = fh.weather_code?.[i];
    if (code != null && h >= 6 && h <= 18) d.codes.push(code);
  });
  const mh = mar?.hourly;
  if (mh?.time) mh.time.forEach((t, i) => {
    const d = get(t.slice(0, 10));
    const hr = getHour(t);
    const wave = mh.wave_height?.[i];
    if (wave != null) d.waveMax = Math.max(d.waveMax ?? 0, wave);
    const sst = mh.sea_surface_temperature?.[i];
    if (sst != null) d.ssts.push(sst);
    if (hr) {
      hr.wave = wave ?? null;
      hr.waveDir = mh.wave_direction?.[i] ?? null;
      hr.wavePeriod = mh.wave_period?.[i] ?? null;
      hr.sst = sst ?? null;
    }
  });
  for (const d of days.values()) {
    d.tempMin = d.temps.length ? Math.min(...d.temps) : null;
    d.tempMax = d.temps.length ? Math.max(...d.temps) : null;
    d.sst = d.ssts.length ? d.ssts.reduce((a, b) => a + b, 0) / d.ssts.length : null;
    d.code = d.codes.length
      ? d.codes.sort((a, b) =>
          d.codes.filter((c) => c === b).length - d.codes.filter((c) => c === a).length)[0]
      : null;
    delete d.temps; delete d.ssts; delete d.codes;
  }
  return days;
}
function dirNameArrow(deg) {
  if (deg == null || Number.isNaN(deg)) return null;
  const name = WIND_DIRS[Math.round(deg / 22.5) % 16];
  const arrow = "↑↗→↘↓↙←↖"[Math.round(((deg + 180) % 360) / 45) % 8];
  return { name, arrow };
}
function windText(w) {
  if (!w || w.windMax == null) return "—";
  const d = dirNameArrow(w.windDirAtMax);
  if (!d) return `${w.windMax.toFixed(1)}m/s`;
  return `${d.name} ${w.windMax.toFixed(1)}m/s ${d.arrow}`;
}
function safetyJudge(w) {
  if (!w) return null;
  const wind = w.windMax ?? 0, gust = w.gustMax ?? 0, wave = w.waveMax ?? 0;
  if (wind >= 10 || gust >= 15 || wave >= 1.5)
    return { level: "stop", text: "強風・高波の予報です。中止を推奨します（目安）。現地の警報・注意報と立入禁止表示を必ず確認してください。" };
  if (wind >= 7 || gust >= 12 || wave >= 1.0)
    return { level: "caution", text: "風・波が強めの予報です。風裏を選ぶ、短時間にするなど無理のない計画にしてください（目安）。" };
  return { level: "ok", text: "風・波は穏やかな予報です。ただし現地表示と最新の警報・注意報を優先してください。" };
}
const WEATHER_SHORT = {
  0: "快晴", 1: "晴れ", 2: "晴曇", 3: "曇り", 45: "霧", 48: "霧",
  51: "霧雨", 53: "霧雨", 55: "霧雨", 56: "霧雨", 57: "霧雨",
  61: "小雨", 63: "雨", 65: "大雨", 66: "雨", 67: "雨",
  71: "小雪", 73: "雪", 75: "大雪", 77: "雪粒",
  80: "にわか雨", 81: "にわか雨", 82: "にわか雨",
  85: "にわか雪", 86: "にわか雪", 95: "雷雨", 96: "雷雨", 99: "雷雨",
};
function fmtVal(v, digits, unit = "") {
  return v == null || Number.isNaN(v) ? "—" : `${v.toFixed(digits)}${unit}`;
}
function hourlyWeatherHtml(w) {
  const tideDay = tideDays.find((d) => d.date === selectedDate);
  const now = new Date();
  const isToday = selectedDate === dateStr(now);
  const nowHour = now.getHours();
  const isMet = weatherSource.startsWith("MET Norway");
  const fetched = weatherFetchedAt
    ? `${weatherFetchedAt.getMonth() + 1}/${weatherFetchedAt.getDate()} ${pad2(weatherFetchedAt.getHours())}:${pad2(weatherFetchedAt.getMinutes())}取得`
    : "";
  const cellCls = (h, extra = "") =>
    `${isToday && h === nowHour ? " now-col" : ""}${h % 6 === 0 ? " major-col" : ""}${extra ? " " + extra : ""}`;
  const levelCls = (v, caution, stop) =>
    v == null ? "" : v >= stop ? " lv-stop" : v >= caution ? " lv-caution" : "";
  const row = (label, values) =>
    `<tr><th scope="row">${label}</th>${values.join("")}</tr>`;
  const hours = Array.from({ length: 24 }, (_, h) => h);
  const at = (h) => w.hours?.[h] || {};
  const dirCell = (h, deg) => {
    const d = dirNameArrow(deg);
    return `<td class="${cellCls(h)}">${d ? `${esc(d.name)}<span class="dir-arrow">${d.arrow}</span>` : "—"}</td>`;
  };
  const numCell = (h, v, digits, unit, caution, stop) =>
    `<td class="${cellCls(h, caution != null ? levelCls(v, caution, stop) : "")}">${fmtVal(v, digits, unit)}</td>`;
  const hasWaveDetail = w.hours?.some((hr) => hr && (hr.waveDir != null || hr.wavePeriod != null));
  return `
  <div class="hourly-head">
    <h3>時間ごとの予報</h3>
    <span class="note">横スクロールできます</span>
  </div>
  <p class="note hourly-note">${esc(dateLabel(selectedDate))}・出典：${esc(weatherSource || "—")}${fetched ? `（${fetched}）` : ""}。風向き・波向きは来る向き、矢印は進む向きです。潮位は上の潮汐グラフと同じ時刻です。${isMet ? "予備データのため突風・波は表示されず、時間の間隔が粗い場合があります。" : ""}</p>
  <div class="hourly-scroll" id="hourlyScroll" tabindex="0" aria-label="${esc(dateLabel(selectedDate))}の時間ごとの天気・風・波（横スクロールできます）">
    <table class="hourly-table">
      <thead><tr><th scope="col">時刻</th>${hours.map((h) =>
        `<th scope="col" class="${cellCls(h)}">${h}時${isToday && h === nowHour ? `<span class="now-label">今</span>` : ""}</th>`).join("")}</tr></thead>
      <tbody>
        ${row("潮位", hours.map((h) => numCell(h, tideDay?.hourly?.[h] ?? null, 0, "cm")))}
        ${row("天気", hours.map((h) => {
          const code = at(h).code;
          return `<td class="${cellCls(h)}" title="${code != null ? esc(WEATHER_CODES[code] || "") : ""}">${code != null ? esc(WEATHER_SHORT[code] || WEATHER_CODES[code] || "—") : "—"}</td>`;
        }))}
        ${row("気温", hours.map((h) => numCell(h, at(h).temp, 0, "℃")))}
        ${row("風向き", hours.map((h) => dirCell(h, at(h).windDir)))}
        ${row("風速", hours.map((h) => numCell(h, at(h).wind, 1, "", 7, 10)))}
        ${row("突風", hours.map((h) => numCell(h, at(h).gust, 1, "", 12, 15)))}
        ${isMet
          ? row("降水量", hours.map((h) => numCell(h, at(h).precipAmount, 1, "mm")))
          : row("降水確率", hours.map((h) => numCell(h, at(h).precip, 0, "%")))}
        ${row("波高", hours.map((h) => numCell(h, at(h).wave, 1, "m", 1.0, 1.5)))}
        ${hasWaveDetail ? row("波向き", hours.map((h) => dirCell(h, at(h).waveDir))) : ""}
        ${hasWaveDetail ? row("波周期", hours.map((h) => numCell(h, at(h).wavePeriod, 0, "秒"))) : ""}
        ${row("水温", hours.map((h) => numCell(h, at(h).sst, 1, "℃")))}
      </tbody>
    </table>
  </div>
  <p class="note hourly-unit">風速・突風の単位はm/s。色付きは目安で、風速7・突風12・波高1.0m以上が注意、風速10・突風15・波高1.5m以上が中止推奨の目安です。</p>`;
}
function renderWeather() {
  const w = weatherDays.get(selectedDate);
  const box = $("weatherBox");
  if (!w) {
    box.innerHTML = `<p class="note">${dateLabel(selectedDate)}の天気を取得できませんでした（オフライン等）。</p>`;
    $("safetyBox").innerHTML = "";
    return;
  }
  const isMet = weatherSource.startsWith("MET Norway");
  const cell = (label, value, sub = "") =>
    `<div class="weather-cell"><div class="label">${label}</div><div class="value">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;
  box.innerHTML = `<div class="weather-grid">
    ${cell("天気", w.code != null ? esc(WEATHER_CODES[w.code] || "—") : "—",
      w.tempMin != null ? `${w.tempMin.toFixed(0)}〜${w.tempMax.toFixed(0)}℃` : "")}
    ${cell("風（最大）", windText(w), w.gustMax != null ? `突風 ${w.gustMax.toFixed(1)}m/s` : "")}
    ${cell("波高（最大）", w.waveMax != null ? `${w.waveMax.toFixed(1)}m` : "—")}
    ${cell("水温", w.sst != null ? `${w.sst.toFixed(1)}℃` : "—")}
    ${isMet
      ? cell("降水量（最大）", w.precipAmountMax != null ? `${w.precipAmountMax.toFixed(1)}mm` : "—", "1時間あたり")
      : cell("降水確率（最大）", w.precipMax != null ? `${Math.round(w.precipMax)}%` : "—")}
  </div>${hourlyWeatherHtml(w)}`;
  const safety = safetyJudge(w);
  $("safetyBox").innerHTML = safety
    ? `<div class="safety ${safety.level}">${esc(safety.text)}</div>` : "";
  // 今日は「今」の時刻が見える位置から始める
  const scroller = $("hourlyScroll");
  if (scroller && selectedDate === dateStr(new Date())) {
    const hourW = 54, labelW = 74;
    scroller.scrollLeft = Math.max(0,
      labelW + new Date().getHours() * hourW - scroller.clientWidth / 3);
  }
}

/* ---------- 潮汐 ----------
   取得の優先順位:
   1. 同一オリジンの data/jma/{年}/{地点記号}.json
      （tools/fetch_jma_tide.py / GitHub Actions が気象庁潮位表テキストから生成）
   2. 気象庁潮位表テキストへ直接アクセス（CORSで遮断される場合は失敗する）
   3. 最寄りの tide736.net 港（代替であることと距離を明示）
   推測で潮位は作らない。取れなければ「取得できませんでした」と出す。 */
let tideSourceLabel = "";
let tideSubstitute = null; // {name, distKm} 代替地点を使った場合

function moonAge(date) {
  const synodic = 29.530588853;
  const ref = Date.UTC(2000, 0, 6, 18, 14); // 既知の新月
  const days = (date.getTime() - ref) / 86400000;
  return ((days % synodic) + synodic) % synodic;
}
function tideNameFromAge(age) {
  const a = age;
  if (a < 2 || a >= 27.53 || (a >= 12.77 && a < 16.77)) return "大潮";
  if ((a >= 2 && a < 6) || (a >= 16.77 && a < 20.77)) return "中潮";
  if ((a >= 6 && a < 9) || (a >= 20.77 && a < 23.77)) return "小潮";
  if ((a >= 9 && a < 10) || (a >= 23.77 && a < 24.77)) return "長潮";
  if ((a >= 10 && a < 11) || (a >= 24.77 && a < 25.77)) return "若潮";
  return "中潮";
}
function dayRange(day) {
  const highs = day.highs.map((h) => h.cm);
  const lows = day.lows.map((l) => l.cm);
  if (highs.length && lows.length) return Math.max(...highs) - Math.min(...lows);
  if (day.hourly?.length) return Math.max(...day.hourly) - Math.min(...day.hourly);
  return null;
}
function finalizeTideDay(day) {
  const d = new Date(day.date + "T12:00:00");
  day.moonAge = moonAge(d);
  if (!day.title) day.title = tideNameFromAge(day.moonAge);
  day.range = dayRange(day);
  return day;
}
function computeAvgRange(days, note) {
  const withRange = days.filter((d) => d.range != null);
  if (!withRange.length) return null;
  const mean = (arr) => arr.length
    ? arr.reduce((a, b) => a + b.range, 0) / arr.length : null;
  return {
    avg: mean(withRange),
    spring: mean(withRange.filter((d) => d.title === "大潮")),
    neap: mean(withRange.filter((d) => d.title === "小潮")),
    days: withRange.length,
    note,
  };
}
/* 気象庁潮位表テキスト（固定長）の解析。
   1行 = 毎時潮位24件×3文字 + 年2桁月2桁日2桁 + 地点記号2文字
         + 満潮（時刻4文字+潮位3文字）×4 + 干潮（同）×4。9999/999は欠測。
   月・日・時・分はゼロ埋めではなく空白埋め（例: "26 1 1"、" 9 9"）なので、
   数値化してからゼロ埋めし直す。 */
function parseJmaTideText(text) {
  const days = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, "");
    if (line.length < 80) continue;
    const hourly = [];
    for (let h = 0; h < 24; h++) {
      const v = parseInt(line.slice(h * 3, h * 3 + 3), 10);
      hourly.push(Number.isNaN(v) ? null : v);
    }
    const yy = line.slice(72, 74).trim(), mm = line.slice(74, 76).trim(), dd = line.slice(76, 78).trim();
    if (!/^\d+$/.test(yy) || !/^\d+$/.test(mm) || !/^\d+$/.test(dd)) continue;
    if (Number(mm) < 1 || Number(mm) > 12 || Number(dd) < 1 || Number(dd) > 31) continue;
    const year = 2000 + Number(yy);
    const date = `${year}-${String(Number(mm)).padStart(2, "0")}-${String(Number(dd)).padStart(2, "0")}`;
    const parseExtremes = (start) => {
      const out = [];
      for (let i = 0; i < 4; i++) {
        const t = line.slice(start + i * 7, start + i * 7 + 4);
        const cm = parseInt(line.slice(start + i * 7 + 4, start + i * 7 + 7), 10);
        const hhRaw = t.slice(0, 2).trim(), miRaw = t.slice(2, 4).trim();
        if (!/^\d+$/.test(hhRaw) || !/^\d+$/.test(miRaw) || t === "9999" || Number.isNaN(cm) || cm === 999) continue;
        const hh = Number(hhRaw), mi = Number(miRaw);
        if (hh > 23 || mi > 59) continue;
        out.push({ time: `${hh}:${String(mi).padStart(2, "0")}`, cm });
      }
      return out.sort((a, b) => a.time.localeCompare(b.time, "ja", { numeric: true }));
    };
    days.push(finalizeTideDay({
      date, hourly,
      highs: parseExtremes(80),
      lows: parseExtremes(108),
    }));
  }
  return days;
}
async function fetchJmaYearDays(code, year) {
  // 1. 同一オリジンJSON（事前生成）
  try {
    const res = await fetch(`data/jma/${year}/${code}.json`);
    if (res.ok) {
      const data = await res.json();
      const days = Object.entries(data.days || {}).map(([date, d]) =>
        finalizeTideDay({ date, hourly: d.hourly, highs: d.highs, lows: d.lows }));
      if (days.length) return { days, via: "prefetched" };
    }
  } catch {}
  // 2. 気象庁テキストへ直接（CORS次第）
  const urls = [
    `https://www.data.jma.go.jp/kaiyou/data/db/tide/suisan/txt/${year}/${code}.txt`,
    `https://www.data.jma.go.jp/gmd/kaiyou/data/db/tide/suisan/txt/${year}/${code}.txt`,
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const days = parseJmaTideText(await res.text());
      if (days.length) return { days, via: "direct" };
    } catch {}
  }
  return null;
}
function haversineKm(a, b) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
let tide736Stations = null;
async function fetchTide736Fallback(station, startDate) {
  if (!tide736Stations) {
    const res = await fetch("data/tide-stations.json");
    const data = await res.json();
    tide736Stations = data.stations.map((s) => ({
      pc: s[0], hc: s[1], name: s[2], lat: s[3], lon: s[4],
      pref: PREFS[s[0] - 1] || "",
    }));
  }
  let nearest = null;
  for (const s of tide736Stations) {
    const d = haversineKm(station, s);
    if (!nearest || d < nearest.distKm) nearest = { ...s, distKm: d };
  }
  const [y, m, d] = startDate.split("-").map(Number);
  const qs = `pc=${nearest.pc}&hc=${nearest.hc}&yr=${y}&mn=${m}&dy=${d}&rg=month`;
  const urls = [
    `https://api.tide736.net/get_tide.php?${qs}`,
    `https://tide736.net/api/get_tide.php?${qs}`,
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();
      const chart = data?.tide?.chart;
      if (!chart) continue;
      const days = Object.entries(chart).map(([date, c]) => finalizeTideDay({
        date,
        title: c.moon?.title || null,
        hourly: hourlyFromTide736(c.tide),
        highs: (c.flood || []).map((f) => ({ time: trimTime(f.time), cm: f.cm })),
        lows: (c.edd || []).map((f) => ({ time: trimTime(f.time), cm: f.cm })),
      })).sort((a, b) => a.date.localeCompare(b.date));
      if (days.length) return { days, nearest };
    } catch {}
  }
  return null;
}
function trimTime(t) {
  const m = String(t || "").match(/(\d{1,2}):(\d{2})/);
  return m ? `${Number(m[1])}:${m[2]}` : String(t || "");
}
function hourlyFromTide736(tideArr) {
  const hourly = Array(24).fill(null);
  for (const t of tideArr || []) {
    const m = String(t.time || "").match(/(\d{1,2}):(\d{2})/);
    if (!m) continue;
    const h = Number(m[1]);
    if (Number(m[2]) === 0 && h >= 0 && h < 24) hourly[h] = t.cm;
  }
  return hourly;
}
async function fetchTide(station) {
  const today = dateStr(new Date());
  const years = [...new Set([today, addDays(today, 6)].map((d) => Number(d.slice(0, 4))))];
  let allDays = [];
  let via = null;
  for (const year of years) {
    const got = await fetchJmaYearDays(station.code, year);
    if (got) { allDays = allDays.concat(got.days); via = got.via; }
  }
  tideSubstitute = null;
  if (allDays.length) {
    tideSourceLabel =
      `潮汐：気象庁「潮位表」${station.name}（${station.code}）の推算値を加工して表示` +
      (via === "prefetched" ? "（事前取得データ）" : "") +
      "。天文潮位の予測で、実際の潮位は気圧・風でずれます。潮名は月齢による目安です。";
    const yearDays = allDays.filter((d) => d.date.startsWith(String(years[0])));
    tideAvg = computeAvgRange(yearDays,
      `${years[0]}年の気象庁推算値${yearDays.length}日分から集計した日干満差の平均`);
  } else {
    const fb = await fetchTide736Fallback(station, today);
    if (fb) {
      allDays = fb.days;
      tideSubstitute = fb.nearest;
      tideSourceLabel =
        `潮汐：気象庁データを取得できなかったため、最寄りのtide736.net港「${fb.nearest.name}」` +
        `（${station.name}から直線約${fb.nearest.distKm.toFixed(0)}km）で代替しています。` +
        "海上保安庁書誌第742号の調和定数に基づく推算で、公式潮汐表の代替ではありません。";
      tideAvg = computeAvgRange(allDays,
        `tide736.net推算値${allDays.length}日分（約1か月）から集計した日干満差の平均`);
    } else {
      tideDays = [];
      tideAvg = null;
      tideSourceLabel = "潮汐データを取得できませんでした（オフライン等）。推測では表示しません。";
      tideFetchedAt = new Date();
      return;
    }
  }
  const end = addDays(today, 6);
  tideDays = allDays
    .filter((d) => d.date >= today && d.date <= end)
    .sort((a, b) => a.date.localeCompare(b.date));
  tideFetchedAt = new Date();
}

/* ---------- 潮汐グラフ・条件表示 ---------- */
const DAY_W = 336; // 1日分の幅(px)。7日分を横スクロール
let programmaticScroll = false;
function renderDayTabs() {
  const box = $("dayTabs");
  box.innerHTML = tideDays.map((d) =>
    `<button type="button" role="tab" class="day-tab${d.date === selectedDate ? " active" : ""}" data-date="${d.date}">
       ${dateLabel(d.date)}<span class="tide-name">${esc(d.title || "")}${d.range != null ? `・${d.range}cm` : ""}</span>
     </button>`).join("");
  box.querySelectorAll(".day-tab").forEach((b) =>
    b.addEventListener("click", () => selectDate(b.dataset.date, true)));
}
function selectDate(ds, scrollChart) {
  selectedDate = ds;
  $("tripDate").value = ds;
  renderDayTabs();
  renderTideSummary();
  renderWeather();
  if (scrollChart) {
    const idx = tideDays.findIndex((d) => d.date === ds);
    if (idx >= 0) {
      programmaticScroll = true;
      $("tideChart").scrollTo({ left: idx * DAY_W, behavior: "smooth" });
      setTimeout(() => { programmaticScroll = false; }, 600);
    }
  }
}
function renderTideSummary() {
  const day = tideDays.find((d) => d.date === selectedDate);
  const box = $("tideSummary");
  if (!day) {
    box.textContent = "この日の潮汐データがありません。";
  } else {
    const fmt = (arr) => arr.length
      ? arr.map((e) => `${e.time}（${e.cm}cm）`).join("・") : "—";
    box.innerHTML =
      `<strong>${dateLabel(day.date)} ${esc(day.title || "")}</strong>` +
      (day.range != null ? `　干満差 <span class="range">${day.range}cm</span>` : "") +
      `<br>満潮 ${fmt(day.highs)}<br>干潮 ${fmt(day.lows)}` +
      `<br><span class="note">月齢 約${day.moonAge.toFixed(1)}</span>`;
  }
  const avgBox = $("avgRange");
  if (tideAvg) {
    const f = (v) => v == null ? "—" : `${v.toFixed(1)}cm`;
    avgBox.innerHTML =
      `<strong>${esc(currentStation.name)}周辺の平均干満差 ${f(tideAvg.avg)}</strong>` +
      `（大潮の頃 ${f(tideAvg.spring)}／小潮の頃 ${f(tideAvg.neap)}）` +
      `<br>${esc(tideAvg.note)}。公式の統計値ではありません。`;
  } else {
    avgBox.textContent = "";
  }
  const fmtFetched = (d) => d
    ? `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}取得`
    : "";
  $("conditionSource").innerHTML =
    `${esc(tideSourceLabel)}${tideFetchedAt ? `（${fmtFetched(tideFetchedAt)}）` : ""}` +
    `<br>天気・風・波・水温：${esc(weatherSource || "—")}（予報値${weatherFetchedAt ? `、${fmtFetched(weatherFetchedAt)}` : ""}）。` +
    `<br>安全注意：強風・高波時は中止を優先し、現地の立入禁止表示・警報注意報を最優先にしてください。ライフジャケット着用。`;
}
function renderTideChart() {
  const box = $("tideChart");
  if (!tideDays.length) {
    box.innerHTML = `<p class="note" style="padding:12px">潮汐グラフを表示できませんでした。</p>`;
    return;
  }
  const H = 200, top = 34, bottom = 30;
  const W = DAY_W * tideDays.length;
  const values = [];
  for (const d of tideDays) {
    for (const v of d.hourly) if (v != null) values.push(v);
    for (const e of [...d.highs, ...d.lows]) values.push(e.cm);
  }
  let min = Math.min(...values), max = Math.max(...values);
  const pad = Math.max(10, (max - min) * 0.15);
  min -= pad; max += pad;
  const y = (cm) => top + (1 - (cm - min) / (max - min)) * (H - top - bottom);
  const x = (dayIdx, hourFloat) => dayIdx * DAY_W + (hourFloat / 24) * DAY_W;
  let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="潮汐グラフ">`;
  // 日ごとの背景・境界・ラベル
  tideDays.forEach((d, i) => {
    if (i % 2 === 1)
      svg += `<rect x="${i * DAY_W}" y="0" width="${DAY_W}" height="${H}" fill="#f2f6f8"/>`;
    svg += `<line x1="${i * DAY_W}" y1="0" x2="${i * DAY_W}" y2="${H}" stroke="#c9d6dd" stroke-width="1"/>`;
    svg += `<text x="${i * DAY_W + 8}" y="16" font-size="12" font-weight="700" fill="#22303a">${dateLabel(d.date)} ${esc(d.title || "")}</text>`;
    svg += `<text x="${i * DAY_W + 8}" y="30" font-size="11" fill="#6b7a85">${d.range != null ? `干満差${d.range}cm` : ""}</text>`;
    for (let h = 0; h <= 24; h += 3) {
      const hx = x(i, h);
      svg += `<line x1="${hx}" y1="${top}" x2="${hx}" y2="${H - bottom}" stroke="#e6edf1" stroke-width="1"/>`;
      if (h < 24)
        svg += `<text x="${hx + 2}" y="${H - 8}" font-size="10" fill="#6b7a85">${h}時</text>`;
    }
  });
  // 潮位曲線（毎時値を結ぶ。補間表示）
  let path = "";
  tideDays.forEach((d, i) => {
    d.hourly.forEach((cm, h) => {
      if (cm == null) return;
      path += `${path ? "L" : "M"}${x(i, h).toFixed(1)},${y(cm).toFixed(1)} `;
    });
    // 翌日0時へつなぐ
    const next = tideDays[i + 1];
    if (next && next.hourly[0] != null)
      path += `L${x(i, 24).toFixed(1)},${y(next.hourly[0]).toFixed(1)} `;
  });
  svg += `<path d="${path}" fill="none" stroke="#1d4e6b" stroke-width="2.5" stroke-linejoin="round"/>`;
  // 満潮・干潮マーカー
  tideDays.forEach((d, i) => {
    const mark = (e, isHigh) => {
      const [hh, mm] = e.time.split(":").map(Number);
      const mx = x(i, hh + mm / 60), my = y(e.cm);
      const labelY = isHigh ? my - 8 : my + 16;
      return `<circle cx="${mx}" cy="${my}" r="3.5" fill="${isHigh ? "#1d4e6b" : "#b07d2b"}"/>` +
        `<text x="${mx}" y="${labelY}" font-size="10.5" text-anchor="middle" fill="#22303a">${isHigh ? "満" : "干"}${e.time}</text>`;
    };
    for (const e of d.highs) svg += mark(e, true);
    for (const e of d.lows) svg += mark(e, false);
  });
  // 今の位置
  const now = new Date();
  const todayIdx = tideDays.findIndex((d) => d.date === dateStr(now));
  if (todayIdx >= 0) {
    const nx = x(todayIdx, now.getHours() + now.getMinutes() / 60);
    svg += `<line x1="${nx}" y1="${top - 6}" x2="${nx}" y2="${H - bottom}" stroke="#c0392b" stroke-width="1.5" stroke-dasharray="4 3"/>` +
      `<text x="${nx + 4}" y="${top + 4}" font-size="11" font-weight="700" fill="#c0392b">今</text>`;
  }
  svg += "</svg>";
  box.innerHTML = svg;
}
function scrollChartToNow() {
  const now = new Date();
  const idx = tideDays.findIndex((d) => d.date === dateStr(now));
  if (idx < 0) return;
  const target = idx * DAY_W + ((now.getHours() + now.getMinutes() / 60) / 24) * DAY_W
    - $("tideChart").clientWidth / 3;
  programmaticScroll = true;
  $("tideChart").scrollTo({ left: Math.max(0, target), behavior: "smooth" });
  setTimeout(() => { programmaticScroll = false; }, 600);
  selectDate(dateStr(now), false);
}
let scrollDebounce = null;
function bindChartScroll() {
  $("tideChart").addEventListener("scroll", () => {
    if (programmaticScroll || !tideDays.length) return;
    clearTimeout(scrollDebounce);
    scrollDebounce = setTimeout(() => {
      const idx = Math.min(tideDays.length - 1,
        Math.max(0, Math.floor(($("tideChart").scrollLeft + DAY_W / 2) / DAY_W)));
      const ds = tideDays[idx].date;
      if (ds !== selectedDate) selectDate(ds, false);
    }, 150);
  });
  $("scrollNowBtn").addEventListener("click", scrollChartToNow);
}
async function refreshConditions() {
  if (!currentStation) return;
  $("tideSummary").textContent = "潮汐を読み込んでいます…";
  $("weatherBox").textContent = "天気を読み込んでいます…";
  const today = dateStr(new Date());
  if (selectedDate < today || selectedDate > addDays(today, 6)) selectedDate = today;
  await Promise.allSettled([fetchTide(currentStation), fetchWeather(currentStation)]);
  if (!tideDays.some((d) => d.date === selectedDate) && tideDays.length)
    selectedDate = tideDays[0].date;
  renderDayTabs();
  renderTideChart();
  renderTideSummary();
  renderWeather();
  scrollChartToNow();
}

/* ---------- 仮説・記録 ---------- */
function conditionSnapshot(ds) {
  const day = tideDays.find((d) => d.date === ds);
  const w = weatherDays.get(ds);
  if (!day && !w) return null;
  return {
    stationName: currentStation?.name || "",
    stationCode: currentStation?.code || "",
    pref: currentStation?.pref || "",
    tideTitle: day?.title || null,
    tideRangeCm: day?.range ?? null,
    highs: day?.highs || [],
    lows: day?.lows || [],
    moonAge: day ? Number(day.moonAge.toFixed(1)) : null,
    avgRangeCm: tideAvg?.avg != null ? Number(tideAvg.avg.toFixed(1)) : null,
    substitute: tideSubstitute
      ? { name: tideSubstitute.name, distKm: Number(tideSubstitute.distKm.toFixed(1)) }
      : null,
    weather: w ? {
      code: w.code, tempMin: w.tempMin, tempMax: w.tempMax,
      windMax: w.windMax, windDirAtMax: w.windDirAtMax,
      gustMax: w.gustMax, waveMax: w.waveMax, sst: w.sst, precipMax: w.precipMax,
    } : null,
    capturedAt: new Date().toISOString(),
  };
}
async function saveHypothesis() {
  const hypothesis = $("tripHypothesis").value.trim();
  if (!hypothesis) { toast("仮説を書いてください"); return; }
  const ds = $("tripDate").value || selectedDate;
  const species = [...document.querySelectorAll("#speciesChecks input:checked")]
    .map((i) => i.value);
  const trip = {
    id: uid(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    date: ds,
    place: $("tripPlace").value.trim(),
    station: currentStation ? {
      code: currentStation.code, name: currentStation.name,
      pref: currentStation.pref, city: currentStation.city || "",
      lat: currentStation.lat, lon: currentStation.lon,
    } : null,
    method: $("tripMethod").value,
    species,
    hypothesis,
    conditions: conditionSnapshot(ds),
    result: null,
    review: null,
    photoIds: [],
  };
  await dbPut("trips", trip);
  trips.unshift(trip);
  $("tripHypothesis").value = "";
  toast("仮説を保存しました");
  renderRecords();
  renderStats();
  enqueueBackup();
  switchTab("records");
  openRecord(trip.id);
}
function verdictBadge(trip) {
  if (!trip.review?.verdict) return `<span class="badge">振り返り待ち</span>`;
  const map = {
    hit: ["当たり", "hit"], partial: ["部分的", "partial"], miss: ["外れ", "miss"],
  };
  const [label, cls] = map[trip.review.verdict] || ["—", ""];
  return `<span class="badge ${cls}">${label}</span>`;
}
function renderRecords() {
  const box = $("recordList");
  if (!trips.length) {
    box.innerHTML = `<p class="empty">まだ記録がありません。「今日」タブで仮説を保存すると、ここに残ります。</p>`;
    return;
  }
  box.innerHTML = trips.map((t) => `
    <button type="button" class="record-item" data-id="${t.id}">
      <span class="head">
        <span class="date">${dateLabel(t.date)}</span>
        <span class="place">${esc(t.place || t.station?.name || "")}</span>
        ${verdictBadge(t)}
      </span>
      <span class="meta">${esc(t.method)}${t.species?.length ? "・" + esc(t.species.join("、")) : ""}${
        t.conditions?.tideTitle ? `・${esc(t.conditions.tideTitle)}` : ""}${
        t.photoIds?.length ? `・写真${t.photoIds.length}枚` : ""}</span>
      <span class="hyp">${esc(t.hypothesis)}</span>
    </button>`).join("");
  box.querySelectorAll(".record-item").forEach((b) =>
    b.addEventListener("click", () => openRecord(b.dataset.id)));
}
async function photoUrl(photoId) {
  if (photoUrls.has(photoId)) return photoUrls.get(photoId);
  const photo = await dbGet("photos", photoId);
  if (!photo?.blob) return null;
  const url = URL.createObjectURL(photo.blob);
  photoUrls.set(photoId, url);
  return url;
}
async function openRecord(id) {
  openTripId = id;
  const trip = trips.find((t) => t.id === id);
  const box = $("recordDetail");
  if (!trip) { box.innerHTML = ""; return; }
  const c = trip.conditions;
  const r = trip.result || {};
  const rv = trip.review || {};
  const condText = c ? [
    c.tideTitle ? `${c.tideTitle}${c.tideRangeCm != null ? `・干満差${c.tideRangeCm}cm` : ""}` : "",
    c.highs?.length ? `満潮 ${c.highs.map((e) => e.time).join("・")}` : "",
    c.lows?.length ? `干潮 ${c.lows.map((e) => e.time).join("・")}` : "",
    c.weather?.windMax != null ? `風最大${c.weather.windMax.toFixed(1)}m/s` : "",
    c.weather?.waveMax != null ? `波最大${c.weather.waveMax.toFixed(1)}m` : "",
    c.substitute ? `潮汐は最寄り港「${c.substitute.name}」（約${c.substitute.distKm}km）で代替` : "",
  ].filter(Boolean).join("／") : "";
  box.innerHTML = `
  <div class="card">
    <h2>${dateLabel(trip.date)} ${esc(trip.place || trip.station?.name || "")}</h2>
    <p class="kv"><span class="k">地点・釣法・狙い</span>
      ${esc(trip.station ? `${trip.station.pref}・${trip.station.name}` : "")}／${esc(trip.method)}${
        trip.species?.length ? "／" + esc(trip.species.join("、")) : ""}</p>
    ${condText ? `<p class="kv"><span class="k">保存時の条件</span>${esc(condText)}</p>` : ""}
    <p class="kv"><span class="k">仮説</span>${esc(trip.hypothesis)}</p>

    <h2 style="margin-top:20px"><span class="step">結</span>結果を書く</h2>
    <label class="field"><span>釣果（魚種・匹数・サイズなど）</span>
      <textarea id="resultCatch" rows="2" placeholder="例：アジ23〜28cmを12匹、最大は20時頃">${esc(r.catchText || "")}</textarea></label>
    <div class="row">
      <label class="field grow"><span>釣れた時間帯</span>
        <input id="resultTime" type="text" value="${esc(r.timeBand || "")}" placeholder="例：19〜21時"></label>
      <label class="field grow"><span>仕掛け・ルアー</span>
        <input id="resultRig" type="text" value="${esc(r.rig || "")}" placeholder="例：ジグヘッド1g＋ワーム"></label>
    </div>
    <label class="field"><span>流れ・現地の様子</span>
      <textarea id="resultFlow" rows="2" placeholder="例：下げ始めに右から左へ流れた。常夜灯下にベイト">${esc(r.flow || "")}</textarea></label>
    <label class="field"><span>気づき</span>
      <textarea id="resultNotes" rows="2">${esc(r.notes || "")}</textarea></label>
    <div class="field"><span>釣果写真</span>
      <div id="detailPhotos" class="detail-photos"></div>
      <label class="btn file-btn">写真を追加
        <input id="photoFile" type="file" accept="image/*" multiple hidden>
      </label>
      <p class="note">写真は長辺${PHOTO_MAX_LONG_SIDE}pxに縮小して端末に保存し、バックアップにも含まれます。</p>
    </div>

    <h2 style="margin-top:20px"><span class="step">振</span>振り返り</h2>
    <fieldset class="field"><legend>仮説は当たった？</legend>
      <div class="verdict-row">
        ${[["hit", "当たり"], ["partial", "部分的"], ["miss", "外れ"]].map(([v, label]) =>
          `<label><input type="radio" name="verdict" value="${v}"${rv.verdict === v ? " checked" : ""}>${label}</label>`).join("")}
      </div>
    </fieldset>
    <label class="field"><span>振り返りメモ（次に活かすこと）</span>
      <textarea id="reviewNotes" rows="3" placeholder="例：時合は下げ始めでなく潮止まり前だった。次は1時間早く入る">${esc(rv.notes || "")}</textarea></label>
    <div class="row wrap">
      <button id="saveResultBtn" type="button" class="btn primary">結果と振り返りを保存</button>
      <button id="deleteTripBtn" type="button" class="btn danger">この記録を削除</button>
    </div>
  </div>`;
  await renderDetailPhotos(trip);
  $("photoFile").addEventListener("change", async (e) => {
    for (const file of e.target.files) await addPhoto(trip, file);
    e.target.value = "";
    await renderDetailPhotos(trip);
    renderRecords();
    enqueueBackup();
  });
  $("saveResultBtn").addEventListener("click", async () => {
    trip.result = {
      catchText: $("resultCatch").value.trim(),
      timeBand: $("resultTime").value.trim(),
      rig: $("resultRig").value.trim(),
      flow: $("resultFlow").value.trim(),
      notes: $("resultNotes").value.trim(),
    };
    const verdict = document.querySelector('input[name="verdict"]:checked')?.value || null;
    trip.review = { verdict, notes: $("reviewNotes").value.trim() };
    trip.updatedAt = new Date().toISOString();
    await dbPut("trips", trip);
    toast("保存しました");
    renderRecords();
    renderStats();
    enqueueBackup();
  });
  $("deleteTripBtn").addEventListener("click", async () => {
    if (!confirm("この記録を削除しますか？写真も一緒に消えます。")) return;
    for (const pid of trip.photoIds || []) await dbDelete("photos", pid);
    await dbDelete("trips", trip.id);
    trips = trips.filter((t) => t.id !== trip.id);
    openTripId = null;
    box.innerHTML = "";
    renderRecords();
    renderStats();
    enqueueBackup();
    toast("削除しました");
  });
  box.scrollIntoView({ behavior: "smooth", block: "start" });
}
async function renderDetailPhotos(trip) {
  const box = $("detailPhotos");
  if (!box) return;
  box.innerHTML = "";
  for (const pid of trip.photoIds || []) {
    const url = await photoUrl(pid);
    if (!url) continue;
    const fig = document.createElement("figure");
    fig.innerHTML = `<img src="${url}" alt="釣果写真"><button type="button" aria-label="写真を削除">×</button>`;
    fig.querySelector("button").addEventListener("click", async () => {
      if (!confirm("この写真を削除しますか？")) return;
      await dbDelete("photos", pid);
      trip.photoIds = trip.photoIds.filter((p) => p !== pid);
      trip.updatedAt = new Date().toISOString();
      await dbPut("trips", trip);
      await renderDetailPhotos(trip);
      renderRecords();
      enqueueBackup();
    });
    box.appendChild(fig);
  }
}
async function shrinkImage(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  let width, height, source = bitmap;
  if (bitmap) {
    width = bitmap.width; height = bitmap.height;
  } else {
    source = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
    width = source.naturalWidth; height = source.naturalHeight;
  }
  const scale = Math.min(1, PHOTO_MAX_LONG_SIDE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.82));
}
async function addPhoto(trip, file) {
  const blob = await shrinkImage(file);
  if (!blob) { toast("写真を読み込めませんでした"); return; }
  const id = uid();
  await dbPut("photos", { id, tripId: trip.id, blob, createdAt: new Date().toISOString() });
  trip.photoIds = [...(trip.photoIds || []), id];
  trip.updatedAt = new Date().toISOString();
  await dbPut("trips", trip);
  toast("写真を追加しました");
}

/* ---------- 集計 ---------- */
function statsTable(title, groups) {
  const rows = [...groups.entries()]
    .sort((a, b) => b[1].total - a[1].total)
    .map(([key, g]) => {
      const judged = g.hit + g.partial + g.miss;
      const rate = judged ? `${Math.round(((g.hit + g.partial * 0.5) / judged) * 100)}%` : "—";
      return `<tr><td>${esc(key)}</td><td>${g.total}件</td>` +
        `<td>当たり${g.hit}／部分的${g.partial}／外れ${g.miss}</td><td>${rate}</td></tr>`;
    }).join("");
  return `<h3>${title}</h3><table class="stats">
    <tr><th></th><th>記録</th><th>振り返り</th><th>的中率*</th></tr>${rows}</table>`;
}
function renderStats() {
  const box = $("statsBox");
  if (!trips.length) {
    box.innerHTML = `<p class="empty">記録が増えると、場所・潮名・釣法ごとの傾向が見えてきます。</p>`;
    return;
  }
  const groupBy = (keyFn) => {
    const map = new Map();
    for (const t of trips) {
      for (const key of keyFn(t)) {
        if (!key) continue;
        if (!map.has(key)) map.set(key, { total: 0, hit: 0, partial: 0, miss: 0 });
        const g = map.get(key);
        g.total++;
        if (t.review?.verdict && g[t.review.verdict] != null) g[t.review.verdict]++;
      }
    }
    return map;
  };
  const caution = trips.length < 5
    ? `<p class="note">記録が${trips.length}件のため、傾向はまだ断定できません。5件を超えたあたりから参考にしてください。</p>`
    : "";
  box.innerHTML = caution +
    statsTable("場所別", groupBy((t) => [t.place || t.station?.name])) +
    statsTable("潮名別", groupBy((t) => [t.conditions?.tideTitle])) +
    statsTable("釣法別", groupBy((t) => [t.method])) +
    `<p class="note">*的中率は「当たり＝1、部分的＝0.5」として、振り返り済みの記録だけで計算しています。</p>`;
}

/* ---------- バックアップ（非公開GitHubリポジトリ） ----------
   マルタカゾエールの自動送信方式を踏襲:
   - fine-grained PATは端末内localStorageのみ。コード埋め込みなし
   - オフライン時はIndexedDBキューにため、オンライン復帰で自動送信
   - 記録全体のスナップショットJSON（写真は縮小JPEGをbase64で同梱）を
     Contents APIで backup/tsuri-shugyo-backup.json へ上書き保存 */
async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}
function base64ToBlob(b64, mime) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime || "image/jpeg" });
}
function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}
function base64ToUtf8(b64) {
  const binary = atob(b64.replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
async function buildSnapshot() {
  const allTrips = await dbGetAll("trips");
  const outTrips = [];
  for (const trip of allTrips) {
    const photos = [];
    for (const pid of trip.photoIds || []) {
      const photo = await dbGet("photos", pid);
      if (photo?.blob) {
        photos.push({
          id: pid, mime: photo.blob.type || "image/jpeg",
          data: await blobToBase64(photo.blob),
        });
      }
    }
    outTrips.push({ ...trip, photos });
  }
  return {
    app: "tsuri-shugyo", version: 1,
    exportedAt: new Date().toISOString(),
    trips: outTrips,
  };
}
/* スナップショットを取り込む。同じ記録は updatedAt が新しい方を採用。 */
async function mergeSnapshot(snapshot) {
  if (!snapshot || snapshot.app !== "tsuri-shugyo" || !Array.isArray(snapshot.trips))
    throw new Error("釣り修行のバックアップファイルではありません");
  let added = 0, updated = 0;
  for (const remote of snapshot.trips) {
    const { photos = [], ...trip } = remote;
    const local = await dbGet("trips", trip.id);
    if (local && (local.updatedAt || "") >= (trip.updatedAt || "")) continue;
    for (const photo of photos) {
      await dbPut("photos", {
        id: photo.id, tripId: trip.id,
        blob: base64ToBlob(photo.data, photo.mime),
        createdAt: trip.createdAt,
      });
      photoUrls.delete(photo.id);
    }
    await dbPut("trips", trip);
    if (local) updated++; else added++;
  }
  trips = (await dbGetAll("trips"))
    .sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
  renderRecords();
  renderStats();
  return { added, updated, total: snapshot.trips.length };
}
function backupConfigured() {
  return settings.backupEnabled && settings.backupRepo && settings.backupToken;
}
/* 直近のバックアップ失敗の詳細（ステータス欄に残す）。成功で消える。 */
let lastBackupError = "";
function backupErrorGuidance(status) {
  switch (status) {
    case 401: return "トークンが無効です。有効期限と貼り付けミスを確認してください";
    case 403: return "権限が不足しています。トークンの Contents 権限を Read and write にしてください";
    case 404: return "リポジトリが見つかりません。リポジトリ名と、トークンの対象リポジトリ選択を確認してください";
    case 409:
    case 422: return "同時更新と競合しました。もう一度「今すぐバックアップ」を押してください";
    default: return "トークンの権限・期限とリポジトリ名を確認してください";
  }
}
async function githubHttpError(res) {
  let message = "";
  try { message = (await res.json())?.message || ""; } catch { /* 本文なし */ }
  const err = new Error(`HTTP ${res.status}${message ? `: ${message}` : ""}`);
  err.status = res.status;
  err.githubMessage = message;
  return err;
}
function describeBackupError(e) {
  if (e && e.status)
    return `バックアップに失敗しました（HTTP ${e.status}${e.githubMessage ? `: ${e.githubMessage}` : ""}）。${backupErrorGuidance(e.status)}`;
  return "バックアップに失敗しました。通信状態を確認してください";
}
async function updateBackupBadge() {
  const badge = $("backupBadge");
  const queued = await dbGet("queue", "backup").catch(() => null);
  if (!settings.backupEnabled) {
    badge.textContent = "バックアップ未設定";
    badge.className = "backup-badge";
  } else if (queued) {
    badge.textContent = navigator.onLine ? "送信待ち" : "オフライン・送信待ち";
    badge.className = "backup-badge pending";
  } else if (settings.lastBackupAt) {
    const d = new Date(settings.lastBackupAt);
    badge.textContent = `保存済み ${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    badge.className = "backup-badge ok";
  } else {
    badge.textContent = "バックアップ有効";
    badge.className = "backup-badge";
  }
  const status = $("backupStatus");
  if (status) {
    status.textContent = !settings.backupEnabled
      ? "自動バックアップは無効です。"
      : lastBackupError
        ? lastBackupError
        : queued
        ? "送信待ちのバックアップがあります。オンラインになると自動で送ります。"
        : settings.lastBackupAt
          ? `最後のバックアップ：${new Date(settings.lastBackupAt).toLocaleString("ja-JP")}`
          : "まだバックアップしていません。";
  }
}
/* 送信の直列化:
   - スナップショット作成〜キュー保存は enqueue チェーンで順番に
   - 実際の送信は flush チェーンで1本ずつ。手動送信も同じ列に並ぶので、
     自動送信と重なって同時PUTで競合することはない */
let backupEnqueueChain = Promise.resolve();
let backupFlushChain = Promise.resolve();
function enqueueBackup() {
  if (!settings.backupEnabled) { updateBackupBadge(); return Promise.resolve(); }
  const task = backupEnqueueChain.then(async () => {
    const snapshot = await buildSnapshot();
    await dbPut("queue", {
      id: "backup", snapshot, createdAt: new Date().toISOString(),
    });
  });
  backupEnqueueChain = task.catch((e) => {
    console.error("バックアップ準備に失敗", e);
  });
  return task.then(() => {
    updateBackupBadge();
    flushBackupQueue(false);
  }).catch(() => { updateBackupBadge(); });
}
function flushBackupQueue(manual) {
  const run = backupFlushChain.then(() => flushBackupOnce(manual));
  backupFlushChain = run.catch(() => {});
  return run;
}
async function flushBackupOnce(manual) {
  if (!settings.backupEnabled) {
    if (manual) toast("先に自動バックアップを有効にしてください");
    return;
  }
  if (!settings.backupRepo || !settings.backupToken) {
    if (manual) toast("リポジトリとトークンを設定してください");
    updateBackupBadge();
    return;
  }
  if (!navigator.onLine) {
    if (manual) toast("オフラインのため送信できません。接続したら自動で送ります");
    updateBackupBadge();
    return;
  }
  let queued = await dbGet("queue", "backup").catch(() => null);
  if (!queued) {
    if (!manual) { updateBackupBadge(); return; }
    if (settings.lastBackupAt && !lastBackupError) {
      /* 直前の自動送信で保存済み。手動分として成功を伝える */
      toast("バックアップしました");
      updateBackupBadge();
      return;
    }
    const snapshot = await buildSnapshot();
    queued = { id: "backup", snapshot, createdAt: new Date().toISOString() };
    await dbPut("queue", queued);
  }
  try {
    const repo = settings.backupRepo.replace(/^\/+|\/+$/g, "");
    const apiUrl = `https://api.github.com/repos/${repo}/contents/${BACKUP_PATH}`;
    const headers = {
      Authorization: `Bearer ${settings.backupToken}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    const fetchSha = async () => {
      const getRes = await fetch(apiUrl, { headers });
      if (getRes.ok) return (await getRes.json()).sha || null;
      if (getRes.status === 404) return null;
      throw await githubHttpError(getRes);
    };
    const putBackup = async (sha) => {
      const body = {
        message: `釣り修行バックアップ ${queued.snapshot.exportedAt}（記録${queued.snapshot.trips.length}件）`,
        content: utf8ToBase64(JSON.stringify(queued.snapshot)),
      };
      if (sha) body.sha = sha;
      return fetch(apiUrl, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    };
    let putRes = await putBackup(await fetchSha());
    if (putRes.status === 409 || putRes.status === 422) {
      /* 同時更新でshaが古くなった可能性。取り直して1回だけ再試行 */
      putRes = await putBackup(await fetchSha());
    }
    if (!putRes.ok) throw await githubHttpError(putRes);
    /* 送信中に新しいスナップショットが積まれていたら消さない。
       後続のflushがそれを送る */
    const current = await dbGet("queue", "backup").catch(() => null);
    if (current && current.createdAt === queued.createdAt)
      await dbDelete("queue", "backup");
    settings.lastBackupAt = new Date().toISOString();
    lastBackupError = "";
    if (manual) toast("バックアップしました");
  } catch (e) {
    console.error("バックアップ送信に失敗", e);
    lastBackupError = describeBackupError(e);
    if (manual) toast(lastBackupError);
  } finally {
    updateBackupBadge();
  }
}
async function restoreFromBackup() {
  if (!settings.backupRepo || !settings.backupToken) {
    toast("リポジトリとトークンを設定してください");
    return;
  }
  if (!confirm("バックアップから復元します。同じ記録は更新日時が新しい方を採用します。よろしいですか？"))
    return;
  try {
    const repo = settings.backupRepo.replace(/^\/+|\/+$/g, "");
    const res = await fetch(
      `https://api.github.com/repos/${repo}/contents/${BACKUP_PATH}`,
      { headers: {
        Authorization: `Bearer ${settings.backupToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      } });
    if (res.status === 404) { toast("バックアップがまだありません"); return; }
    if (!res.ok) throw await githubHttpError(res);
    const data = await res.json();
    const snapshot = JSON.parse(base64ToUtf8(data.content || ""));
    const result = await mergeSnapshot(snapshot);
    toast(`復元しました（新規${result.added}件・更新${result.updated}件）`);
    enqueueBackup();
  } catch (e) {
    console.error("復元に失敗", e);
    toast(e && e.status
      ? `復元に失敗しました（HTTP ${e.status}${e.githubMessage ? `: ${e.githubMessage}` : ""}）。${backupErrorGuidance(e.status)}`
      : "復元に失敗しました。通信状態を確認してください");
  }
}
async function exportToFile() {
  const snapshot = await buildSnapshot();
  const blob = new Blob([JSON.stringify(snapshot, null, 1)],
    { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `tsuri-shugyo-backup-${dateStr(new Date())}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  $("ioStatus").textContent =
    `書き出しました（記録${snapshot.trips.length}件）。ファイルは安全な場所に保管してください。`;
}
async function importFromFile(file) {
  try {
    const snapshot = JSON.parse(await file.text());
    if (!confirm(`ファイルから読み込みます（記録${snapshot.trips?.length ?? "?"}件）。同じ記録は更新日時が新しい方を採用します。`))
      return;
    const result = await mergeSnapshot(snapshot);
    $("ioStatus").textContent =
      `読み込みました（新規${result.added}件・更新${result.updated}件）。`;
    enqueueBackup();
  } catch (e) {
    console.error("読み込みに失敗", e);
    $("ioStatus").textContent = "読み込みに失敗しました。釣り修行の書き出しファイルか確認してください。";
  }
}
function bindSettingsUi() {
  $("backupEnabled").checked = settings.backupEnabled;
  $("backupRepo").value = settings.backupRepo;
  $("backupToken").value = settings.backupToken;
  $("saveBackupSettingsBtn").addEventListener("click", () => {
    settings.backupEnabled = $("backupEnabled").checked;
    settings.backupRepo = $("backupRepo").value.trim();
    settings.backupToken = $("backupToken").value.trim();
    toast("設定を保存しました");
    updateBackupBadge();
    if (settings.backupEnabled) enqueueBackup();
  });
  $("backupNowBtn").addEventListener("click", async () => {
    settings.backupEnabled = $("backupEnabled").checked;
    settings.backupRepo = $("backupRepo").value.trim();
    settings.backupToken = $("backupToken").value.trim();
    await enqueueBackup();
    await flushBackupQueue(true);
  });
  $("restoreBtn").addEventListener("click", () => {
    settings.backupRepo = $("backupRepo").value.trim();
    settings.backupToken = $("backupToken").value.trim();
    restoreFromBackup();
  });
  $("exportBtn").addEventListener("click", exportToFile);
  $("importFile").addEventListener("change", (e) => {
    if (e.target.files[0]) importFromFile(e.target.files[0]);
    e.target.value = "";
  });
  window.addEventListener("online", () => flushBackupQueue(false));
  window.addEventListener("offline", () => updateBackupBadge());
}

/* ---------- タブ・初期化 ---------- */
function switchTab(name) {
  document.querySelectorAll(".tab-panel").forEach((p) =>
    { p.hidden = p.id !== `tab-${name}`; });
  document.querySelectorAll(".tab-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === name));
  window.scrollTo({ top: 0 });
}
async function init() {
  document.querySelectorAll(".tab-btn").forEach((b) =>
    b.addEventListener("click", () => switchTab(b.dataset.tab)));
  $("tripMethod").innerHTML = METHODS.map((m) =>
    `<option value="${esc(m)}">${esc(m)}</option>`).join("");
  $("speciesChecks").innerHTML = SPECIES.map((s) =>
    `<label><input type="checkbox" value="${esc(s)}">${esc(s)}</label>`).join("");
  $("tripDate").value = selectedDate;
  $("tripDate").addEventListener("change", (e) => {
    if (tideDays.some((d) => d.date === e.target.value))
      selectDate(e.target.value, true);
    else selectedDate = e.target.value;
  });
  $("saveHypothesisBtn").addEventListener("click", saveHypothesis);
  $("learnBox").innerHTML = window.LEARN_HTML || "<p>学習コンテンツを読み込めませんでした。</p>";
  $("aboutBox").innerHTML =
    "潮汐は気象庁「潮位表」の推算値を加工して表示します（事前取得データがない場合は最寄りのtide736.net港で代替し、その旨と距離を表示）。" +
    "天気・風・波・水温はOpen-Meteo（取得できないときはMET Norway）の予報値です。" +
    "記録と写真は端末内に保存され、設定すれば非公開GitHubリポジトリへ自動バックアップされます。" +
    "強風・高波時は中止を優先し、現地表示を最優先にしてください。";
  bindStationUi();
  bindChartScroll();
  bindSettingsUi();
  trips = (await dbGetAll("trips").catch(() => []))
    .sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
  renderRecords();
  renderStats();
  await loadStations();
  await refreshConditions();
  updateBackupBadge();
  flushBackupQueue(false);
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}
document.addEventListener("DOMContentLoaded", init);
