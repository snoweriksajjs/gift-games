// Ядро приложения: состояние, честная игра, звук, утки, ставка, общие окна, вкладки.
// Режимы игры лежат в js/modes и подключаются через App.registerMode.
(() => {
  "use strict";

  const BOT_USERNAME = "DuckChanceApp";   // имя бота без @, нужно для реферальной ссылки
  const REF_BONUS = 10;                // звёзд за друга, который сделал первую игру
  const SITE = "https://snoweriksajjs.github.io/gift-games";   // публичный адрес, нужен для карточек в сторис
  const ADMIN_ID = 8083284748;         // кому показывается админ-панель
  // Настройки из админки. Сервер присылает их при каждом запуске, а применяются они со следующего запуска:
  // шансы режимов считаются один раз при загрузке.
  const CFG = (() => { try { return JSON.parse(localStorage.getItem("dc_cfg")) || {}; } catch { return {}; } })();
  const clampRtp = (v) => (typeof v === "number" && v >= 0 && v <= 1 ? v : 0.85);     // от 0 до 100%
  const HOUSE = clampRtp(CFG.rtp);     // доля, которая в среднем возвращается игрокам
  // свежие настройки с сервера (App.live) важнее сохранённых с прошлого запуска
  const rtp = (mode) => { const L = App.live || CFG; return clampRtp((L.modes || {})[mode] ?? L.rtp ?? HOUSE); };

  // Каталог из gifts.js (window.Cat): один подарок на коллекцию, модель выпадает при выводе.
  // byId[номер] отдаёт подарок, как раньше обычный словарь.
  const Cat = window.Cat;
  const byId = new Proxy({}, { get: (_, id) => (typeof id === "string" && Cat ? Cat.get(id) : undefined), has: (_, id) => !!(Cat && Cat.get(id)) });
  // Цена подарка = минимальная цена его коллекции на рынке (Fragment), одна для всех моделей.
  // Свежие минимальные цены присылает сервер, последние сохранены на устройстве; запасные лежат в gifts.js.
  let shownFloors = "null";
  function setPrices(floors) { if (Cat) Cat.setFloors(floors); shownFloors = JSON.stringify(floors || null); }
  try { setPrices(JSON.parse(localStorage.getItem("dc_floors") || "null")); } catch {}


  // ---------- Telegram ----------
  const tg = window.Telegram && window.Telegram.WebApp;
  const inTg = !!(tg && tg.initData);
  if (inTg) {
    try {
      tg.ready(); tg.expand(); tg.setHeaderColor("#0a0a0a"); tg.setBackgroundColor && tg.setBackgroundColor("#0a0a0a");
      tg.setBottomBarColor && tg.setBottomBarColor("#0a0a0a");
      tg.disableVerticalSwipes && tg.disableVerticalSwipes();
      if (tg.requestFullscreen && /ios|android/.test(tg.platform)) tg.requestFullscreen();
    } catch {}
  }
  const user = (inTg && tg.initDataUnsafe && tg.initDataUnsafe.user) || null;

  // ---------- SHA-256 / HMAC (без зависимостей, работает и с file://) ----------
  const sha256 = (() => {
    const K = [], H0 = [];
    const isPrime = (x) => { for (let d = 2; d * d <= x; d++) if (x % d === 0) return false; return true; };
    const frac = (x) => ((x - Math.floor(x)) * 4294967296) >>> 0;
    for (let n = 2, c = 0; c < 64; n++) {
      if (!isPrime(n)) continue;
      if (c < 8) H0[c] = frac(Math.sqrt(n));
      K[c++] = frac(Math.cbrt(n));
    }
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    return (msg) => {
      const len = msg.length;
      const buf = new Uint8Array(((len + 9 + 63) >> 6) << 6);
      buf.set(msg); buf[len] = 0x80;
      const dv = new DataView(buf.buffer);
      dv.setUint32(buf.length - 4, (len * 8) >>> 0);
      dv.setUint32(buf.length - 8, Math.floor((len * 8) / 4294967296));
      const H = H0.slice(), W = new Uint32Array(64);
      for (let o = 0; o < buf.length; o += 64) {
        for (let i = 0; i < 16; i++) W[i] = dv.getUint32(o + i * 4);
        for (let i = 16; i < 64; i++) {
          const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
          const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
          W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, h] = H;
        for (let i = 0; i < 64; i++) {
          const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;
          const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
          h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
        }
        [a, b, c, d, e, f, g, h].forEach((v, i) => (H[i] = (H[i] + v) >>> 0));
      }
      const out = new Uint8Array(32);
      H.forEach((v, i) => new DataView(out.buffer).setUint32(i * 4, v));
      return out;
    };
  })();
  const enc = (s) => new TextEncoder().encode(s);
  const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  function hmac(key, msg) {
    let k = enc(key);
    if (k.length > 64) k = sha256(k);
    const ip = new Uint8Array(64 + msg.length), op = new Uint8Array(96);
    for (let i = 0; i < 64; i++) { ip[i] = (k[i] || 0) ^ 0x36; op[i] = (k[i] || 0) ^ 0x5c; }
    ip.set(msg, 64);
    op.set(sha256(ip), 64);
    return sha256(op);
  }
  const randHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

  // Честная игра. В рабочем сервисе серверный сид хранится и считается на сервере,
  // здесь та же схема, только выполняется в браузере.
  const Fair = {
    newSeed() { const s = randHex(32); return { serverSeed: s, hash: hex(sha256(enc(s))) }; },
    roll(serverSeed, clientSeed, nonce) {
      const h = hex(hmac(serverSeed, enc(`${clientSeed}:${nonce}`)));
      return parseInt(h.slice(0, 8), 16) / 4294967296; // 0 ≤ roll < 1
    },
  };

  // ---------- состояние ----------
  // у каждого аккаунта Telegram своё сохранение (раньше один ключ на всех, и аккаунты на одном устройстве смешивались)
  const OLD_KEY = "giftup_v2";
  const devAs = !inTg && /^(127\.0\.0\.1|localhost)$/.test(location.hostname) ? new URLSearchParams(location.search).get("as") : null;
  // демо-режим партнёра: до закрытия приложения, со своим сохранением (кошелёк на сервере тоже отдельный, server/demo.py)
  const DEMO = (() => { try { return sessionStorage.getItem("dc_demo") === "1"; } catch { return false; } })();
  if (DEMO) document.documentElement.classList.add("demo");
  const STORE_KEY = (user ? `giftup_v2_${user.id}` : devAs ? `giftup_v2_dev${devAs}` : OLD_KEY) + (DEMO ? "_demo" : "");
  const freshState = () => ({ balance: 0, inv: [], history: [], uidSeq: 1, haptics: true, fast: false,
    fair: { ...Fair.newSeed(), clientSeed: randHex(8), nonce: 0 } });
  // битое или неполное сохранение чиним по полям, а не падаем (иначе вечная заставка)
  function normalize(s) {
    const f = freshState();
    if (!s || typeof s !== "object" || Array.isArray(s)) return f;
    if (!Array.isArray(s.inv)) s.inv = [];
    s.inv = s.inv.filter((it) => it && typeof it === "object" && typeof it.id === "string" && Number.isFinite(it.uid));
    if (!Array.isArray(s.history)) s.history = [];
    s.history = s.history.filter((h) => h && typeof h === "object");
    if (!Number.isFinite(s.balance) || s.balance < 0) s.balance = 0;
    const maxUid = s.inv.reduce((m, it) => Math.max(m, it.uid), 0);
    if (!Number.isFinite(s.uidSeq) || s.uidSeq <= maxUid) s.uidSeq = maxUid + 1;
    if (!s.fair || typeof s.fair !== "object" || typeof s.fair.serverSeed !== "string" || !Number.isFinite(s.fair.nonce)) s.fair = f.fair;
    if (s.stats && typeof s.stats !== "object") s.stats = {};
    if (s.claimed && typeof s.claimed !== "object") s.claimed = {};
    return s;
  }
  let state = (() => {
    try {
      let raw = localStorage.getItem(STORE_KEY);
      if (!raw && STORE_KEY !== OLD_KEY && !devAs) raw = localStorage.getItem(OLD_KEY);   // переезд со старого общего ключа
      if (raw) return normalize(JSON.parse(raw));
    } catch {}
    return freshState();
  })();
  state.stats = Object.assign({ spins: 0, wins: 0, best: 0, wagered: 0, lowWins: 0, bestStreak: 0, bestCrash: 0, arenaWins: 0, contracts: 0 }, state.stats);
  state.claimed = state.claimed || {};
  // неизвестные подарки только прячем: если каталог не загрузился, коллекция игрока не должна пропасть
  if (Cat) state.inv = state.inv.filter((it) => byId[it.id] || !/^(g\d+|c\d+\.\d+\.\d+)$/.test(it.id));
  // приложение открыто в двух окнах: играет только одно, иначе окна затирают сохранения друг друга
  const TAB_ID = randHex(6), LEASE = STORE_KEY + "_tab";
  let inactive = false;
  const save = () => { if (inactive) return; try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch {} };
  try { localStorage.setItem(LEASE, TAB_ID); } catch {}
  window.addEventListener("storage", (e) => {
    if (e.key !== LEASE || !e.newValue || e.newValue === TAB_ID || inactive) return;
    inactive = true;
    const el = document.createElement("div");
    el.className = "lock-screen"; el.id = "tabLock";
    el.innerHTML = `<b>DuckChance открыт в другом окне</b><p>Играть можно только в одном окне</p><button class="mini-btn" id="tabHere">Играть здесь</button>`;
    document.body.appendChild(el);
    el.querySelector("#tabHere").onclick = () => location.reload();
  });

  // ---------- мелочи ----------
  const $ = (s, root = document) => root.querySelector(s);
  const all = (s, root = document) => root.querySelectorAll(s);
  // всё, что пришло от игроков или из админки, вставляем в HTML только через esc
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const safeUrl = (u) => (typeof u === "string" && /^https:\/\/[^\s'"()<>\\]+$/.test(u) ? u : "");
  const STAR = `<svg class="star"><use href="#star"/></svg>`;
  const fmt = (n) => Math.round(n).toLocaleString("ru-RU");
  const fmtS = (n) => n >= 1e6 ? (n / 1e6).toFixed(2).replace(/\.?0+$/, "").replace(".", ",") + "M" : n >= 1e5 ? Math.round(n / 1000) + "K" : fmt(n);
  const pct = (c) => (c * 100).toFixed(c > 0 && c < 0.1 ? 2 : 1).replace(".", ",") + "%";
  const xf = (m) => "×" + m.toFixed(2).replace(".", ",");
  const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => el.getClientRects().length > 0;

  function tween(from, to, ms, draw) {
    if (REDUCED || from === to) return draw(to);
    const t0 = performance.now();
    (function f(now) {
      const t = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - t, 3);
      draw(from + (to - from) * e);
      if (t < 1) requestAnimationFrame(f);
    })(t0);
  }

  // ---------- звук ----------
  // Тихие интерфейсные звуки из набора Google Material Design (лицензия CC BY 4.0).
  const SOUNDS = ["tick", "tap", "open", "close", "toggle", "win", "step", "lose", "coin", "bounce", "boom", "crack"];
  const bufs = {};
  let actx = null;
  function audio() {
    if (!actx) {
      try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; }
      SOUNDS.forEach((n) => fetch(`sounds/${n}.wav`).then((r) => r.arrayBuffer())
        .then((b) => new Promise((ok, no) => actx.decodeAudioData(b, ok, no))).then((buf) => (bufs[n] = buf)).catch(() => {}));
    }
    if (actx.state === "suspended") actx.resume();
    return actx;
  }
  function snd(name, vol = 0.4, rate = 1) {
    if (state.sound === false) return;
    const ctx = audio(), b = bufs[name];
    if (!ctx || !b) return;
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = b; src.playbackRate.value = rate; g.gain.value = vol;
    src.connect(g).connect(ctx.destination); src.start();
  }
  document.addEventListener("pointerdown", audio, { once: true });

  // ---------- отклик: вибрация и звук вместе ----------
  // Вибрация идёт через Telegram, вне Telegram на Android через navigator.vibrate.
  const canBuzz = () => !!navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive);
  const hap = {
    _t: 0,
    get on() { return state.haptics !== false; },
    _i(style) {
      if (!this.on) return;
      if (inTg) { try { tg.HapticFeedback.impactOccurred(style); } catch {} }
      else if (canBuzz()) navigator.vibrate(style === "heavy" ? 30 : style === "light" || style === "soft" ? 8 : 18);
    },
    _n(type) {
      if (!this.on) return;
      if (inTg) { try { tg.HapticFeedback.notificationOccurred(type); } catch {} }
      else if (canBuzz()) navigator.vibrate(type === "success" ? [12, 60, 12] : [40, 40, 40]);
    },
    tick(gap = 90, rate = 1) { const n = performance.now(); if (n - this._t > gap) { this._t = n; this._i("light"); snd("crack", 0.16, rate); } },
    soft() { snd("tap", 0.3); if (!this.on) return; if (inTg) { try { tg.HapticFeedback.selectionChanged(); } catch {} } else if (canBuzz()) navigator.vibrate(5); },
    select() { this.soft(); },
    hit() { this._i("medium"); snd("tap", 0.45); },
    stop() { this._i("rigid"); snd("bounce", 0.35, 0.8); },
    bounce() { this._i("medium"); snd("bounce", 0.5); },
    crack(n = 1) { this._i(n >= 3 ? "heavy" : "medium"); snd("crack", 0.7, 1.15 - n * 0.12); },
    rise(m) { this.tick(Math.max(55, 260 - m * 26), 1 + Math.min(m, 12) * 0.05); },   // чем выше множитель, тем чаще и выше
    coin() { this._i("light"); setTimeout(() => this._i("medium"), 70); snd("coin", 0.4); },
    step() { this._i("light"); setTimeout(() => this._i("medium"), 70); snd("step", 0.4); },
    win() { this._n("success"); setTimeout(() => this._i("light"), 180); setTimeout(() => this._i("light"), 300); snd("win", 0.5); },
    lose() { this._n("error"); snd("lose", 0.5); },
    boom() { this._i("heavy"); setTimeout(() => this._i("heavy"), 90); snd("boom", 0.4); },
    result(ok) { ok ? this.win() : this.lose(); },
  };

  // ---------- утки: анимированные стикеры (TGS это Lottie в gzip) ----------
  const duckCache = {};
  function duckData(name) {
    if (!duckCache[name]) {
      duckCache[name] = (async () => {
        if (!("DecompressionStream" in window)) throw new Error("no gzip");
        const r = await fetch(`ducks/${name}.tgs`);
        if (!r.ok) throw new Error("no file");
        return JSON.parse(await new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).text());
      })();
    }
    return duckCache[name];
  }
  function dropDuck(el) { if (el._anim) { try { el._anim.destroy(); } catch {} el._anim = null; } el.classList.remove("live"); }
  function setDuck(el, name) {
    if (el.dataset.duck !== name) { dropDuck(el); el.dataset.duck = name; }
    el.style.backgroundImage = `url("ducks/${name}.webp")`;
  }
  // loop=true: крутится, пока видна. loop=false: один проход и возврат к первому кадру.
  function playDuck(el, loop) {
    if (REDUCED || !window.lottie) return;
    const name = el.dataset.duck;
    if (el._anim) { loop ? el._anim.play() : el._anim.goToAndPlay(0, true); return; }
    if (el._loading === name) return;
    el._loading = name;
    duckData(name).then((data) => {
      el._loading = null;
      if (el.dataset.duck !== name || el._anim) return;
      liveDucks.add(el);
      el._anim = window.lottie.loadAnimation({ container: el, renderer: "svg", loop: !!loop, autoplay: true, animationData: JSON.parse(JSON.stringify(data)) });
      el.classList.add("live");
      if (!loop) el._anim.addEventListener("complete", () => el._anim && el._anim.goToAndStop(0, true));
      if (loop && !visible(el)) el._anim.pause();
    }).catch(() => { el._loading = null; });
  }
  // анимации уток держим только для видимых: невидимые выгружаем, иначе память растёт до сотни мегабайт
  const liveDucks = new Set();
  function pruneDucks() {
    for (const el of liveDucks) {
      if (el.isConnected && visible(el)) continue;
      dropDuck(el); liveDucks.delete(el);
    }
  }
  setInterval(pruneDucks, 5000);
  function syncDucks() {
    pruneDucks();
    all(".duck[data-loop]").forEach((el) => {
      if (visible(el)) playDuck(el, true); else if (el._anim) el._anim.pause();
    });
  }
  // Новый год: утки с пометкой data-ny меняются на праздничных всю зиму, с декабря по февраль, потом сами возвращаются
  const NY = (() => { const m = new Date().getMonth(); return m === 11 || m < 2; })();
  function initDucks(root = document) {
    all(".duck[data-duck]", root).forEach((el) => setDuck(el, (NY && el.dataset.ny) || el.dataset.duck));
  }

  // ---------- разметка подарков ----------
  // если картинки нет на CDN, берём её с API того же сервиса (cdn …/models/Подарок/png/Модель.png → api …/model/Подарок/Модель.png)
  window.giftImgFallback = (img) => { img.onerror = null; img.src = img.src.replace("cdn.changes.tg/gifts/models/", "api.changes.tg/model/").replace("/png/", "/") + "?size=256"; };
  // в плитках и фишках берём картинку 128 px (около 25 КБ вместо 80 КБ и в 16 раз меньше памяти), крупно показываем оригинал
  const thumbOf = (s) => `https://api.changes.tg/model/${encodeURIComponent(s.gift.replace(/\u2019/g, "'"))}/Original.png?size=128`;
  window.giftThumbFallback = (img) => { img.onerror = () => giftImgFallback(img); img.src = img.dataset.full; };
  const pic = (s, eager, full) => full
    ? `<img src="${s.img}" alt="" ${eager ? "" : 'loading="lazy"'} decoding="async" draggable="false" onerror="giftImgFallback(this)">`
    : `<img src="${thumbOf(s)}" data-full="${s.img}" width="128" height="128" alt="" ${eager ? "" : 'loading="lazy"'} decoding="async" draggable="false" onerror="giftThumbFallback(this)">`;
  function tile(s, cls = "", attrs = "", o = {}) {
    return `<div class="gift ${cls}" ${attrs} tabindex="0" role="button" aria-label="${s.gift}, ${fmt(s.price)} звёзд${o.label || ""}">
      ${o.rib ? `<span class="rib">${o.rib}</span>` : ""}${o.badge ? `<span class="xb">${o.badge}</span>` : ""}${pic(s)}
      <span class="nm">${s.gift}</span>
      <span class="pr">${STAR}${fmtS(s.price)}</span></div>`;
  }
  const chip = (s, cls = "") => `<span class="chip ${cls}">${pic(s, true)}</span>`;
  const starChip = `<span class="chip stars">${STAR}</span>`;

  // самый дорогой подарок, на который хватает суммы
  function bestGift(value) {
    let best = null;
    best = Cat ? Cat.best(value) : null;
    return best;
  }
  // выдача выигрыша: подарок по сумме и остаток звёздами
  // множитель от lo до hi со средним rtp (контракт, яйцо). Ниже lo формулу масштабируем, и среднее остаётся rtp
  function rangeMult(roll, rtp, lo, hi) {
    const base = Math.max(rtp, lo + 0.01), k = (hi - lo) / (base - lo) - 1;
    const m = lo + (hi - lo) * Math.pow(roll, k);
    return rtp >= lo + 0.01 ? m : m * (rtp / base);
  }
  // free: бесплатный выигрыш (яйцо дня) не идёт в фактический RTP игрока
  function payout(value, free) {
    value = Math.floor(value);
    if (!free) state.stats.won = (state.stats.won || 0) + value;
    const gift = bestGift(value), stars = value - (gift ? gift.price : 0);
    let uid = null;
    if (gift) { uid = state.uidSeq++; state.inv.push({ uid, id: gift.id }); }
    state.balance += stars; save();
    return { gift, uid, stars, value };
  }
  function grant(gift) { const uid = state.uidSeq++; state.inv.push({ uid, id: gift.id }); save(); return uid; }
  // подарок в стейкинге нельзя продать, поставить или передать
  const locked = (uid) => { const it = state.inv.find((x) => x.uid === uid); return !!(it && it.stake); };
  const invTile = (it, cls = "") => tile(byId[it.id], cls + (it.stake ? " locked" : ""), `data-uid="${it.uid}"`);
  function sellUids(uids) {
    uids = uids.filter((u) => !locked(u));
    let sum = 0;
    state.inv = state.inv.filter((it) => { if (!uids.includes(it.uid)) return true; sum += byId[it.id].price; return false; });
    uids.forEach((u) => stake.uids.delete(u));
    state.balance += sum; save();
    return sum;
  }

  // ---------- честная игра ----------
  function nextRound() {
    const f = state.fair;
    const round = { serverSeed: f.serverSeed, hash: f.hash, clientSeed: f.clientSeed, nonce: f.nonce, roll: Fair.roll(f.serverSeed, f.clientSeed, f.nonce) };
    state.fair = { ...Fair.newSeed(), clientSeed: f.clientSeed, nonce: f.nonce + 1 };
    save();
    return round;
  }

  // ---------- круг с бегунком ----------
  const CX = 200, R = 172;
  const polar = (deg, r) => { const a = (deg * Math.PI) / 180; return [CX + Math.sin(a) * r, CX - Math.cos(a) * r]; };
  const angDist = (a, b) => { const d = (((a - b) % 360) + 360) % 360; return Math.min(d, 360 - d); };
  class Dial {
    constructor(root) {
      this.root = root; this.angle = 0; this.shown = 0; this.token = 0; this.anim = null; this.giftId = null;
      root.classList.add("dial");
      root.innerHTML = `
        <svg class="ring" viewBox="0 0 400 400" aria-hidden="true"><circle cx="200" cy="200" r="172" class="track"/><path class="zone" d=""/><path class="bonus" d=""/></svg>
        <span class="bonus-duck duck" data-duck="presents" hidden></span>
        <button class="face" aria-label="Проиграть анимацию подарка"><span class="face-art" aria-hidden="true"></span>
          <span class="face-read"><span class="chance" aria-live="polite"></span><span class="chance-label"></span></span></button>
        <div class="orbit" aria-hidden="true"><div class="tail"></div><div class="thumb"><i></i></div></div>`;
      this.zone = $(".zone", root); this.bonus = $(".bonus", root); this.bonusDuck = $(".bonus-duck", root); this.face = $(".face", root); this.art = $(".face-art", root);
      this.chanceEl = $(".chance", root); this.labelEl = $(".chance-label", root); this.orbit = $(".orbit", root);
      this.face.addEventListener("click", () => { if (this.anim && !App.busy) this.anim.goToAndPlay(0, true); });
      this.setPointer(0);
    }
    // зелёная зона растёт симметрично от середины низа (180°)
    setZone(ch) {
      const half = ch * 180;
      let d = "";
      if (ch > 0) {
        const [sx, sy] = polar(180 - half, R), [ex, ey] = polar(180 + half, R);
        d = `M${sx.toFixed(2)} ${sy.toFixed(2)} A${R} ${R} 0 ${2 * half > 180 ? 1 : 0} 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`;
      }
      this.zone.setAttribute("d", d);
    }
    // сектор страйка: дуга внутри зоны шанса (по числам раунда from..to) и утка с подарками на ней
    setBonus(b, ch) {
      if (!b) { this.bonus.setAttribute("d", ""); this.bonusDuck.hidden = true; this.root.classList.remove("has-bonus"); return; }
      const a0 = Dial.landing(b.from, ch), a1 = Dial.landing(b.to, ch), [sx, sy] = polar(a0, R), [ex, ey] = polar(a1, R);
      this.bonus.setAttribute("d", `M${sx.toFixed(2)} ${sy.toFixed(2)} A${R} ${R} 0 0 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`);
      const [mx, my] = polar((a0 + a1) / 2, R - 20);       // чуть внутрь кольца, чтобы утка не вылезала за круг
      Object.assign(this.bonusDuck.style, { left: `${(mx / 4).toFixed(2)}%`, top: `${(my / 4).toFixed(2)}%` });
      setDuck(this.bonusDuck, "presents"); this.bonusDuck.hidden = false; this.root.classList.add("has-bonus");   // статичная картинка: анимация тормозила вращение
    }
    setStrike(on) { this.root.classList.toggle("strike", !!on); }
    setPointer(deg) { this.orbit.style.transform = `rotate(${deg.toFixed(3)}deg)`; }
    setChance(ch) { tween(this.shown, ch, 280, (x) => (this.chanceEl.textContent = pct(x))); this.shown = ch; }
    setText(big, label) { if (big !== null) this.chanceEl.textContent = big; this.labelEl.textContent = label; }
    mark(cls) { this.root.classList.remove("win", "lose", "spinning"); if (cls) this.root.classList.add(cls); }
    setGift(s) {
      const id = s ? s.id : null;
      if (id === this.giftId) return;
      this.giftId = id;
      const token = ++this.token;
      if (this.anim) { try { this.anim.destroy(); } catch {} this.anim = null; }
      this.face.classList.toggle("has", !!s);
      this.art.classList.remove("playing");
      this.art.innerHTML = s ? `<span class="anim"></span>${pic(s, true, true)}` : "";
      if (!s || REDUCED || !window.lottie) return;
      fetch(s.anim).then((r) => (r.ok ? r.json() : Promise.reject())).then((data) => {
        if (token !== this.token) return;
        this.anim = window.lottie.loadAnimation({ container: $(".anim", this.art), renderer: "svg", loop: false, autoplay: true, animationData: data });
        this.anim.addEventListener("DOMLoaded", () => token === this.token && this.art.classList.add("playing"));
      }).catch(() => {});
    }
    // угол остановки однозначно следует из числа roll
    static landing(roll, ch) {
      const half = ch * 180;
      if (roll < ch) return 180 - half + (roll / ch) * 2 * half;
      return (180 + half + ((roll - ch) / (1 - ch)) * (360 - 2 * half)) % 360;
    }
    // плавное торможение и короткое затухающее покачивание в конце
    spin(roll, ch, opts = {}) {
      const landDeg = Dial.landing(roll, ch), half = ch * 180;
      const margin = Math.abs(angDist(landDeg, 180) - half);
      const fast = state.fast;
      const instant = fast === 2;            // «Мгновенно»: бегунок сразу встаёт на итог
      const dur = REDUCED || instant ? (instant ? 120 : 300) : opts.dur || (fast ? 1800 : 5600), turns = REDUCED || instant ? 0 : opts.turns || (fast ? 3 : 7);
      const wobble = REDUCED || instant ? 0 : Math.min(2, margin * 0.6);
      this.mark("spinning");
      return new Promise((resolve) => {
        const from = this.angle, cur = ((from % 360) + 360) % 360;
        const to = from + turns * 360 + ((landDeg - cur + 360) % 360);
        const SETTLE = wobble ? 520 : 0, STEP = 12;
        let prev = Math.floor(from / STEP);
        const start = performance.now();
        const frame = (now) => {
          const t = now - start;
          if (t <= dur) this.angle = from + (to - from) * (1 - Math.pow(1 - t / dur, 4));
          else { const u = Math.min(1, (t - dur) / SETTLE); this.angle = to + wobble * Math.exp(-5 * u) * Math.sin(u * Math.PI * 3); }
          this.setPointer(this.angle);
          const st = Math.floor(this.angle / STEP);
          if (st !== prev && t <= dur) { prev = st; hap.tick(); }
          if (t < dur + SETTLE) requestAnimationFrame(frame);
          else { this.angle = ((to % 360) + 360) % 360; this.setPointer(this.angle); hap.stop(); resolve(); }
        };
        requestAnimationFrame(frame);
      });
    }
  }

  // ---------- конфетти ----------
  function confetti(colors, count = 110, origin) {
    if (REDUCED) return;
    const c = $("#fx"), ctx = c.getContext("2d"), dpr = Math.min(2, devicePixelRatio || 1);
    const W = innerWidth, H = innerHeight;
    c.width = W * dpr; c.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const px = origin ? origin[0] : W / 2, py = origin ? origin[1] : H * 0.4;
    const ps = Array.from({ length: count }, () => {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.5, sp = 4 + Math.random() * 10;
      return { x: px, y: py, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, w: 5 + Math.random() * 6, h: 3 + Math.random() * 4,
        c: colors[(Math.random() * colors.length) | 0], life: 1, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.5 };
    });
    let last = performance.now();
    (function frame(now) {
      const dt = Math.min(2, (now - last) / 16.7); last = now;
      ctx.clearRect(0, 0, W, H);
      let alive = false;
      for (const p of ps) {
        if (p.life <= 0 || p.y > H + 20) continue;
        alive = true;
        p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 0.3 * dt; p.vx *= 0.985; p.life -= 0.009 * dt; p.rot += p.vr * dt;
        ctx.save(); ctx.globalAlpha = Math.min(1, p.life * 2.5); ctx.fillStyle = p.c;
        ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore();
      }
      if (alive) requestAnimationFrame(frame); else ctx.clearRect(0, 0, W, H);
    })(last);
  }
  const PARTY = ["#34c759", "#ffd84d", "#2f8ef5", "#ff5fa2", "#ffffff"];

  // ---------- уведомление ----------
  let toastT;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2400);
  }

  // ---------- шторки ----------
  const scrim = $("#scrim");
  let sheetEl = null;
  function openSheet(sheet) {
    if (App.busy) return;
    if (DEMO && sheet.id === "depositSheet") sheet = $("#partnerSheet");
    closeSheet(true);
    sheetEl = sheet;
    scrim.hidden = false; sheet.hidden = false;
    sheet.dispatchEvent(new Event("sheet:open"));
    void sheet.offsetWidth;
    scrim.classList.add("on"); sheet.classList.add("on");
    document.body.style.overflow = "hidden";
    snd("open", 0.3); syncDucks();
    if (inTg) try { tg.BackButton.show(); } catch {}
  }
  function closeSheet(instant) {
    const sheet = sheetEl; if (!sheet) return;
    sheetEl = null;
    sheet.classList.remove("on"); scrim.classList.remove("on");
    if (!instant) snd("close", 0.3);
    document.body.style.overflow = "";
    if (inTg && !App.keepBack) try { tg.BackButton.hide(); } catch {}
    const hide = () => { if (sheetEl !== sheet) sheet.hidden = true; if (!sheetEl) scrim.hidden = true; syncDucks(); };
    instant ? hide() : setTimeout(hide, 320);
  }
  scrim.addEventListener("click", () => closeSheet());
  all("[data-close]").forEach((b) => b.addEventListener("click", () => closeSheet()));
  if (inTg) try { tg.BackButton.onClick(() => (sheetEl ? (App.sheetBack && App.sheetBack(sheetEl)) || closeSheet() : App.onBack && App.onBack())); } catch {}

  // ---------- баланс ----------
  let shownBalance = state.balance;
  function renderBalance(bump) {
    const nodes = all("[data-balance]");
    tween(shownBalance, state.balance, 500, (v) => nodes.forEach((n) => (n.textContent = fmt(v))));
    shownBalance = state.balance;
    if (bump) { const p = $(".stars-pill"); p.classList.remove("bump"); void p.offsetWidth; p.classList.add("bump"); }
  }

  // ---------- ставка: общая для всех режимов ----------
  const stake = { uids: new Set(), stars: 0 };
  const balInput = $("#balInput"), invGrid = $("#invGrid"), sellSel = $("#sellSelBtn"), stakeSheet = $("#stakeSheet");
  const giftsOnly = () => !!(App.mode && App.mode.giftsOnly);
  const maxItems = () => (App.mode && App.mode.maxItems) || 6;
  const stakeItems = () => state.inv.filter((it) => stake.uids.has(it.uid));
  function stakeValue() {
    let v = giftsOnly() ? 0 : Math.min(stake.stars, state.balance);
    for (const it of stakeItems()) v += byId[it.id].price;
    return v;
  }
  // списывает ставку и возвращает, что было поставлено
  function takeStake() {
    const items = stakeItems(), stars = giftsOnly() ? 0 : Math.min(stake.stars, state.balance);
    const gifts = items.map((it) => byId[it.id]);
    const value = stars + gifts.reduce((a, s) => a + s.price, 0);
    state.balance -= stars;
    if (stars > 0 && !gifts.length) state.lastBet = { mode: App.modeName, stars };   // для кнопки «Повторить»
    state.inv = state.inv.filter((it) => !stake.uids.has(it.uid));
    stake.uids.clear(); stake.stars = 0; balInput.value = 0;
    state.stats.wagered += value; state.stats.spins++;
    if (state.wager && state.wager.need > state.wager.done) state.wager.done += value;   // отыгрыш промокодов
    save(); renderBalance(); renderStake();
    return { value, gifts, stars };
  }
  function stakeChips(gifts, stars, max = 3) {
    const shown = gifts.slice(0, stars ? max - 1 : max).map((s) => chip(s));
    if (stars) shown.push(starChip);
    const rest = gifts.length + (stars ? 1 : 0) - shown.length;
    return shown.length ? `<span class="pile">${shown.join("")}${rest > 0 ? `<span class="more">+${rest}</span>` : ""}</span>` : `<span class="slot-add">+</span>`;
  }
  function renderStake() {
    const items = stakeItems(), stars = giftsOnly() ? 0 : Math.min(stake.stars, state.balance), v = stakeValue();
    all("[data-stake-body]").forEach((n) => (n.innerHTML = stakeChips(items.map((it) => byId[it.id]), stars)));
    all("[data-stake-sum]").forEach((n) => (n.textContent = fmt(v)));
    $("#invCount").textContent = state.inv.length || "";
    sellSel.disabled = !stake.uids.size;
    sellSel.textContent = stake.uids.size ? `Продать выбранные (${stake.uids.size})` : "Продать выбранные";
    stakeSheet.classList.toggle("gifts-only", giftsOnly());
    if (!stakeSheet.hidden) {
      invGrid.innerHTML = state.inv.length
        ? [...state.inv].sort((a, b) => byId[b.id].price - byId[a.id].price)
          .map((it) => invTile(it, stake.uids.has(it.uid) ? "sel" : "")).join("")
        : state.balance > 0
          ? `<div class="empty">Подарков пока нет</div>`
          : `<div class="empty start-empty"><b>На балансе 0 звёзд</b><span>${freeEggReady() ? "Откройте бесплатное яйцо или пополните баланс" : "Пополните баланс, чтобы играть"}</span>
              <span class="start-btns">${freeEggReady() ? `<button class="mini-btn" data-start="egg">Забрать бесплатное яйцо</button>` : ""}<button class="mini-btn ${freeEggReady() ? "ghost" : ""}" data-start="deposit">Пополнить</button></span></div>`;
    }
    if (App.mode && App.mode.onStake) App.mode.onStake();
  }
  stakeSheet.addEventListener("sheet:open", () => { stakeSheet.hidden = false; renderStake(); });
  invGrid.addEventListener("click", (e) => {
    const st = e.target.closest("[data-start]");
    if (st) { closeSheet(); setTimeout(() => (st.dataset.start === "egg" ? showMode("egg") : openSheet($("#depositSheet"))), 320); return; }
    const c = e.target.closest("[data-uid]"); if (App.busy || !c || App.pressed) return;
    const uid = Number(c.dataset.uid);
    if (locked(uid)) return toast("Подарок в стейкинге");
    if (stake.uids.has(uid)) stake.uids.delete(uid);
    else { if (stake.uids.size >= maxItems()) return toast(`В ставке не больше ${maxItems()} подарков`); stake.uids.add(uid); }
    hap.select(); renderStake();
  });
  balInput.addEventListener("input", () => {
    if (App.busy) return;
    stake.stars = Math.min(Math.max(0, Math.floor(Number(balInput.value) || 0)), state.balance);
    if (Number(balInput.value) > state.balance) balInput.value = state.balance;
    renderStake();
  });
  all("[data-bal]").forEach((b) => b.addEventListener("click", () => {
    if (App.busy) return;
    if (!state.balance && b.dataset.bal !== "zero") return toast("На балансе нет звёзд");
    const cur = Math.floor(Number(balInput.value) || 0), k = b.dataset.bal;
    const v = k === "max" ? state.balance : k === "half" ? Math.floor((cur || state.balance) / 2) : k === "x2" ? cur * 2
      : k === "p100" ? cur + 100 : k === "p1k" ? cur + 1000 : 0;
    balInput.value = Math.max(0, Math.min(state.balance, v));
    balInput.dispatchEvent(new Event("input"));
  }));
  // ---------- деньги ведёт сервер ----------
  // Баланс, подарки и стейкинг хранятся на сервере, здесь их копия для показа.
  // Ставки, выигрыши, продажа и награды идут запросами, ответ приносит новое состояние.
  const mskDay = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  const STAT_KEYS = ["spins", "wins", "lowWins", "bestStreak", "bestCrash", "contracts", "arenaWins", "eggs", "wagered", "won"];
  function applyServer(s) {
    if (!s || typeof s.balance !== "number") return;
    state.balance = s.balance;
    state.inv = Array.isArray(s.inv) ? s.inv : [];
    if (s.fair) state.fair = { hash: s.fair.hash, clientSeed: s.fair.clientSeed, nonce: s.fair.nonce };
    state.claimed = {};
    Object.entries(s.claimed || {}).forEach(([k, v]) => (state.claimed[k] = v === "once" ? true : v));
    state.freeEgg = s.freeEgg || null;
    state.wager = s.wager || null;
    STAT_KEYS.forEach((k) => { if (s.stats && s.stats[k] != null) state.stats[k] = s.stats[k]; });
    const have = new Set(state.inv.filter((it) => !it.stake).map((it) => it.uid));
    [...stake.uids].forEach((u) => { if (!have.has(u)) stake.uids.delete(u); });
    save(); renderBalance(); renderStake(); renderProfile(); renderTasks();
    if (App.mode && App.mode.onStake && !App.busy) App.mode.onStake();
  }
  // что ставим: звёзды и номера подарков
  function stakeBody() {
    return { stars: giftsOnly() ? 0 : Math.min(stake.stars, state.balance), uids: stakeItems().map((it) => it.uid) };
  }
  // ставка ушла на сервер: сразу убираем её из показа, точное состояние придёт в ответе
  function spendLocal(body) {
    state.balance = Math.max(0, state.balance - (body.stars || 0));
    state.inv = state.inv.filter((it) => !(body.uids || []).includes(it.uid));
    if (body.stars > 0 && !(body.uids || []).length) state.lastBet = { mode: App.modeName, stars: body.stars };
    stake.uids.clear(); stake.stars = 0; balInput.value = 0;
    renderBalance(); renderStake();
  }
  function moneyErr(e) {
    const t = e && e.message, s = e && e.status;
    return t === "not enough stars" ? "Не хватает звёзд" : t === "gift not yours" ? "Подарок уже недоступен"
      : s === 426 ? "Вышло обновление, перезапустите приложение" : s === 428 ? "Нет соединения, попробуйте ещё раз"
      : s === 429 ? "Слишком часто, подождите" : t === "chance too low" ? "Шанс меньше 1%, выберите цель дешевле"
      : t === "target too cheap" ? "Цель должна быть дороже ставки" : t === "target too high" ? "Выберите цель дешевле" : t === "bet too high" ? "Слишком большая ставка" : t === "free egg used" ? "Следующее бесплатное яйцо завтра"
      : s >= 500 || !s ? "Сервер не отвечает, ставка не списана" : "Не получилось, попробуйте ещё раз";
  }
  async function money(path, body) {
    if (!App.walletReady) { if (App.syncWallet) App.syncWallet(); throw Object.assign(new Error("not ready"), { status: 428 }); }
    return App.api("POST", path, body);
  }
  async function sellUids(uids) {
    const r = await money("/api/w/sell", { uids });
    applyServer(r.state);
    return r.sold;
  }
  const sold = (p) => p.then((sum) => { hap.coin(); renderBalance(true); toast(`Продано за ${fmt(sum)} звёзд`); return sum; }, (e) => { toast(moneyErr(e)); if (App.syncWallet) App.syncWallet(); });
  sellSel.addEventListener("click", () => {
    if (App.busy || !stake.uids.size) return;
    sold(sellUids([...stake.uids]));
  });
  all(".stake-slot").forEach((b) => b.addEventListener("click", () => { if (!(App.mode && App.mode.lockStake && App.mode.lockStake())) openSheet(stakeSheet); }));

  // ---------- окно выигрыша и плашка проигрыша ----------
  const result = $("#result"), resGift = $("#resGift"), resOk = $("#resOk"), resSell = $("#resSell"), miss = $("#miss");
  let prize = null;
  let prizeAnim = null;
  function showPrize({ gift, uid, stars = 0, sub = "" }) {
    prize = { gift, uid };
    if (prizeAnim) { try { prizeAnim.destroy(); } catch {} prizeAnim = null; }
    resGift.className = "res-art" + (gift ? "" : " stars");
    resGift.innerHTML = gift ? `<span class="anim"></span>${pic(gift, true, true)}` : `<b>${STAR}${fmt(stars)}</b>`;
    $("#resTitle").innerHTML = gift ? gift.gift : "Звёзды на балансе";
    $("#resText").innerHTML = [gift ? `${STAR} ${fmt(gift.price)}` : "", sub].filter(Boolean).join(" · ");
    const extra = $("#resExtra");
    extra.hidden = !(gift && stars);
    extra.innerHTML = `Сдача ${STAR} ${fmt(stars)} уже на балансе`;
    resSell.hidden = !gift; $("#resShare").hidden = !gift;
    if (gift) resSell.innerHTML = `Продать за ${STAR}${fmtS(gift.price)}`;
    result.hidden = false; void result.offsetWidth; result.classList.add("on");
    hap.win();
    renderBalance(!!stars);
    if (gift && window.nyPrize) {       // новогодняя сцена с этим подарком (winter.js)
      window.nyPrize(resGift, gift, () => { resGift.innerHTML = pic(gift, true, true); });
    } else if (gift && !REDUCED && window.lottie) {
      fetch(gift.anim).then((r) => (r.ok ? r.json() : Promise.reject())).then((data) => {
        if (!prize || prize.gift !== gift || result.hidden) return;
        prizeAnim = window.lottie.loadAnimation({ container: $(".anim", resGift), renderer: "svg", loop: false, autoplay: true, animationData: data });
        prizeAnim.addEventListener("DOMLoaded", () => resGift.classList.add("playing"));
      }).catch(() => {});
    }
  }
  function hidePrize() {
    result.classList.remove("on");
    setTimeout(() => { result.hidden = true; }, 320);
    renderStake(); renderTasks(); renderProfile();
  }
  resOk.addEventListener("click", () => { hidePrize(); });
  resSell.addEventListener("click", () => {
    if (!prize || !prize.gift) return;
    sold(sellUids([prize.uid]));
    hidePrize();
  });
  // выигрыш в сторис: картинка подарка лежит на сайте, ссылка ведёт в приложение
  $("#resShare").addEventListener("click", () => {
    const g = prize && prize.gift; if (!g) return;
    const link = `https://t.me/${BOT_USERNAME}` + (user ? `?start=ref_${user.id}` : "");
    const text = `Выиграл ${g.gift} за ${fmt(g.price)} звёзд`;
    hap.soft();
    if (inTg && tg.shareToStory) {
      // зимой: ролик «подарок вылетает из коробки», свой для каждой коллекции
      const slug = g.gift.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, "-");
      const media = NY ? `${SITE}/share/ny/${slug}.mp4` : Number(g.id.slice(1)) < 75 ? `${SITE}/share/${g.id}.jpg` : `${SITE}/img/logo-banner.jpg`;
      try { tg.shareToStory(media, { text: `${text}\n${link}`, widget_link: { url: link, name: "Играть" } }); return; } catch {}
    }
    if (navigator.share) navigator.share({ text, url: link }).catch(() => {});
    else if (navigator.clipboard) navigator.clipboard.writeText(`${text} ${link}`).then(() => toast("Текст и ссылка скопированы"), () => toast("Сторис доступны в Telegram"));
    else toast("Сторис доступны в Telegram");
  });

  let missT;
  function showMiss(title, text) {
    $("#missTitle").textContent = title;
    $("#missText").innerHTML = text;
    miss.classList.add("on"); hap.lose();
    const d = $(".duck", miss); playDuck(d, false);
    clearTimeout(missT); missT = setTimeout(() => miss.classList.remove("on"), 2600);
  }

  // ---------- история: кружки как сторис ----------
  const MODE_DUCK = { classic: "chart", streak: "fire", contract: "wizard", arena: "ball", crash: "rocket", egg: "hatch" };
  // quiet: записать раунд до анимации, не показывая итог; показать потом через logShow(entry)
  function log(entry, quiet) {
    (state.played = state.played || {})[entry.mode] = 1;
    state.history.unshift(entry);
    state.history = state.history.slice(0, 50);
    save();
    if (!quiet) logShow(entry);
  }
  function logShow(entry) {
    // выигрыш в одиночном режиме попадает в общую ленту (краш и арену сервер добавляет сам)
    if (entry.win && App.reportWin && ["classic", "streak", "contract", "egg"].includes(entry.mode)) {
      const g = entry.id && byId[entry.id];
      App.reportWin(entry.mode, g ? g.price : Math.round((entry.bet || 0) * (entry.mult || 0)), entry.id || null, entry.mult);
    }
    renderFeed(true); renderTasks(); markEgg();
    if (App.modeName === entry.mode) showHint(entry.mode);
  }
  function renderFeed(fresh) {
    $("#feed").hidden = !state.history.length;
    $("#hist").innerHTML = state.history.slice(0, 30).map((h, i) => {
      const s = h.id && byId[h.id];
      const inner = s ? `<span class="in">${pic(s)}</span>`
        : `<span class="in plain"><img src="ducks/${MODE_DUCK[h.mode] || "star"}.webp" alt=""></span>`;
      return `<button class="story ${h.win ? "w" : ""} ${fresh && i === 0 ? "new" : ""}" data-h="${i}" aria-label="Проверить раунд">
        <span class="sring">${inner}</span><span class="x">${xf(h.mult)}</span></button>`;
    }).join("");
    if (fresh) $("#hist").scrollTo({ left: 0, behavior: "smooth" });
  }

  const fairSheet = $("#fairSheet"), verifyBox = $("#verifyBox"), clientSeed = $("#clientSeed");
  function openFair(h) {
    $("#fairHash").textContent = state.fair.hash;
    clientSeed.value = state.fair.clientSeed;
    $("#fairNonce").textContent = state.fair.nonce;
    verifyBox.hidden = !h;
    if (h && h.online) return openFairOnline(h);
    if (h && !h.serverSeed) {                     // онлайн-раунд, сыгранный до обновления проверки
      verifyBox.classList.remove("bad");
      verifyBox.innerHTML = `<b>Онлайн-раунд</b><span>${esc(h.text)}</span><span>Для этого раунда проверка недоступна</span>`;
      return openSheet(fairSheet);
    }
    if (h) {
      const hashOk = hex(sha256(enc(h.serverSeed))) === h.hash;
      const r = Fair.roll(h.serverSeed, h.clientSeed, h.nonce);
      const ok = hashOk && Math.abs(r - h.roll) < 1e-12;
      verifyBox.classList.toggle("bad", !ok);
      verifyBox.innerHTML = `
        <b>${ok ? "Результат подтверждён" : "Проверка не прошла"}</b>
        <span>Раунд №${esc(h.nonce)}. ${esc(h.text)}</span>
        <span>Число раунда: ${(r * 100).toFixed(3).replace(".", ",")}</span>
        <span>Серверный сид: <code>${h.serverSeed}</code></span>
        <span>Хэш до раунда ${hashOk ? "совпадает" : "не совпадает"}: <code>${h.hash}</code></span>
        <span>Ваш сид: <code>${h.clientSeed}</code></span>`;
    }
    openSheet(fairSheet);
  }
  // онлайн-раунды (Краш, Арена) разыгрывает сервер: до раунда он показывает отпечаток sha256(число:доля возврата),
  // после раунда раскрывает число. Здесь пересчитываем результат и сверяем с тем, что произошло
  function openFairOnline(h) {
    const o = h.online, n = (x) => (x * 100).toFixed(3).replace(".", ",");
    let rows = [], ok = false;
    if (!o.seed) {
      verifyBox.classList.remove("bad");
      verifyBox.innerHTML = `<b>Раунд ещё не раскрыт</b><span>${esc(h.text)}</span><span>Отпечаток: <code>${esc(o.hash)}</code></span>`;
      return openSheet(fairSheet);
    }
    const hashOk = hex(sha256(enc(`${o.seed}:${o.rtp}`))) === o.hash;
    const roll = parseInt(hex(sha256(enc(o.seed))).slice(0, 13), 16) / 16 ** 13;
    if (o.kind === "crash") {
      const cp = Math.min(1000, Math.max(1, Math.floor((o.rtp / (1 - roll)) * 100) / 100));
      ok = hashOk && Math.abs(cp - o.cp) < 1e-9;
      rows = [`Точка взрыва по формуле: ${xf(cp)}, в игре: ${xf(o.cp)}`];
    } else {
      const total = o.shares.reduce((a, b) => a + b, 0);
      let acc = 0, wi = o.shares.length - 1;
      for (let i = 0; i < o.shares.length; i++) { acc += o.shares[i] / total; if (roll < acc) { wi = i; break; } }
      ok = hashOk && wi === o.winner;
      rows = [`Побеждает доля, в которую попало число: игрок №${wi + 1}, в игре: №${o.winner + 1}`];
    }
    verifyBox.classList.toggle("bad", !ok);
    verifyBox.innerHTML = `
      <b>${ok ? "Результат подтверждён" : "Проверка не прошла"}</b>
      <span>${esc(h.text)}</span>
      <span>Число раунда: ${n(roll)}</span>
      ${rows.map((r) => `<span>${esc(r)}</span>`).join("")}
      <span>Доля возврата раунда: ${Math.round(o.rtp * 1000) / 10}%</span>
      <span>Отпечаток до раунда ${hashOk ? "совпадает" : "не совпадает"}: <code>${esc(o.hash)}</code></span>
      <span>Раскрытое число: <code>${esc(o.seed)}</code></span>`;
    openSheet(fairSheet);
  }
  $("#fairBtn").addEventListener("click", () => openFair());
  $("#hist").addEventListener("click", (e) => { const b = e.target.closest("[data-h]"); if (b) openFair(state.history[Number(b.dataset.h)]); });
  clientSeed.addEventListener("change", () => {
    const v = clientSeed.value.trim();
    if (!v || App.busy) { clientSeed.value = state.fair.clientSeed; return; }
    // сид хранится на сервере: от него и секрета сервера считается каждый следующий раунд
    if (App.walletReady) App.api("POST", "/api/w/seed", { clientSeed: v }).then((st) => { applyServer(st); toast("Сид сохранён"); }, () => { clientSeed.value = state.fair.clientSeed; toast("Не получилось сохранить сид"); });
    else { clientSeed.value = state.fair.clientSeed; toast("Нет соединения, попробуйте ещё раз"); }
  });

  // ---------- пополнение звёздами Telegram ----------
  // Счета созданы заранее через бота (createInvoiceLink, валюта XTR). Приложение открывает счёт
  // через tg.openInvoice и начисляет баланс после статуса "paid".
  // Сейчас начисление идёт в браузере. В рабочем сервисе баланс начисляет сервер по событию successful_payment.
  const INVOICES = {
    10: "https://t.me/$ThHzXod7yUsvHwAA0KMZ1YSQHbw", 50: "https://t.me/$eYtStId7yUswHwAAgCE4vk4gp8w",
    100: "https://t.me/$WONdfId7yUsxHwAAp8IUBHme8F4", 250: "https://t.me/$nuSmI4d7yUsyHwAAQ4B9Zte7PFM",
    500: "https://t.me/$7-pqaod7yUszHwAAZ4TCnz36KrQ", 1000: "https://t.me/$t10DoId7yUs0HwAAMKDceCjLeDg",
  };
  function buyStars(n) {
    if (!INVOICES[n]) return;
    if (App.live && App.live.deposits === false) return toast("Пополнение временно недоступно");
    if (!inTg || !tg.openInvoice) return toast("Пополнение доступно в Telegram");
    hap.soft();
    tg.openInvoice(INVOICES[n], (status) => {
      if (status === "paid") {
        // звёзды начисляет сервер (бот получил оплату и поставил выдачу): забираем её, пока не придёт
        closeSheet(); toast("Оплата прошла, звёзды скоро придут");
        [700, 2000, 5000, 12000].forEach((ms) => setTimeout(() => App.claimGrants && App.claimGrants(), ms));
      } else if (status === "failed") toast("Оплата не прошла");
    });
  }
  $("#amounts").addEventListener("click", (e) => { const b = e.target.closest("[data-a]"); if (b) buyStars(Number(b.dataset.a)); });
  // ---------- NFT через аккаунт подарков (Telethon): пополнение подарком и вывод в Telegram (server/nft.py) ----------
  const nftCfg = () => (App.live && App.live.nft) || null;
  const nftAcc = () => "@" + ((nftCfg() && nftCfg().account) || "waynedeveloper");
  const openTgLink = (u) => { if (inTg && tg.openTelegramLink) tg.openTelegramLink(u); else window.open(u, "_blank"); };
  const ask = (text) => new Promise((res) => { if (inTg && tg.showConfirm) { try { return tg.showConfirm(text, (ok) => res(!!ok)); } catch {} } res(window.confirm(text)); });
  // ---------- окно пополнения: звёзды, CryptoBot, xRocket, NFT-подарок ----------
  const cryptoCfg = () => (App.live && App.live.crypto) || null;
  const WAY_TEXT = { stars: "Оплата звёздами Telegram, зачисление сразу", cryptobot: "Оплата криптой в @CryptoBot: USDT, TON, BTC и другие",
    xrocket: "Оплата криптой в @xRocket", keeper: "Перевод TON из кошелька Keeper (бывший Tonkeeper)", nft: "Пополнение NFT-подарком" };
  let depWay = "stars", cryptoStars = 0, cryptoInv = null, cryptoTimer = null;
  const usdOf = (n) => { const r = (cryptoCfg() && cryptoCfg().star_usd) || 0.013; return (Math.ceil(n * r * 100 - 1e-9) / 100).toFixed(2); };
  function setWay(w) {
    depWay = w;
    all("#depWays .dep-way").forEach((b) => { b.classList.toggle("on", b.dataset.way === w); b.setAttribute("aria-selected", b.dataset.way === w); });
    const pane = w === "cryptobot" || w === "xrocket" || w === "keeper" ? "crypto" : w;
    all("#depositSheet .dep-pane").forEach((p) => (p.hidden = p.dataset.pane !== pane));
    $("#depHeroText").textContent = WAY_TEXT[w];
    const hero = $("#depositSheet .dep-hero .duck");
    const heroDuck = { stars: "money", cryptobot: "moneyface", xrocket: "rocket", keeper: "comet", nft: NY ? "presents" : "gift" }[w];
    if (hero && hero.dataset.duck !== heroDuck) { setDuck(hero, heroDuck); playDuck(hero, true); }
    if (pane === "crypto") paintCrypto();
  }
  function paintCrypto() {
    const c = cryptoCfg(); if (!c) return;
    $("#cryptoPacks").innerHTML = c.packs.map((n, i) => `<button class="pack ${cryptoStars === n ? "on" : ""}" data-cs="${n}">
      <span class="pile-s s${Math.min(4, 1 + Math.floor(i / 1.5))}">${STAR.repeat(Math.min(4, 1 + Math.floor(i / 1.5)))}</span><b>${fmt(n)}</b><i>$${usdOf(n)}</i></button>`).join("");
    const btn = $("#cryptoPay"), name = { xrocket: "xRocket", keeper: "Keeper" }[depWay] || "CryptoBot";
    btn.disabled = !(cryptoStars >= c.min);
    btn.textContent = cryptoStars >= c.min ? `Оплатить $${usdOf(cryptoStars)} в ${name}` : cryptoStars ? `Минимум ${fmt(c.min)} звёзд` : "Выберите сумму";
    $("#cryptoNote").textContent = `Курс: 100 звёзд = $${usdOf(100)}. ${depWay === "xrocket" ? "Цена в USDT" : depWay === "keeper" ? "Сумма в TON — по текущему курсу" : "USDT, TON, BTC и другие"}. Зачисление ${depWay === "keeper" ? "за 1–2 минуты" : "за полминуты"}.`;
    if (!cryptoInv || cryptoInv.provider !== depWay) { $("#cryptoWait").hidden = true; $("#tonDetails").hidden = true; }
    else { $("#cryptoWait").hidden = false; $("#tonDetails").hidden = depWay !== "keeper"; }
  }
  function paintDeposit() {
    const c = nftCfg(), cr = cryptoCfg(), prov = (cr && cr.providers) || [];
    $('#depWays [data-way="nft"]').hidden = !(c && c.deposit);
    $('#depWays [data-way="cryptobot"]').hidden = !prov.includes("cryptobot");
    $('#depWays [data-way="xrocket"]').hidden = !prov.includes("xrocket");
    $('#depWays [data-way="keeper"]').hidden = !prov.includes("keeper");
    $("#depWays").hidden = [...all("#depWays .dep-way")].filter((b) => !b.hidden).length < 2;
    all(".nft-acc").forEach((n) => (n.textContent = nftAcc()));
    $("#depNote").textContent = "1 звезда в игре = 1 звезда Telegram. Вывести звёзды нельзя. " +
      (c && c.withdraw ? "Подарки можно вывести в Telegram." : "Вывод подарков скоро откроется.");
    if ($(`#depWays [data-way="${depWay}"]`).hidden) depWay = "stars";
    setWay(depWay);
  }
  all("[data-deposit]").forEach((b) => b.addEventListener("click", () => { paintDeposit(); openSheet($("#depositSheet")); }));
  $("#depWays").addEventListener("click", (e) => {
    const b = e.target.closest("[data-way]"); if (!b || b.dataset.way === depWay) return;
    hap.select(); playDuck($(".duck", b), false); setWay(b.dataset.way);
  });
  $("#cryptoPacks").addEventListener("click", (e) => {
    const b = e.target.closest("[data-cs]"); if (!b) return;
    cryptoStars = Number(b.dataset.cs); $("#cryptoOwn").value = ""; hap.select(); paintCrypto();
  });
  $("#cryptoOwn").addEventListener("input", () => { cryptoStars = Math.max(0, Math.floor(Number($("#cryptoOwn").value) || 0)); paintCrypto(); });
  function waitCrypto(inv) {
    cryptoInv = inv; clearTimeout(cryptoTimer);
    $("#cryptoWait").hidden = false;
    $("#cryptoWaitText").textContent = inv.provider === "keeper"
      ? `Переведите ${inv.ton} TON с комментарием ${inv.comment}: ${fmt(inv.stars)} звёзд придут сами`
      : `Счёт на ${fmt(inv.stars)} звёзд, $${inv.usd}. Оплатите его в ${inv.provider === "xrocket" ? "@xRocket" : "@CryptoBot"}, звёзды придут сами`;
    $("#cryptoOpen").textContent = inv.provider === "keeper" ? "Открыть Keeper" : "Открыть счёт";
    $("#tonDetails").hidden = inv.provider !== "keeper";
    if (inv.provider === "keeper") { $("#tonAmount").textContent = `${inv.ton} TON`; $("#tonAddress").textContent = inv.address; $("#tonComment").textContent = inv.comment; }
    const d = $("#cryptoWait .duck"); setDuck(d, "think"); playDuck(d, true);
    let tries = 0;
    const tick = async () => {
      if (!cryptoInv || cryptoInv.id !== inv.id) return;
      try {
        const r = await App.api("GET", `/api/pay/crypto/${inv.id}`);
        if (r.status === "paid") {
          cryptoInv = null; $("#cryptoWait").hidden = true; $("#tonDetails").hidden = true;
          hap.win(); toast(`Оплата прошла: +${fmt(r.stars)} звёзд`);
          [300, 2000, 6000].forEach((ms) => setTimeout(() => App.claimGrants && App.claimGrants(), ms));
          return;
        }
        if (r.status === "expired" || r.status === "cancelled") { cryptoInv = null; $("#cryptoWait").hidden = true; $("#tonDetails").hidden = true; toast("Счёт истёк, создайте новый"); return; }
      } catch {}
      if (++tries < 400) cryptoTimer = setTimeout(tick, tries < 30 ? 4000 : 10000);
    };
    cryptoTimer = setTimeout(tick, 4000);
  }
  $("#cryptoPay").addEventListener("click", async () => {
    const c = cryptoCfg(); if (!c || cryptoStars < c.min || !App.api) return;
    if (App.live && App.live.deposits === false) return toast("Пополнение временно недоступно");
    const btn = $("#cryptoPay"); btn.disabled = true; btn.textContent = "Создаём счёт…";
    try {
      const inv = await App.api("POST", "/api/pay/crypto", { provider: depWay, stars: cryptoStars });
      hap.soft(); waitCrypto(inv);
      if (inv.url) (inv.provider === "keeper" ? openOut : openTgLink)(inv.url);
    } catch (e) {
      toast(e && e.status === 429 ? "Слишком часто, подождите минуту" : e && e.message === "provider off" ? "Этот способ временно недоступен" : "Не получилось создать счёт, попробуйте ещё раз");
    }
    paintCrypto();
  });
  $("#cryptoOpen").addEventListener("click", () => { if (cryptoInv && cryptoInv.url) (cryptoInv.provider === "keeper" ? openOut : openTgLink)(cryptoInv.url); });
  // ссылка на кошелёк открывается вне Telegram: приложение Keeper подхватит её само
  function openOut(u) { if (inTg && tg.openLink) { try { return tg.openLink(u); } catch {} } window.open(u, "_blank"); }
  $("#tonDetails").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-copy-ton]"); if (!b || !cryptoInv) return;
    const v = { ton: cryptoInv.ton, address: cryptoInv.address, comment: cryptoInv.comment }[b.dataset.copyTon];
    try { await navigator.clipboard.writeText(v); hap.select(); toast("Скопировано"); } catch { toast(v); }
  });
  $("#depNftGo").addEventListener("click", () => openTgLink("https://t.me/" + nftAcc().slice(1)));
  $("#depNftSync").addEventListener("click", async () => {
    if (!App.api) return;
    try { await App.api("POST", "/api/nft/sync", {}); } catch (e) { if (e && e.status === 429) return toast("Уже проверяем, подождите минуту"); }
    toast("Проверяем подарки, это займёт до минуты");
    [5000, 12000, 30000, 60000].forEach((ms) => setTimeout(() => App.syncWallet && App.syncWallet(), ms));
  });

  let wdFocus = null;
  function wagerNote() {
    const w = state.wager, left = w ? Math.max(0, Math.ceil(w.need - w.done)) : 0;
    $("#wdWager").hidden = !left;
    if (left) $("#wdWager").innerHTML = `До вывода осталось отыграть ${STAR} <b>${fmt(left)}</b> из ${fmt(w.need)}<i style="width:${Math.min(100, (w.done / w.need) * 100)}%"></i>`;
  }
  // ---------- демо-режим: баланс партнёр ставит сам, вывод только показываем ----------
  function setDemo(on) {
    try { on ? sessionStorage.setItem("dc_demo", "1") : sessionStorage.removeItem("dc_demo"); } catch {}
    location.reload();
  }
  function paintDemoWithdraw() {
    const acc = "@" + ((App.live && App.live.nft_account) || "waynedeveloper");
    const list = [...state.inv].filter((it) => byId[it.id]).sort((a, b) => (b.uid === wdFocus) - (a.uid === wdFocus) || byId[b.id].price - byId[a.id].price);
    $("#wdWager").hidden = $("#wdBtn").hidden = true;
    let html = `<ol class="wd-steps"><li><span>Напишите <b>${esc(acc)}</b> любое сообщение. Без переписки Telegram не даст передать подарок</span></li><li><span>Нажмите «Вывести». Подарок придёт в Telegram</span></li></ol>
      <button class="cta inline ghost" data-wd-chat>Написать ${esc(acc)}</button>`;
    html += list.length
      ? `<div class="wd-list">${list.map((it) => `<div class="wd-item">${tile(byId[it.id], "sm")}<button class="mini-btn" data-wd-demo="${it.uid}">Вывести</button><span class="wd-fee">без комиссии</span></div>`).join("")}</div>`
      : `<p class="wd-empty">Нет подарков для вывода</p>`;
    $("#wdBox").innerHTML = html;
  }
  if (DEMO) {
    $("#wdBox").addEventListener("click", async (e) => {
      const b = e.target.closest("[data-wd-demo]"); if (!b || b.disabled) return;
      const uid = Number(b.dataset.wdDemo), it = state.inv.find((x) => x.uid === uid); if (!it) return;
      b.disabled = true; b.textContent = "Отправляем…";
      try { const r = await App.api("POST", "/api/demo/withdraw", { uid }); await wait(900); applyServer(r.state); hap.win(); toast(`${r.title || byId[it.id].gift} отправлен`); paintDemoWithdraw(); }
      catch (er) { b.disabled = false; b.textContent = "Вывести"; toast(moneyErr(er)); }
    });
  }
  // партнёрка: настройки баланса и шансов
  const partnerSheet = $("#partnerSheet"), partnerRtp = $("#partnerRtp"), partnerRtpVal = $("#partnerRtpVal");
  const partnerDemoSw = $("#partnerDemoSw"), partnerBalBox = $("#partnerBalanceBox");
  if (partnerSheet) {
    partnerDemoSw.checked = DEMO;
    partnerBalBox.hidden = !DEMO;
    partnerDemoSw.addEventListener("change", () => setDemo(partnerDemoSw.checked));
    partnerSheet.addEventListener("sheet:open", async () => {
      if (DEMO) $("#demoStars").value = state.balance || "";
      try {
        const c = await App.api("GET", "/api/demo/config");
        partnerRtp.value = c.rtp; partnerRtpVal.textContent = c.rtp + "%";
      } catch {}
    });
    partnerRtp.addEventListener("input", () => { partnerRtpVal.textContent = partnerRtp.value + "%"; });
    $("#demoPacks").addEventListener("click", (e) => { const b = e.target.closest("[data-n]"); if (b) { $("#demoStars").value = b.dataset.n; hap.select(); } });
    $("#demoSet").addEventListener("click", async () => {
      const n = Math.floor(Number($("#demoStars").value));
      if (!(n >= 0 && n <= 1e6)) return toast("От 0 до 1 000 000 звёзд");
      try { applyServer(await App.api("POST", "/api/demo/topup", { stars: n })); hap.coin(); toast("Баланс установлен"); } catch (er) { toast(moneyErr(er)); }
    });
    $("#partnerSave").addEventListener("click", async () => {
      try { await App.api("POST", "/api/demo/rtp", { rtp: Number(partnerRtp.value) }); hap.coin(); toast("Шансы сохранены"); } catch (er) { toast(moneyErr(er)); }
    });
  }
  $("#partnerBtn").addEventListener("click", () => openSheet(partnerSheet));

  async function openWithdraw(focus) {
    if (DEMO) { wdFocus = focus == null ? null : focus; paintDemoWithdraw(); return openSheet($("#withdrawSheet")); }
    wdFocus = focus == null ? null : focus;
    wagerNote();
    const c = nftCfg();
    if (!c || !c.withdraw || !App.api) {        // вывод ещё не подключён: надпись из админки
      $("#wdBox").innerHTML = "";
      $("#wdBtn").hidden = false;
      $("#wdBtn").textContent = (App.live && App.live.withdraw_note) || "Вывод подарков скоро";
      openSheet($("#withdrawSheet"));
      return;
    }
    $("#wdBtn").hidden = true;
    if (sheetEl !== $("#withdrawSheet")) { $("#wdBox").innerHTML = `<p class="wd-empty">Загрузка…</p>`; openSheet($("#withdrawSheet")); }
    try { paintWithdraw(await App.api("GET", "/api/nft/mine")); }
    catch { $("#wdBox").innerHTML = `<p class="wd-empty">Нет связи с сервером, попробуйте ещё раз</p>`; }
  }
  function paintWithdraw(r) {
    const acc = "@" + (r.account || "waynedeveloper"), can = new Map((r.items || []).map((x) => [x.uid, x]));
    const ready = state.inv.filter((it) => !it.stake && can.has(it.uid) && byId[it.id]).sort((a, b) => byId[b.id].price - byId[a.id].price);
    const focus = wdFocus != null ? state.inv.find((it) => it.uid === wdFocus && byId[it.id]) : null;
    let html = "";
    if (focus && !can.has(focus.uid)) {
      const s = byId[focus.id];
      html += `<div class="wd-miss">${tile(s, "sm")}<p><b>${esc(s.gift)} нет в наличии</b>Можно продать за звёзды или поставить в игре.</p></div>`;
    }
    if (r.deposit_left) html += `<p class="wd-wager">Вывод выигрышей откроется после пополнения на ${STAR} <b>${fmt(r.deposit_left)}</b></p>`;
    html += `<ol class="wd-steps"><li><span>Напишите <b>${esc(acc)}</b> любое сообщение. Без переписки Telegram не даст передать подарок</span></li><li><span>Нажмите «Вывести». Подарок придёт в Telegram</span></li></ol>
      <button class="cta inline ghost" data-wd-chat>Написать ${esc(acc)}</button>`;
    const list = focus && can.has(focus.uid) ? [focus, ...ready.filter((it) => it.uid !== focus.uid)] : ready;
    html += list.length
      ? `<div class="wd-list">${list.map((it) => { const x = can.get(it.uid), s = byId[it.id];
          return `<div class="wd-item">${tile(s, "sm")}<button class="mini-btn" data-wd="${it.uid}" data-fee="${x.fee || 0}" ${x.at ? "disabled" : ""}>${x.at ? "с " + new Date(x.at * 1000).toLocaleDateString("ru-RU", { day: "numeric", month: "short" }) : "Вывести"}</button><span class="wd-fee">${x.fee ? `комиссия ${it.own ? "" : "до "}${STAR} ${fmt(x.fee)}` : "без комиссии"}</span></div>`; }).join("")}</div>`
      : `<p class="wd-empty">Нет подарков для вывода</p>`;
    $("#wdBox").innerHTML = html;
  }
  $("#wdBox").addEventListener("click", async (e) => {
    if (e.target.closest("[data-wd-chat]")) return openTgLink("https://t.me/" + nftAcc().slice(1));
    const b = e.target.closest("[data-wd]");
    if (!b || b.disabled) return;
    const uid = Number(b.dataset.wd), fee = Number(b.dataset.fee) || 0, it = state.inv.find((x) => x.uid === uid), s = it && byId[it.id];
    if (!s) return;
    if (!(await ask(`Вывести ${s.gift} в Telegram?${it.own ? "" : " Модель будет случайной."}${fee ? ` Комиссия ${it.own ? "" : "до "}${fee} звёзд.` : ""}`))) return;
    b.disabled = true; b.textContent = "Отправляем…";
    try {
      const r = await App.api("POST", "/api/nft/withdraw", { uid, fee });
      if (r.state) applyServer(r.state);
      hap.win();
      toast(r.checking ? "Проверяем отправку, это займёт до минуты" : r.model ? `${r.title || s.gift} отправлен. Модель: ${r.model}` : `${r.title || s.gift} отправлен`);
      wdFocus = null;
      openWithdraw();
    } catch (er) {
      b.disabled = false; b.textContent = "Вывести";
      const t = (er && er.message) || "";
      toast(t === "write first" ? `Сначала напишите ${nftAcc()}`
        : t === "wager" ? "Сначала отыграйте бонус"
        : t.startsWith("deposit:") ? `Вывод откроется после пополнения на ${fmt(Number(t.slice(8)))} звёзд`
        : t === "not in stock" || t === "gift not yours" ? "Подарка уже нет в наличии"
        : t.startsWith("later:") ? "Подарок пока нельзя передать, попробуйте позже"
        : t === "not enough stars" ? "Не хватает звёзд на комиссию"
        : t === "withdraw off" || t === "fee right" || t === "no stars" ? "Вывод временно недоступен"
        : t.startsWith("telegram:") ? "Telegram не дал передать подарок: " + t.slice(9).trim()
        : er && er.status === 429 ? "Слишком часто, подождите минуту" : "Не получилось вывести, попробуйте ещё раз");
      if (t === "not in stock" || t === "gift not yours") openWithdraw();
    }
  });
  $("#withdrawBtn").addEventListener("click", () => openWithdraw());

  // ---------- карточка подарка ----------
  const giftSheet = $("#giftSheet");
  let cardAnim = null;
  function openGift(s, uid) {
    const art = $("#gcArt");
    $("#gcTitle").textContent = s.gift;
    art.innerHTML = `<span class="anim"></span>${pic(s, true, true)}`;
    $("#gcName").textContent = s.gift;
    const it = uid == null ? null : state.inv.find((x) => x.uid === uid);
    $("#gcTable").innerHTML = `<div class="row"><span>Цена</span><b class="gc-price">${STAR} ${fmt(s.price)}</b></div>` +
      `<div class="row"><span>Модель</span><b class="gc-price">${it && it.own ? "Ваша, с пополнения" : "Случайная"}</b></div>`;
    const sell = $("#gcSell"), out = $("#gcWithdraw");
    sell.hidden = out.hidden = uid == null || locked(uid);
    if (App.giftActions) App.giftActions(s, uid);
    sell.onclick = async () => {
      if (s.price >= 10000 && !confirm(`Продать ${s.gift} за ${fmt(s.price)} звёзд?`)) return;
      closeSheet(); sold(sellUids([uid]));
    };
    // вывод подарка в Telegram через бизнес-аккаунт (если не подключён, окно покажет надпись из админки)
    out.onclick = () => { closeSheet(); setTimeout(() => openWithdraw(uid), 320); };
    if (cardAnim) { try { cardAnim.destroy(); } catch {} cardAnim = null; }
    openSheet(giftSheet);
    if (!REDUCED && window.lottie) {
      fetch(s.anim).then((r) => (r.ok ? r.json() : Promise.reject())).then((data) => {
        if (sheetEl !== giftSheet) return;
        cardAnim = window.lottie.loadAnimation({ container: $(".anim", art), renderer: "svg", loop: true, autoplay: true, animationData: data });
        cardAnim.addEventListener("DOMLoaded", () => art.classList.add("playing"));
      }).catch(() => {});
    }
    art.classList.remove("playing");
  }
  giftSheet.addEventListener("click", (e) => { if (e.target.closest("[data-close]") && cardAnim) { try { cardAnim.destroy(); } catch {} cardAnim = null; } });
  // долгое нажатие на плитку открывает карточку
  let pressT = null;
  document.addEventListener("pointerdown", (e) => {
    const g = e.target.closest(".gift"); if (!g) return;
    App.pressed = false;
    pressT = setTimeout(() => {
      const it = g.dataset.uid ? state.inv.find((x) => x.uid === Number(g.dataset.uid)) : null;
      const s = it ? byId[it.id] : byId[g.dataset.id];
      if (!s) return;
      App.pressed = true; hap.hit();
      openGift(s, it ? it.uid : null);
    }, 480);
  });
  ["pointerup", "pointercancel", "pointermove", "scroll"].forEach((ev) =>
    document.addEventListener(ev, (e) => { if (ev !== "pointermove" || Math.abs(e.movementX) + Math.abs(e.movementY) > 6) clearTimeout(pressT); }, true));
  document.addEventListener("click", () => setTimeout(() => (App.pressed = false), 0), true);

  // ---------- главная кнопка ----------
  const cta = $("#cta"), cta2 = $("#cta2"), ctaBar = $("#ctaBar");
  let ctaFn = null, cta2Fn = null;
  function setCta(main, second) {
    // после раунда ставка пуста: предлагаем повторить прошлую одним нажатием
    const lb = state.lastBet;
    if (!second && main.disabled && !App.busy && lb && lb.mode === App.modeName && lb.stars <= state.balance && !stakeValue()
      && ["classic", "streak", "crash", "arena"].includes(App.modeName)) {
      second = { html: `Повторить ${STAR}${fmtS(lb.stars)}`, fn: () => {
        if (App.busy) return;
        stake.stars = Math.min(lb.stars, state.balance); balInput.value = stake.stars; hap.select();
        renderStake();                                      // режим обновит главную кнопку
        if (!cta.disabled && ctaFn) ctaFn(); else if (App.modeName === "classic") toast("Ставка поставлена, выберите подарок-цель");
      } };
    }
    cta.innerHTML = main.html; cta.disabled = !!main.disabled; ctaFn = main.fn || null;
    cta2.hidden = !second;
    if (second) { cta2.innerHTML = second.html; cta2.disabled = !!second.disabled; cta2Fn = second.fn || null; }
  }
  cta.addEventListener("click", () => { if (!cta.disabled && ctaFn) ctaFn(); });
  cta2.addEventListener("click", () => { if (!cta2.disabled && cta2Fn) cta2Fn(); });

  // ---------- вкладки и режимы ----------
  const modes = {};
  let tab = "pageUp";
  // онлайн-режимы (Краш, Арена) опрашивают сервер и рисуют, только пока их видно
  const ONLINE = ["crash", "arena"];
  function pauseMode() { if (App.mode && ONLINE.includes(App.modeName) && App.mode.leave && !App.busy) { App.mode.leave(); App.modePaused = true; } }
  function resumeMode() { if (App.modePaused && App.mode && App.mode.enter) { App.modePaused = false; App.mode.enter(); } }
  document.addEventListener("visibilitychange", () => { if (document.hidden) pauseMode(); else if (tab === "pageUp") resumeMode(); });
  function showTab(id) {
    if (tab === "pageUp" && id !== "pageUp") pauseMode();
    tab = id;
    if (id === "pageUp") resumeMode();
    all(".tab").forEach((button) => {
      const current = button.dataset.tab === id;
      button.classList.toggle("on", current);
      if (current) {
        button.setAttribute("aria-current", "page");
        playDuck($(".duck", button), false);
      } else {
        button.removeAttribute("aria-current");
      }
    });
    all(".page").forEach((p) => { const on = p.id === id; p.hidden = !on; p.classList.toggle("on", on); });
    ctaBar.hidden = id !== "pageUp";
    if (id === "pageTasks") renderTasks();
    if (id === "pageProfile") renderProfile();
    if (App.onTab) App.onTab(id);
    window.scrollTo(0, 0); syncDucks();
    moveDrop();
  }
  // Капля под вкладкой, как в панели iPhone: под пальцем раздувается, тянется за ним, на лету вытягивается и мягко садится.
  // Всё считает пружина и меняет только transform, поэтому на слабых телефонах тоже плавно.
  const bar = $("#tabs"), drop = $("#tabDrop"), tabBtns = [...all(".tab", bar)];
  const spring = { x: 0, vx: 0, s: 0, vs: 0, w: 0, press: 0, raf: 0, last: 0, drag: null };
  const tabAt = (x) => tabBtns.reduce((a, b) => (Math.abs(b.offsetLeft + b.offsetWidth / 2 - x) < Math.abs(a.offsetLeft + a.offsetWidth / 2 - x) ? b : a));
  const dropGoal = () => {
    if (spring.drag != null) return spring.drag;
    const b = $(".tab.on", bar); return b ? b.offsetLeft : 0;
  };
  function drawDrop() {
    const v = Math.min(1, Math.abs(spring.vx) / 1900), sx = 1 + spring.s * .1 + v * .26, sy = 1 + spring.s * .16 - v * .2;
    drop.style.transform = `translate3d(${spring.x.toFixed(2)}px,0,0) scale(${sx.toFixed(4)},${sy.toFixed(4)})`;
  }
  function stepDrop(now) {
    let dt = Math.min(.04, (now - spring.last) / 1000 || .016); spring.last = now;
    const goal = dropGoal(), k = spring.drag != null ? 620 : 300, c = spring.drag != null ? 42 : 24;
    for (; dt > 0; dt -= .004) {                       // мелкие шаги: пружина одинаковая на 60 и 120 Гц
      const h = Math.min(dt, .004);
      spring.vx += (k * (goal - spring.x) - c * spring.vx) * h; spring.x += spring.vx * h;
      spring.vs += (420 * (spring.press - spring.s) - 21 * spring.vs) * h; spring.s += spring.vs * h;
    }
    const rest = Math.abs(goal - spring.x) < .2 && Math.abs(spring.vx) < 4 && Math.abs(spring.press - spring.s) < .004 && Math.abs(spring.vs) < .04;
    if (rest) { spring.x = goal; spring.vx = 0; spring.s = spring.press; spring.vs = 0; }
    drawDrop();
    spring.raf = rest ? 0 : requestAnimationFrame(stepDrop);
  }
  function moveDrop(jump) {
    const w = tabBtns[0].offsetWidth;
    if (!w) return;
    if (w !== spring.w) { spring.w = w; drop.style.width = w + "px"; jump = true; }     // первый показ и поворот экрана: без полёта
    drop.classList.add("ready");
    if (jump || REDUCED) { spring.x = dropGoal(); spring.vx = 0; if (REDUCED) spring.s = 0; return drawDrop(); }
    if (!spring.raf) { spring.last = performance.now(); spring.raf = requestAnimationFrame(stepDrop); }
  }
  addEventListener("resize", () => moveDrop(true));
  setTimeout(() => moveDrop(true), 0);
  const pickTab = (b) => { if (!b || App.busy || b.dataset.tab === tab) return; hap.select(); showTab(b.dataset.tab); };
  let grab = null, skipClick = 0;
  bar.addEventListener("pointerdown", (e) => {
    const b = e.target.closest("[data-tab]"); if (!b || App.busy || !e.isPrimary || e.button > 0) return;
    const left = bar.getBoundingClientRect().left + bar.clientLeft;
    grab = { id: e.pointerId, x: e.clientX, left, moved: false, over: b };
    try { bar.setPointerCapture(e.pointerId); } catch {}
    spring.press = 1; spring.drag = b.offsetLeft; moveDrop();
  });
  bar.addEventListener("pointermove", (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    if (!grab.moved && Math.abs(e.clientX - grab.x) < 6) return;
    grab.moved = true;
    const first = tabBtns[0].offsetLeft, end = tabBtns[tabBtns.length - 1].offsetLeft, x = e.clientX - grab.left;
    spring.drag = Math.max(first, Math.min(end, x - spring.w / 2));
    const b = tabAt(x); if (b !== grab.over) { grab.over = b; hap.select(); }
    moveDrop();
  });
  const letGo = (e, ok) => {
    if (!grab || e.pointerId !== grab.id) return;
    const b = grab.over; grab = null;
    spring.press = 0; spring.drag = null; skipClick = performance.now();
    if (ok) pickTab(b);
    moveDrop();
  };
  bar.addEventListener("pointerup", (e) => letGo(e, true));
  bar.addEventListener("pointercancel", (e) => letGo(e, false));
  // клавиатура и экранный диктор присылают только click
  bar.addEventListener("click", (e) => { if (performance.now() - skipClick > 400) pickTab(e.target.closest("[data-tab]")); });
  // бесплатное яйцо доступно сегодня (считает режим «Яйцо»)
  function freeEggReady() { try { return !!(modes.egg && modes.egg.freeReady && modes.egg.freeReady()); } catch { return false; } }
  function markEgg() { const b = $('#modes [data-mode="egg"]'); if (b) b.classList.toggle("free", freeEggReady()); }
  // правила режима: показываем сверху, пока игрок не сыграл в этом режиме хотя бы раз
  function ruleText(name) {
    const pc = (x) => Math.max(0, Math.round(x * 100)) + "%";
    if (name === "classic") return "Выберите подарок дороже ставки. Зелёная зона — выигрыш, мимо — ставка сгорает. Утка удваивает приз.";
    if (name === "streak") return "Каждая победа удваивает приз, до ×1024. Круг крутится до первого промаха.";
    if (name === "contract") {
      const mo = modes.contract && modes.contract.multOf; let lo = 0, hi = 1;
      if (mo) for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (mo(mid) < 1) lo = mid; else hi = mid; }
      return `Обменяйте 3–10 подарков на один. Приз от ×0,3 до ×3 от их цены.${mo ? ` Шанс выйти в плюс ${pc(1 - hi)}.` : ""}`;
    }
    if (name === "arena") return `Чем больше ставка, тем больше ваша территория. Где остановится мяч, тот игрок забирает банк. Комиссия ${pc(1 - rtp("arena"))}.`;
    if (name === "crash") return `Заберите выигрыш до взрыва. ${pc(Math.max(0, 1 - rtp("crash") / 1.01))} раундов взрываются сразу на ×1,00.`;
    if (name === "egg") return "Одно яйцо в день бесплатно. В платных можно выбить дорогой подарок.";
    return "";
  }
  function openWelcome() {
    state.welcomed = 1; save();
    $("#wlGo").textContent = freeEggReady() ? "Разбить бесплатное яйцо" : state.balance > 0 ? "Играть" : "Пополнить баланс";
    openSheet($("#welcomeSheet"));
  }
  function showHint(name) {
    const box = $("#modeHint"), t = ruleText(name);
    state.played = state.played || {};
    box.hidden = !t || !!state.played[name];
    if (!box.hidden) $("#modeHintText").textContent = t;
  }
  $("#modeHintX").addEventListener("click", () => { state.played = state.played || {}; state.played[App.modeName] = 1; save(); $("#modeHint").hidden = true; });
  function showMode(name) {
    if (App.mode && App.mode.leave) App.mode.leave();
    App.mode = modes[name]; App.modeName = name;
    all("#modes [data-mode]").forEach((button) => {
      const selected = button.dataset.mode === name;
      button.classList.toggle("on", selected);
      button.setAttribute("aria-pressed", String(selected));
      if (selected) {
        playDuck($(".duck", button), false);
        button.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
      }
    });
    all(".mode").forEach((m) => (m.hidden = m.id !== "mode-" + name));
    state.lastMode = name; save();
    showHint(name); markEgg();
    renderStake();
    if (App.mode.enter) App.mode.enter();
    syncDucks();
  }
  $("#modes").addEventListener("click", (e) => {
    const b = e.target.closest("[data-mode]"); if (!b || App.busy || b.dataset.mode === App.modeName) return;
    hap.select(); showMode(b.dataset.mode);
  });

  // ---------- задания ----------
  // Награды начисляются в браузере. В рабочем сервисе выполнение проверяет сервер.
  const today = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);   // день по Москве, как на сервере
  const TASKS = [
    { id: "daily", duck: "calendar", title: "Ежедневный вход", reward: 5, goal: 1, get: () => 1, daily: true },
    { id: "first", duck: "like", title: "Сыграть 1 раз", reward: 10, goal: 1, get: () => state.stats.spins },
    { id: "spins10", duck: "game", title: "Сыграть 10 раз", reward: 20, goal: 10, get: () => state.stats.spins },
    { id: "wins3", duck: "cool", title: "Выиграть 3 раза", reward: 20, goal: 3, get: () => state.stats.wins },
    { id: "low", duck: "mind", title: "Выиграть апгрейд с шансом ниже 25%", reward: 30, goal: 1, get: () => state.stats.lowWins },
    { id: "streak3", duck: "fire", title: "Страйк ×3 в апгрейде", reward: 40, goal: 3, get: () => state.stats.bestStreak },
    { id: "crash3", duck: "rocket", title: "Забрать краш на ×3", reward: 30, goal: 1, get: () => (state.stats.bestCrash >= 3 ? 1 : 0) },
    { id: "contract", duck: "wizard", title: "Сыграть в контракт", reward: 20, goal: 1, get: () => state.stats.contracts },
    { id: "arena", duck: "ball", title: "Победить на арене", reward: 30, goal: 1, get: () => state.stats.arenaWins },
    { id: "eggs3", duck: "hatch", title: "Разбить 3 яйца", reward: 10, goal: 3, get: () => state.stats.eggs || 0 },
    { id: "inv3", duck: "gift", title: "Собрать 3 подарка", reward: 20, goal: 3, get: () => state.inv.length },
    { id: "spins50", duck: "muscle", title: "Сыграть 50 раз", reward: 60, goal: 50, get: () => state.stats.spins },
    { id: "friend", duck: "hug", title: "Пригласить друга", reward: REF_BONUS, goal: 1, get: () => state.refs || 0 },
  ];
  // сколько даёт задание, решает сервер
  const rewardOf = (t) => (t.custom ? t.reward : t.id === "friend" ? (App.live && App.live.ref_bonus) ?? t.reward : ((App.live && App.live.task_rewards) || {})[t.id] ?? t.reward);
  const taskDone = (t) => (t.daily ? state.claimed[t.id] === today() : !!state.claimed[t.id]);
  // задания из админки: подписка на канал или чат, переход по ссылке. Выполнение проверяет сервер.
  const customTasks = () => ((App.live && App.live.tasks) || []).map((c) => ({ id: "c" + c.id, sid: c.id, custom: c.kind, target: c.target, duck: c.kind === "sub" ? "phone" : "link",
    title: c.title, reward: c.reward, goal: 1, get: () => (state.opened && state.opened["c" + c.id] ? 1 : 0), serverDone: c.done }));
  function renderTasks() {
    let ready = 0;
    const rows = [...customTasks(), ...TASKS].map((t) => {
      const done = taskDone(t), cur = Math.min(t.goal, t.get()), can = !done && cur >= t.goal;
      if (can) ready++;
      return { t, done, cur, can };
    }).sort((a, b) => (b.can - a.can) || (a.done - b.done));
    $("#taskDot").hidden = !ready;
    if (tab !== "pageTasks") return;
    const wg = App.live && App.live.bonus_wager, sub = $("#taskSub");
    if (sub) sub.textContent = wg ? `Звёзды за выполнение. Перед выводом их надо отыграть ×${wg}` : "Звёзды за выполнение";
    $("#taskList").innerHTML = rows.map(({ t, done, cur, can }) => `
      <div class="task ${done ? "done" : ""}">
        <span class="duck lg" data-duck="${t.duck}"></span>
        <div class="t-main">
          <span class="t-title">${esc(t.title)}</span>
          <span class="t-sub">+${fmt(rewardOf(t))} ${STAR}${t.goal > 1 && !done ? ` <span>${cur} из ${t.goal}</span>` : ""}</span>
          ${t.goal > 1 && !done ? `<span class="t-bar"><i style="width:${(cur / t.goal) * 100}%"></i></span>` : ""}
        </div>
        ${t.custom ? `<button class="mini-btn" data-task="${t.id}" ${done ? "disabled" : ""}>${done ? "Получено" : can ? "Проверить" : t.custom === "sub" ? "Подписаться" : "Открыть"}</button>`
          : `<button class="mini-btn" data-task="${t.id}" ${can ? "" : "disabled"}>${done ? (t.daily ? "Завтра" : "Получено") : can ? "Забрать" : "В процессе"}</button>`}
      </div>`).join("");
    initDucks($("#taskList"));
  }
  $("#taskList").addEventListener("click", (e) => {
    const row = e.target.closest(".task"); if (row) playDuck($(".duck", row), false);
    const b = e.target.closest("[data-task]"); if (!b || b.disabled) return;
    const ct = customTasks().find((x) => x.id === b.dataset.task);
    if (ct) {
      if (taskDone(ct)) return;
      if (!ct.get()) {          // сначала открыть канал или ссылку, потом проверить
        const url = ct.custom === "sub" ? (ct.target.startsWith("@") ? `https://t.me/${ct.target.slice(1)}` : ct.target) : ct.target;
        state.opened = state.opened || {}; state.opened[ct.id] = 1; save();
        try { if (inTg && /^https:\/\/t\.me\//.test(url)) tg.openTelegramLink(url); else if (inTg) tg.openLink(url); else window.open(url, "_blank"); } catch {}
        return setTimeout(renderTasks, 600);
      }
      if (!App.checkTask) return toast("Нет связи с сервером");
      b.disabled = true;
      App.checkTask(ct.sid).then((reward) => {
        state.claimed[ct.id] = true; save();
        hap.coin(); renderBalance(true); renderTasks(); renderStake(); toast(`+${fmt(reward)} звёзд`);
      }, (msg) => { b.disabled = false; toast(msg); });
      return;
    }
    const t = TASKS.find((x) => x.id === b.dataset.task);
    if (!t || taskDone(t) || t.get() < t.goal) return;
    b.disabled = true;
    money("/api/w/task", { id: t.id }).then((r) => {
      applyServer(r.state); hap.coin(); hap.result(true); renderBalance(true);
      toast(`+${fmt(r.reward)} звёзд`);
    }, (e) => { b.disabled = false; toast(e.status === 412 ? "Задание не выполнено" : e.status === 409 ? "Награда уже получена" : moneyErr(e)); });
  });

  // ---------- друзья ----------
  // Ссылка ведёт в чат с ботом. Бот видит, кто кого пригласил, и присылает пригласившему кнопку с бонусом.
  function initFriends() {
    const link = BOT_USERNAME && user ? `https://t.me/${BOT_USERNAME}?start=ref_${user.id}` : "";
    $("#refTerms").textContent = `${(App.live && App.live.ref_bonus) ?? REF_BONUS} звёзд за друга после первой игры или пополнения`;
    $("#refLink").textContent = link || "Ссылка доступна в Telegram";
    $("#refCopy").disabled = $("#refShare").disabled = !link;
    $("#refCopy").addEventListener("click", () => {
      navigator.clipboard && navigator.clipboard.writeText(link).then(() => toast("Ссылка скопирована"), () => toast("Не получилось скопировать"));
    });
    $("#refShare").addEventListener("click", () => {
      if (App.shareRef && App.shareRef()) return;   // анимированный баннер через бота
      const url = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent("DuckChance — игры на NFT-подарки Telegram")}`;
      if (inTg) try { return tg.openTelegramLink(url); } catch {}
      window.open(url, "_blank");
    });
    renderFriends();
  }
  function renderFriends() {
    $("#refCount").textContent = state.refs || 0;
    $("#refEarned").textContent = fmt(state.refEarned || 0);
  }

  // ---------- коды ----------
  // Старые подписанные коды (P-… и R-…) больше не принимаются: ключ подписи был виден в коде сайта,
  // и коды можно было подделать. Промокоды проверяет сервер, бонус за друга начисляет бот выдачей.
  const makeCode = () => "";
  function redeemCode(raw, quiet) {
    if (!quiet) { toast("Код больше не действует"); hap.lose(); }
    return false;
  }
  // бот открывает приложение со ссылкой вида ?code=... или ?ref=...
  function readLaunch() {
    const q = new URLSearchParams(location.search);
    const ref = q.get("ref");
    if (ref && !state.referrer && !(user && String(user.id) === ref)) { state.referrer = ref; save(); }
    // кнопки бота открывают нужный раздел: ?open=egg или ?open=chats
    const open = q.get("open");
    if (open === "egg" && modes.egg) setTimeout(() => showMode("egg"), 300);
    if (open === "chats") setTimeout(() => showTab("pageChats"), 300);
    if (open === "profile") setTimeout(() => showTab("pageProfile"), 300);
  }

  // ---------- награды с сервера: промокоды и выдачи админа ----------
  // wager: во сколько раз нужно прокрутить сумму награды, прежде чем выводить подарки
  function applyReward(r, from) {
    if (r && r.state) {                        // выдача уже зачислена на сервере
      applyServer(r.state);
      const res = r.result || {};
      if (r.kind === "win") {
        const g = res.gift && byId[res.gift];
        hap.coin(); renderBalance(true);
        return showPrize({ gift: g || null, uid: res.uid, stars: res.stars || 0, sub: r.note || "" });
      }
      if (r.kind === "pay") (state.deposits = state.deposits || []).push({ n: r.amount, t: Date.now() });
      if (r.kind === "add" && /^За приглашённого друга/.test(r.note || "")) { state.refs = (state.refs || 0) + 1; state.refEarned = (state.refEarned || 0) + r.amount; renderFriends(); }
      save(); hap.coin(); renderBalance(true);
      const text = r.kind === "gift" && byId[r.gift] ? `${byId[r.gift].gift}` : r.kind === "set" ? `баланс ${fmt(r.amount)} звёзд` : `${r.amount >= 0 ? "+" : ""}${fmt(r.amount)} звёзд`;
      return toast(`${from}: ${text}${r.wager > 0 ? `, отыгрыш ×${r.wager}` : ""}`);
    }
    let value = 0, text = "";
    if (r.kind === "win") {               // выигрыш в онлайн-игре: подарок по сумме и сдача звёздами
      const res = payout(r.amount);
      state.stats.wins++; state.stats.best = Math.max(state.stats.best, res.value); save();
      hap.coin(); renderBalance(true); renderStake(); renderProfile(); renderTasks();
      showPrize({ gift: res.gift, uid: res.uid, stars: res.stars, sub: r.note || "" });
      return res;
    }
    if (r.kind === "pay") { (state.deposits = state.deposits || []).push({ n: r.amount, t: Date.now() }); r = { ...r, kind: "add" }; }
    if (r.kind === "add" && /^За приглашённого друга/.test(r.note || "")) { state.refs = (state.refs || 0) + 1; state.refEarned = (state.refEarned || 0) + r.amount; r = { ...r, kind: "add" }; renderFriends(); }
    if (r.kind === "stars" || r.kind === "add") { state.balance = Math.max(0, state.balance + r.amount); value = Math.abs(r.amount); text = `${r.amount >= 0 ? "+" : ""}${fmt(r.amount)} звёзд`; }
    else if (r.kind === "set") { value = Math.max(0, r.amount - state.balance); state.balance = Math.max(0, r.amount); text = `Баланс: ${fmt(r.amount)} звёзд`; }
    else if ((r.kind === "gift") && byId[r.gift]) { grant(byId[r.gift]); value = byId[r.gift].price; text = `${byId[r.gift].gift}`; }
    else return;
    if (r.wager > 0 && value > 0) {
      state.wager = state.wager || { need: 0, done: 0 };
      state.wager.need += value * r.wager;
    }
    save(); hap.coin(); renderBalance(true); renderStake(); renderProfile(); renderTasks();
    toast(`${from}: ${text}${r.wager > 0 ? `, отыгрыш ×${r.wager}` : ""}`);
  }

  // ---------- профиль ----------
  function initProfile() {
    const name = user ? [user.first_name, user.last_name].filter(Boolean).join(" ") : "Гость";
    all("[data-name]").forEach((n) => (n.textContent = name));
    $("#barMe").addEventListener("click", () => { if (!App.busy) { hap.select(); showTab("pageProfile"); } });
    all("[data-ava]").forEach((a) => {
      a.textContent = name.trim().charAt(0).toUpperCase();
      if (user && user.photo_url) { a.style.backgroundImage = `url("${user.photo_url}")`; a.textContent = ""; }
    });
    $("#meHandle").textContent = user ? (user.username ? "@" + user.username : "ID " + user.id) : "Войдите через Telegram";
    const hapSw = $("#hapSw"), soundSw = $("#soundSw");
    soundSw.checked = state.sound !== false;
    soundSw.addEventListener("change", () => { state.sound = soundSw.checked; save(); snd("toggle", 0.4); });
    hapSw.checked = state.haptics !== false;
    hapSw.addEventListener("change", () => { state.haptics = hapSw.checked; save(); hap.hit(); });
    $("#profGrid").addEventListener("click", (e) => {
      const c = e.target.closest("[data-uid]"); if (!c || App.pressed) return;
      const it = state.inv.find((x) => x.uid === Number(c.dataset.uid));
      if (it) openGift(byId[it.id], it.uid);
    });
  }
  function renderProfile() {
    if (tab !== "pageProfile") return;
    const gifts = [...state.inv].sort((a, b) => byId[b.id].price - byId[a.id].price);
    const total = gifts.reduce((a, it) => a + byId[it.id].price, 0);
    paintBanner();
    if (App.onProfile) App.onProfile();
    $("#profCount").innerHTML = gifts.length ? `${gifts.length} · ${STAR} ${fmtS(total)}` : "";
    $("#profGrid").innerHTML = gifts.length
      ? gifts.map((it) => invTile(it)).join("")
      : `<div class="empty">Подарков пока нет</div>`;
  }

  // ---------- подарок рядом с именем: самый дорогой из своих. Цвета нейтральные, фонов и узоров у подарков нет ----------
  const LOOK = { c1: "#2a2a2e", c2: "#121214", cp: "#3a3a40", sym: null };
  const owned = (id) => state.inv.some((x) => x.id === id);
  function bannerLook() {
    const top = [...state.inv].sort((a, b) => byId[b.id].price - byId[a.id].price)[0];
    return { ...LOOK, gift: top && byId[top.id] ? top.id : null };
  }
  function paintBanner() {
    const b = bannerLook(), g = b.gift && owned(b.gift) ? byId[b.gift] : null, ic = $("#pfGift");
    if (App.onLook) App.onLook(b);
    ic.hidden = !g;
    if (g) { ic.src = g.img; ic.alt = g.gift; }
  }

  // ---------- промокод ----------
  function initPromo() {

    $("#promoInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#promoGo").click(); });
    $("#promoGo").addEventListener("click", () => {
      const v = $("#promoInput").value.trim();
      const done = () => { $("#promoInput").value = ""; $("#promoInput").blur(); };
      if (!v) return toast("Введите промокод");
      if (!App.redeemPromo) return toast("Промокоды доступны в Telegram");
      App.redeemPromo(v).then(done, (msg) => { toast(msg); hap.lose(); });
    });
  }

  // ---------- админ-панель ----------
  // Видна только админу. Сервера нет, поэтому панель меняет данные на этом устройстве,
  // а другим игрокам звёзды выдаются промокодом.
  const isAdmin = !!(user && user.id === ADMIN_ID) || ["127.0.0.1", "localhost"].includes(location.hostname);
  function initAdmin() {
    const row = $("#adminBtn");
    row.hidden = !isAdmin;
    if (!isAdmin) {
      row.addEventListener("click", () => { if (App.isAdmin === true && App.openAdmin) App.openAdmin(); });
      return;
    }
    const num = (id) => Math.floor(Number($(id).value) || 0);
    const info = () => {
      const dep = (state.deposits || []).reduce((a, d) => a + d.n, 0);
      $("#admInfo").innerHTML = `Баланс ${STAR} ${fmt(state.balance)} · подарков ${state.inv.length} · игр ${state.stats.spins} · пополнено ${STAR} ${fmt(dep)}`;
    };
    row.addEventListener("click", () => { if (App.openAdmin) return App.openAdmin(); info(); $("#admGift").innerHTML = (Cat ? Cat.search({ dir: -1, limit: 150 }).items : []).map((g) => `<option value="${g.id}">${g.gift} · ${fmtS(g.price)}</option>`).join(""); openSheet($("#adminSheet")); });
    $("#admGive").addEventListener("click", () => {
      const n = num("#admStars"); if (!n) return toast("Введите сумму");
      state.balance = Math.max(0, state.balance + n); save(); hap.coin(); renderBalance(true); renderStake(); info();
      toast(`${n > 0 ? "+" : ""}${fmt(n)} звёзд`);
    });
    $("#admGrant").addEventListener("click", () => {
      const g = byId[$("#admGift").value]; if (!g) return;
      grant(g); hap.coin(); renderStake(); renderProfile(); renderTasks(); info();
      toast(`Выдан ${g.gift}`);
    });
    $("#admCode").addEventListener("click", () => {
      toast("Промокоды создаются в админке: Профиль → Админка → Промокоды");
    });
    $("#admReset").addEventListener("click", () => {
      if (!confirm("Сбросить баланс, подарки и историю на этом устройстве?")) return;
      const keep = { fair: state.fair, sound: state.sound, haptics: state.haptics, codes: state.codes };
      state = Object.assign(freshState(), keep);
      state.stats = { spins: 0, wins: 0, best: 0, wagered: 0, lowWins: 0, bestStreak: 0, bestCrash: 0, arenaWins: 0, contracts: 0 };
      state.claimed = {}; stake.uids.clear(); stake.stars = 0;
      save(); location.reload();
    });
  }

  // ---------- клавиатура ----------
  document.addEventListener("keydown", (e) => {
    const t = e.target;
    if (e.key === "Escape") return closeSheet();
    if ((e.key === "Enter" || e.key === " ") && t.matches && t.matches(".gift")) { e.preventDefault(); return t.click(); }
    if (e.code === "Space" && !sheetEl && tab === "pageUp" && result.hidden && !(t.closest && t.closest("input, select, textarea, button, [role=button]"))) { e.preventDefault(); cta.click(); }
  });

  // ---------- запуск ----------
  function start() {
    initDucks(); initProfile(); initFriends(); initPromo(); initAdmin(); readLaunch();
    markEgg();
    // первый запуск: коротко объясняем, что это, и ведём к бесплатному яйцу
    $("#howBtn").addEventListener("click", () => openWelcome());
    $("#wlGo").addEventListener("click", () => {
      closeSheet();
      setTimeout(() => {
        if (freeEggReady()) { showTab("pageUp"); showMode("egg"); }
        else if (state.balance <= 0) openSheet($("#depositSheet"));
      }, 320);
    });
    if (!state.welcomed && !state.stats.spins && !state.history.length) setTimeout(() => { if (!App.busy && !sheetEl) openWelcome(); }, 1600);
    if (App.initSocial) App.initSocial();
    all("[data-balance]").forEach((n) => (n.textContent = fmt(state.balance)));
    Object.values(modes).forEach((m) => m.init && m.init());
    renderFeed(); renderTasks();
    showMode(modes[state.lastMode] ? state.lastMode : "classic");
    const splash = $("#splash"), t0 = performance.now();
    playDuck($(".duck", splash), true);
    const hide = () => setTimeout(() => { splash.classList.add("done"); setTimeout(syncDucks, 400); }, Math.max(0, 1100 - (performance.now() - t0)));
    if (document.readyState === "complete") hide(); else addEventListener("load", hide);
    setTimeout(() => splash.classList.add("done"), 3500);
  }

  const App = window.App = {
    HOUSE, rtp, CFG, rangeMult, DEMO, setDemo,
    applyPrices(p) {                     // новые цены с сервера: пересортировать и перерисовать
      if (JSON.stringify(p || null) === shownFloors) return;
      setPrices(p);
      try { localStorage.setItem("dc_floors", JSON.stringify(p || null)); } catch {}
      renderStake(); renderProfile(); renderTasks();
      if (App.mode && App.mode.enter && !App.busy) App.mode.enter();
    }, Cat, byId, state: () => state, save, user, inTg,
    $, all, esc, safeUrl, STAR, fmt, fmtS, pct, xf, REDUCED, wait, tween,
    hap, snd, duckData, makeCode, redeemCode, setDuck, playDuck, syncDucks, initDucks, NY,
    pic, tile, chip, starChip, bestGift, payout, grant, sellUids,
    Fair, sha256, hex, enc, nextRound, Dial, confetti, PARTY, toast,
    openSheet, closeSheet, get sheet() { return sheetEl; },
    bindSheet: (el) => el.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => closeSheet())),
    stake, stakeValue, takeStake, stakeChips, renderStake, renderBalance,
    applyServer, stakeBody, spendLocal, moneyErr, money, mskDay,
    showPrize, showMiss, log, logShow, renderFeed, renderTasks, renderProfile, openGift, setCta,
    locked, invTile, bannerLook, tg, BOT_USERNAME, get tab() { return tab; }, applyReward, buyStars, live: null,
    registerMode(name, m) { modes[name] = m; }, get modes() { return modes; }, showMode, start,
    mode: null, modeName: "", busy: false, pressed: false,
  };
})();
