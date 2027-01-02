// Админка DuckChance: отдельное полноэкранное окно для админов.
// Обзор, игроки (баланс, подарки, бан, сообщение), промокоды, задания, рассылка, настройки шансов и функций.
// Все действия проверяет сервер (server/admin.py): кнопка видна только админам, но доступ даёт только их ID.
(() => {
  "use strict";
  const A = window.App, { $, all, STAR, fmt, byId, toast, hap } = A;
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const api = (m, p, b) => A.api(m, p, b);
  const fail = (e) => toast(e && e.status === 403 ? "Нет прав администратора" : e && e.status === 409 ? "Такой уже есть" : e && e.status === 400 ? "Проверьте поля" : "Ошибка сервера");
  const MODES = { classic: "Апгрейд", contract: "Контракт", arena: "Арена", crash: "Краш", egg: "Яйцо" };
  const DUCKS = { logo: "🦆", logo_hop: "🐤", logo_shine: "✨", hi: "👋", money: "🤑", fire: "🔥", party: "🥳", cool: "😎", strong: "💪", love: "🫶", think: "🤔", wow: "🍾", ok: "👌", point: "🫵", heart: "❤️" };
  const DUCK_IDS = { logo: "5463279992005766057", logo_hop: "5460872310649039083", logo_shine: "5460810802422393483", hi: "5258029913021119781", money: "5260436911478043287", fire: "5258044395650841388", party: "5260515582394005038", cool: "5260256767664747296", strong: "5260237109599431823", love: "5258183535411360332", think: "5260486002954237511", wow: "5260414358604771183", ok: "5260429575673902036", point: "5260324447759402046", heart: "5260634973894900408" };
  const factRtp = (u) => (u.wagered ? Math.round((u.won / u.wagered) * 1000) / 10 + "%" : "—");
  const ago = (ts) => { const s = Date.now() / 1000 - (ts || 0); return s < 120 ? "в сети" : s < 3600 ? `${Math.round(s / 60)} мин назад` : s < 86400 ? `${Math.round(s / 3600)} ч назад` : `${Math.round(s / 86400)} дн назад`; };
  // в списке все коллекции, поиск по названию
  const giftOptions = (q = "") => {
    q = q.trim().toLowerCase();
    const list = A.Cat.search({ q, dir: -1, limit: 150 }).items;
    return list.map((g) => `<option value="${g.id}">${esc(g.gift)} · ${fmt(g.price)} ⭐</option>`).join("") || `<option value="">Ничего не нашлось</option>`;
  };
  const giftPicker = (id) => `<input class="adm-gq" data-for="${id}" placeholder="Поиск подарка: Pepe, Black, Durov…"><select id="${id}">${giftOptions()}</select>`;

  let view = null, tab = "home", stackEl = null;
  // утки-стикеры на вкладках, в заголовках и плитках цифр (как в самом приложении)
  const TABS = [["home", "Обзор", "chart"], ["users", "Игроки", "user"], ["promos", "Промокоды", "star"], ["tasks", "Задания", "calendar"],
    ["bc", "Рассылка", "phone"], ["nft", "NFT", "presents"], ["pay", "Касса", "money"], ["team", "Команда", "hug"], ["settings", "Настройки", "wizard"]];
  // вкладки по правам: владельцу все, остальным то, что он открыл
  const TAB_RIGHT = { home: "any", users: "any", promos: "money", tasks: "content", bc: "content" };
  const can = (r) => r === "any" || (A.rights || []).includes(r);
  const RIGHTS = { players: ["Игроки", "бан, галочка, сообщения"], money: ["Деньги", "баланс, подарки, промокоды, партнёры"], content: ["Контент", "задания и рассылка"] };
  const duck = (name, cls = "", loop) => `<span class="duck ${cls}" data-duck="${name}"${loop ? " data-loop" : ""}></span>`;
  const H = (text, d) => `<h4 class="adm-h">${d ? duck(d, "sm") : ""}<span>${text}</span></h4>`;
  const NY = !!A.NY;                                       // новогоднее оформление (core.js: с декабря по февраль)

  function build() {
    view = document.createElement("section");
    view.className = "adm-view";
    view.hidden = true;
    view.innerHTML = `<header class="adm-head"><button class="adm-x" data-a="close"><svg viewBox="0 0 12 20"><path d="M10 2 2 10l8 8"/></svg>Назад</button><b class="adm-title">${duck(NY ? "santa" : "cool", "", true)}Админка</b><button class="adm-x" data-a="refresh">Обновить</button></header>
      <nav class="adm-tabs">${TABS.filter(([k]) => can(TAB_RIGHT[k] || "owner")).map(([k, v, d]) => `<button data-tab="${k}">${duck(d)}<span>${v}</span></button>`).join("")}</nav>
      <div class="adm-body" id="admBody"></div>`;
    document.body.appendChild(view);
    A.initDucks(view);
    // новые утки в содержимом вкладки: поставить картинку и запустить те, что крутятся
    let dt = null;
    new MutationObserver(() => { clearTimeout(dt); dt = setTimeout(() => { A.initDucks(body()); A.syncDucks(); }, 30); }).observe(body(), { childList: true, subtree: true });
    view.addEventListener("click", (e) => {
      const t = e.target.closest("[data-tab]");
      if (t) { tab = t.dataset.tab; hap.select(); A.playDuck($(".duck", t), false); t.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" }); return render(); }
      const kd = e.target.closest(".adm-kpi, .adm-hero, .adm-h");   // утка на плитке оживает по нажатию
      if (kd && $(".duck", kd) && !$(".duck", kd).hasAttribute("data-loop")) A.playDuck($(".duck", kd), false);
      const a = e.target.closest("[data-a]");
      if (a && a.dataset.a === "close") return close();
      if (a && a.dataset.a === "refresh") { hap.soft(); return render(); }
    });
  }
  function open() {
    if (!A.apiReady || !A.apiReady()) return toast("Админка работает внутри Telegram");
    if (!view) build();
    view.hidden = false; void view.offsetWidth; view.classList.add("on");
    document.body.style.overflow = "hidden";
    A.keepBack = true;
    try { A.tg && A.tg.BackButton.show(); } catch {}
    render();
    setTimeout(() => A.syncDucks(), 350);
  }
  function close() {
    view.classList.remove("on");
    setTimeout(() => (view.hidden = true), 300);
    document.body.style.overflow = "";
    A.keepBack = false;
    try { A.tg && A.tg.BackButton.hide(); } catch {}
  }
  const body = () => $("#admBody");
  function loading() { body().innerHTML = `<div class="adm-load"><span class="spin"></span></div>`; }
  function render() {
    body().onchange = body().oninput = body().onkeydown = null;
    all(".adm-tabs [data-tab]", view).forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    ({ home, users, promos, tasks, bc, nft, pay, team, settings })[tab]();
  }

  // ---------- обзор ----------
  async function home() {
    loading();
    let d, held = [];
    try { d = await api("GET", "/api/admin/stats"); if (can("money")) held = (await api("GET", "/api/admin/held")).held || []; } catch (e) { return fail(e); }
    const k = (v, l, accent, d) => `<div class="adm-kpi ${accent || ""}">${d ? duck(d) : ""}<b>${v}</b><span>${l}</span></div>`;
    const hour = new Date().getHours();
    const hello = NY ? "С наступающим Новым годом!" : hour < 6 ? "Доброй ночи" : hour < 12 ? "Доброе утро" : hour < 18 ? "Добрый день" : "Добрый вечер";
    const hero = `<div class="adm-hero${NY ? " ny" : ""}">${duck(NY ? "santa" : "hi", "xl", true)}<div><b>${hello}</b>
        <span>Сейчас в игре ${fmt(d.online)} · за сутки ${fmt(d.active_day)} игроков и ${STAR}${fmt(d.paid_day)} пополнений</span></div></div>`;
    const heldHtml = held.length ? `${H("Крупные выигрыши на проверке", "scream")}<section class="list">${held.map((h) => `<div class="row adm-line">
        <span class="grow"><b data-uid="${h.user}">${esc(h.player.name)}</b><span class="hint"> ${esc(h.note || "")} · ${ago(h.created)}</span></span>
        <b class="adm-bal">${STAR}${fmt(h.amount)}</b><button class="mini-btn" data-held="${h.id}" data-do="release">Выдать</button><button class="mini-btn" data-held="${h.id}" data-do="reject">Отклонить</button></div>`).join("")}</section>
      <p class="adm-note">Онлайн-ставки сервер пока не может сверить с балансом. Выдавайте, если игрок реально пополнял баланс или давно играет честно.</p>` : "";
    body().innerHTML = `${hero}${heldHtml}${H("Игроки", "hi")}<div class="adm-grid">
        ${k(fmt(d.users), "всего", "", "hug")}${k(fmt(d.online), "онлайн", "ok", "fire")}${k(fmt(d.active_day), "за сутки", "", "calendar")}${k(fmt(d.active_week), "за неделю", "", "chart")}
        ${k(fmt(d.new_day), "новых за сутки", "ok", "hatch")}${k(fmt(d.new_week), "новых за неделю", "", NY ? "blower" : "party")}${k(fmt(d.bot_users), "в боте", "", "phone")}${k(fmt(d.banned), "в бане", "bad", "devil")}</div>
      ${H("Деньги", "money")}<div class="adm-grid">
        ${k(`${STAR}${fmt(d.paid_stars)}`, "пополнено всего", "gold", "moneyface")}${k(`${STAR}${fmt(d.paid_day)}`, "за сутки", "gold", "money")}${k(fmt(d.payments), "оплат", "", "bag")}${k(`${STAR}${fmt(d.balances)}`, "на балансах", "", "sparkle")}</div>
      ${H("Активность", "rocket")}<div class="adm-grid">
        ${k(fmt(d.messages), "сообщений", "", "lol")}${k(fmt(d.chats), "групп", "", "party")}${k(fmt(d.channels), "каналов", "", "music")}${k(fmt(d.transfers), "передач подарков", "", NY ? "presents" : "gift")}
        ${k(fmt(d.promo_uses), "промокодов", "", "star")}${k(fmt(d.tasks_done), "заданий", "", "medal")}</div>
      ${H("Топ по балансу", "trophy")}<section class="list">${d.top.map((u, i) => `<button class="row adm-user" data-uid="${u.id}"><i class="adm-n">${i < 3 ? ["🥇", "🥈", "🥉"][i] : i + 1}</i><span class="grow"><b>${esc(u.name)}</b><span>${u.handle ? "@" + esc(u.handle) : "ID " + u.id}</span></span><b class="adm-bal">${STAR}${fmt(u.balance)}</b></button>`).join("") || `<div class="row">Пока пусто</div>`}</section>`;
    body().onclick = async (e) => {
      const h = e.target.closest("[data-held]");
      if (h) {
        if (h.dataset.do === "reject" && !confirm("Отклонить выигрыш? Игрок его не получит.")) return;
        h.disabled = true;
        try { await api("POST", `/api/admin/held/${h.dataset.held}/${h.dataset.do}`, {}); toast(h.dataset.do === "release" ? "Выигрыш выдан" : "Отклонено"); } catch (er) { toast("Уже обработано"); }
        return home();
      }
      const r = e.target.closest("[data-uid]"); if (r) userCard(Number(r.dataset.uid));
    };
  }

  // ---------- игроки ----------
  let uq = "", usort = "seen";
  async function users() {
    body().innerHTML = `<div class="adm-tools"><input id="admQ" type="search" placeholder="Имя, @ник или ID" value="${esc(uq)}">
        <select id="admSort"><option value="seen">Недавние</option><option value="balance">По балансу</option><option value="new">Новые</option><option value="rtp">Свои шансы</option></select></div>
      <div id="admUsers"><div class="adm-load"><span class="spin"></span></div></div>`;
    $("#admSort").value = usort;
    let t = null;
    $("#admQ").oninput = () => { clearTimeout(t); t = setTimeout(() => { uq = $("#admQ").value.trim(); list(); }, 300); };
    $("#admSort").onchange = () => { usort = $("#admSort").value; list(); };
    body().onclick = (e) => { const r = e.target.closest("[data-uid]"); if (r) userCard(Number(r.dataset.uid)); };
    list();
    async function list() {
      let d;
      const rtpOnly = usort === "rtp";
      try { d = await api("GET", `/api/admin/users?q=${encodeURIComponent(uq)}&sort=${rtpOnly ? "seen" : usort}${rtpOnly ? "&filter=rtp" : ""}`); } catch (e) { return fail(e); }
      $("#admUsers").innerHTML = `<p class="adm-note">Всего игроков: ${fmt(d.total)}</p><section class="list">${d.users.map((u) =>
        `<button class="row adm-user" data-uid="${u.id}"><span class="ava sm2 tint" style="--h:${(u.id * 47) % 360};${u.photo ? `background-image:url('${esc(u.photo)}')` : ""}">${u.photo ? "" : esc(u.name.charAt(0))}</span>
          <span class="grow"><b>${esc(u.name)}${u.banned ? ` <i class="adm-tag bad">бан</i>` : ""}${u.own_rtp ? ` <i class="adm-tag rtp">свои шансы</i>` : ""}</b><span>${u.handle ? "@" + esc(u.handle) : u.tg_username ? "tg @" + esc(u.tg_username) : "ID " + u.id} · ${ago(u.seen)}${u.wagered ? ` · RTP ${factRtp(u)}` : ""}</span></span>
          <b class="adm-bal">${STAR}${fmt(u.balance)}</b></button>`).join("") || `<div class="row">Никого не нашли</div>`}</section>`;
    }
  }
  async function userCard(id) {
    tab = "users";
    all(".adm-tabs [data-tab]", view).forEach((b) => b.classList.toggle("on", b.dataset.tab === "users"));
    loading();
    let u;
    try { u = await api("GET", `/api/admin/user/${id}`); } catch (e) { return fail(e); }
    const gifts = (u.gifts || []).filter((g) => byId[g]);
    body().innerHTML = `<button class="adm-back" data-act="back">‹ Все игроки</button>
      <div class="adm-card"><span class="ava lg tint" style="--h:${(u.id * 47) % 360};${u.photo ? `background-image:url('${esc(u.photo)}')` : ""}">${u.photo ? "" : esc(u.name.charAt(0))}</span>
        <b>${esc(u.name)}${u.banned ? ` <i class="adm-tag bad">бан</i>` : ""}</b><span>${u.handle ? "@" + esc(u.handle) + " · " : ""}${u.tg_username ? "tg @" + esc(u.tg_username) + " · " : ""}ID <span class="adm-copy" data-copy="${u.id}">${u.id}</span></span><span>${ago(u.seen)}</span></div>
      <div class="adm-grid">${[[`${STAR}${fmt(u.balance)}`, "баланс"], [gifts.length, "подарков"], [u.staked, "в стейкинге"], [u.messages, "сообщений"]].map(([v, l]) => `<div class="adm-kpi"><b>${v}</b><span>${l}</span></div>`).join("")}
        <div class="adm-kpi ${u.rtp ? "gold" : ""}"><b>${Math.round(u.rtp_base * 100)}%</b><span>RTP по настройке${u.rtp ? " (свой)" : ""}</span></div>
        <div class="adm-kpi ${u.wagered && u.won / u.wagered > u.rtp_base ? "bad" : "ok"}"><b>${u.wagered ? factRtp(u) : "—"}</b><span>фактический RTP</span></div></div>
      <p class="adm-note">Фактический RTP: выиграно ${STAR}${fmt(u.won)} из поставленных ${STAR}${fmt(u.wagered)}. На коротком отрезке он сильно скачет, к настройке приближается после сотен игр.</p>
      ${can("owner") && !u.rights.includes("owner") ? `${H("Админка", "cool")}<section class="list">${Object.keys(RIGHTS).map((r) => `<label class="row pn-row adm-nft"><span class="grow"><b>${RIGHTS[r][0]}</b><i>${RIGHTS[r][1]}</i></span><input type="checkbox" class="sw" data-right="${r}" ${u.rights.includes(r) ? "checked" : ""}></label>`).join("")}</section>` : ""}
      ${can("money") ? `${H("Партнёр", "moneyface")}<section class="list"><label class="row pn-row adm-nft"><span class="grow"><b>Тестовый баланс</b><i>свой баланс для видео</i></span><input type="checkbox" class="sw" data-partner ${u.partner ? "checked" : ""}></label></section>` : ""}
      ${!can("money") ? "" : `${H("Баланс", "money")}
      <section class="list adm-form"><div class="adm-row2"><input id="auAmount" type="number" inputmode="numeric" placeholder="Сумма"><input id="auWager" type="number" inputmode="decimal" placeholder="Отыгрыш ×"></div>
        <input id="auNote" placeholder="Подпись для игрока, например «Бонус от админа»">
        <div class="adm-btns"><button data-act="add">Начислить</button><button data-act="sub">Списать</button><button data-act="set">Установить</button></div></section>
      ${H("Выдать подарок", "gift")}
      <section class="list adm-form">${giftPicker("auGift")}<div class="adm-btns"><button data-act="gift">Выдать подарок</button></div></section>
      <p class="adm-note">Изменения дойдут до игрока при следующем заходе в приложение, каждое ровно один раз.</p>`}
      ${!can("players") ? "" : `${H("Сообщение от бота", "phone")}
      <section class="list adm-form"><textarea id="auMsg" rows="3" placeholder="Текст, можно с HTML-разметкой"></textarea><div class="adm-btns"><button data-act="msg">Отправить</button></div></section>`}
      ${gifts.length ? `${H("Подарки", "gift")}<div class="adm-gifts">${gifts.map((g) => `<span class="adm-gift">${A.pic(byId[g])}</span>`).join("")}</div>` : ""}
      ${u.grants.length ? `${H("Выдачи", "bag")}<section class="list">${u.grants.map((g) => `<div class="row adm-line"><span class="grow">${g.kind === "gift" && byId[g.gift] ? esc(byId[g.gift].gift) : g.kind === "set" ? "Баланс = " + fmt(g.amount) : (g.amount > 0 ? "+" : "") + fmt(g.amount)}${g.wager ? ` · ×${g.wager}` : ""}</span><span class="hint">${g.hold ? "на проверке" : g.claimed ? "получено" : "ждёт"}</span></div>`).join("")}</section>` : ""}
      ${!can("players") ? "" : `<section class="list"><button class="row pn-row" data-act="verify">${u.verified ? "Снять галочку" : "Выдать галочку"}</button></section>
      <section class="list"><button class="row pn-row ${u.banned ? "" : "danger"}" data-act="ban">${u.banned ? "Разблокировать" : "Заблокировать игрока"}</button></section>`}`;
    body().onchange = async (e) => {
      const r = e.target.closest("[data-right]"), pt = e.target.closest("[data-partner]");
      if (!r && !pt) return;
      try {
        if (pt) { await api("POST", `/api/admin/user/${id}/partner`, { on: pt.checked }); toast(pt.checked ? "Тестовый баланс выдан" : "Тестовый баланс забран"); }
        else {
          const list = [...all("[data-right]", body())].filter((x) => x.checked).map((x) => x.dataset.right);
          await api("POST", `/api/admin/user/${id}/rights`, { rights: list }); toast(list.length ? "Права сохранены" : "Доступ закрыт");
        }
        hap.win();
      } catch (er) { e.target.checked = !e.target.checked; fail(er); }
    };
    body().onclick = async (e) => {
      const c = e.target.closest("[data-copy]"); if (c) { navigator.clipboard && navigator.clipboard.writeText(c.dataset.copy); return toast("ID скопирован"); }
      const b = e.target.closest("[data-act]"); if (!b) return;
      const a = b.dataset.act;
      if (a === "back") { tab = "users"; return users(); }
      const n = Math.floor(Number($("#auAmount") && $("#auAmount").value) || 0);
      const wager = Number($("#auWager") && $("#auWager").value) || 0, note = $("#auNote") ? $("#auNote").value.trim() : "";
      try {
        if (a === "add" || a === "sub") { if (!n) return toast("Введите сумму"); await api("POST", `/api/admin/user/${id}/grant`, { kind: "add", amount: a === "sub" ? -Math.abs(n) : Math.abs(n), wager, note }); toast(a === "sub" ? "Списание поставлено" : "Начисление поставлено"); }
        if (a === "set") { if (n < 0) return; await api("POST", `/api/admin/user/${id}/grant`, { kind: "set", amount: n, note }); toast("Баланс будет установлен"); }
        if (a === "gift") { await api("POST", `/api/admin/user/${id}/grant`, { kind: "gift", gift: $("#auGift").value, wager, note }); toast("Подарок поставлен в выдачу"); }
        if (a === "msg") { const t = $("#auMsg").value.trim(); if (!t) return; await api("POST", `/api/admin/user/${id}/message`, { text: t }); toast("Отправлено"); }
        if (a === "rtp") {
          const raw = $("#auRtpAll").value.trim(), allv = raw === "" ? null : Number(raw), modes = {};
          let bad = allv != null && !(allv >= 0 && allv <= 100);
          all("[data-urtp]", body()).forEach((i) => { if (i.value.trim() === "") return; const v = Number(i.value); if (v >= 0 && v <= 100) modes[i.dataset.urtp] = v / 100; else bad = true; });
          if (bad) return toast("RTP от 0 до 100%");
          await api("POST", `/api/admin/user/${id}/rtp`, { all: allv == null ? null : allv / 100, modes });
          toast(allv != null || Object.keys(modes).length ? "Шансы игрока сохранены" : "Шансы как у всех");
        }
        if (a === "rtpreset") { await api("POST", `/api/admin/user/${id}/rtp`, { reset: true }); toast("Шансы как у всех"); }
        if (a === "verify") { await api("POST", `/api/admin/user/${id}/verify`, { on: !u.verified }); toast(u.verified ? "Галочка снята" : "Галочка выдана"); }
        if (a === "ban") { if (!u.banned && !confirm(`Заблокировать ${u.name}?`)) return; await api("POST", `/api/admin/user/${id}/ban`, { on: !u.banned }); toast(u.banned ? "Разблокирован" : "Заблокирован"); }
        hap.win(); userCard(id);
      } catch (er) { fail(er); }
    };
  }

  // ---------- промокоды ----------
  async function promos() {
    loading();
    let d;
    try { d = await api("GET", "/api/admin/promos"); } catch (e) { return fail(e); }
    body().innerHTML = `${H("Новый промокод", "sparkle")}
      <section class="list adm-form">
        <input id="apCode" placeholder="Код любого вида: DUCK2026, ПОДАРОК, x5-boost. Пусто = сгенерировать" maxlength="40">
        <div class="seg flush adm-seg" id="apKind"><button data-k="stars" class="on">Звёзды</button><button data-k="gift">Подарок</button></div>
        <input id="apAmount" type="number" inputmode="numeric" placeholder="Сколько звёзд">
        <div id="apGiftBox" hidden>${giftPicker("apGift")}</div>
        <div class="adm-row2"><input id="apUses" type="number" inputmode="numeric" placeholder="Активаций (0 = без лимита)"><input id="apDays" type="number" inputmode="numeric" placeholder="Дней (0 = навсегда)"></div>
        <label class="adm-lab">Отыгрыш: чтобы вывести подарки, нужно прокрутить награду <b id="apWv">×0</b></label>
        <input id="apWager" type="range" min="0" max="20" step="1" value="0">
        <input id="apNote" placeholder="Заметка для себя (необязательно)">
        <div class="adm-btns"><button data-act="create" class="main">Создать</button></div>
      </section>
      ${H(`Промокоды · ${d.promos.length}`, "star")}
      <section class="list">${d.promos.map((p) => `<div class="row adm-promo ${p.active ? "" : "off"}"><span class="grow"><b class="adm-copy" data-copy="${esc(p.code)}">${esc(p.code)}</b>
          <span>${p.kind === "gift" && byId[p.gift] ? "🎁 " + esc(byId[p.gift].gift) : `${STAR}${fmt(p.amount)}`}${p.wager ? ` · отыгрыш ×${p.wager}` : ""} · ${p.uses}${p.uses_max ? "/" + p.uses_max : ""} активаций${p.expires ? ` · до ${new Date(p.expires * 1000).toLocaleDateString("ru-RU")}` : ""}${p.note ? " · " + esc(p.note) : ""}</span></span>
          <button class="mini-btn ${p.active ? "off" : ""}" data-toggle="${esc(p.code)}">${p.active ? "Выкл" : "Вкл"}</button><button class="mini-btn off" data-del="${esc(p.code)}">✕</button></div>`).join("") || `<div class="row">Промокодов пока нет</div>`}</section>`;
    let kind = "stars";
    $("#apWager").oninput = () => ($("#apWv").textContent = "×" + $("#apWager").value);
    body().onclick = async (e) => {
      const k = e.target.closest("[data-k]");
      if (k) { kind = k.dataset.k; all("#apKind button").forEach((x) => x.classList.toggle("on", x === k)); $("#apAmount").hidden = kind !== "stars"; $("#apGiftBox").hidden = kind !== "gift"; return; }
      const c = e.target.closest("[data-copy]"); if (c) { navigator.clipboard && navigator.clipboard.writeText(c.dataset.copy); return toast("Код скопирован"); }
      try {
        const tg2 = e.target.closest("[data-toggle]"); if (tg2) { await api("POST", `/api/admin/promos/${encodeURIComponent(tg2.dataset.toggle)}/toggle`, {}); return promos(); }
        const dl = e.target.closest("[data-del]"); if (dl) { if (!confirm("Удалить промокод?")) return; await api("POST", `/api/admin/promos/${encodeURIComponent(dl.dataset.del)}/delete`, {}); return promos(); }
        if (e.target.closest('[data-act="create"]')) {
          const r = await api("POST", "/api/admin/promos", { code: $("#apCode").value.trim(), kind, amount: Number($("#apAmount").value) || 0, gift: $("#apGift").value,
            uses_max: Number($("#apUses").value) || 0, days: Number($("#apDays").value) || 0, wager: Number($("#apWager").value) || 0, note: $("#apNote").value.trim() });
          navigator.clipboard && navigator.clipboard.writeText(r.code).catch(() => {});
          hap.win(); toast(`Промокод ${r.code} создан и скопирован`); promos();
        }
      } catch (er) { fail(er); }
    };
  }

  // ---------- задания ----------
  async function tasks() {
    loading();
    let d;
    try { d = await api("GET", "/api/admin/tasks"); } catch (e) { return fail(e); }
    body().innerHTML = `${H("Новое задание", "calendar")}
      <section class="list adm-form">
        <div class="seg flush adm-seg" id="atKind"><button data-k="sub" class="on">Подписка на канал или чат</button><button data-k="link">Переход по ссылке</button></div>
        <input id="atTitle" placeholder="Название, например «Подпишись на канал DuckChance»" maxlength="80">
        <input id="atTarget" placeholder="@канал или ссылка t.me/...">
        <input id="atReward" type="number" inputmode="numeric" placeholder="Награда в звёздах">
        <div class="adm-btns"><button data-act="create" class="main">Добавить</button></div>
      </section>
      <p class="adm-note">Подписку проверяет бот. Добавьте @${esc(A.BOT_USERNAME)} администратором в канал или чат, иначе Telegram не покажет ему участников.</p>
      ${H(`Задания · ${d.tasks.length}`, "medal")}
      <section class="list">${d.tasks.map((t) => `<div class="row adm-promo ${t.active ? "" : "off"}"><span class="grow"><b>${esc(t.title)}</b><span>${t.kind === "sub" ? "Подписка " : "Ссылка "}${esc(t.target)} · ${STAR}${fmt(t.reward)} · выполнили ${fmt(t.done)}</span></span>
          <button class="mini-btn ${t.active ? "off" : ""}" data-toggle="${t.id}">${t.active ? "Выкл" : "Вкл"}</button><button class="mini-btn off" data-del="${t.id}">✕</button></div>`).join("") || `<div class="row">Своих заданий пока нет</div>`}</section>`;
    let kind = "sub";
    body().onclick = async (e) => {
      const k = e.target.closest("[data-k]");
      if (k) { kind = k.dataset.k; all("#atKind button").forEach((x) => x.classList.toggle("on", x === k)); $("#atTarget").placeholder = kind === "sub" ? "@канал или ссылка t.me/..." : "https://..."; return; }
      try {
        const tg2 = e.target.closest("[data-toggle]"); if (tg2) { await api("POST", `/api/admin/tasks/${tg2.dataset.toggle}/toggle`, {}); return tasks(); }
        const dl = e.target.closest("[data-del]"); if (dl) { if (!confirm("Удалить задание?")) return; await api("POST", `/api/admin/tasks/${dl.dataset.del}/delete`, {}); return tasks(); }
        if (e.target.closest('[data-act="create"]')) {
          await api("POST", "/api/admin/tasks", { kind, title: $("#atTitle").value.trim(), target: $("#atTarget").value.trim(), reward: Number($("#atReward").value) || 0 });
          hap.win(); toast("Задание добавлено"); tasks();
        }
      } catch (er) { fail(er); }
    };
  }

  // ---------- рассылка ----------
  let draft = "", photo = "", btnMode = "play";
  function bc() {
    body().innerHTML = `<p class="adm-note">Для видео, файлов, GIF и любых премиум-эмодзи удобнее рассылка в боте: команда /admin → «Рассылка», бот разошлёт копию вашего сообщения как есть.</p>
      ${H("Текст", "mind")}
      <div class="adm-fmt">${[["b", "Ж"], ["i", "К"], ["u", "П"], ["s", "З"], ["code", "{ }"], ["tg-spoiler", "▒"], ["blockquote", "❝"], ["a", "🔗"]].map(([t, l]) => `<button data-wrap="${t}">${l}</button>`).join("")}</div>
      <div class="adm-ducks">${Object.keys(DUCKS).map((k) => `<button data-duck="${k}">${DUCKS[k]}</button>`).join("")}</div>
      <textarea id="abText" rows="9" placeholder="Текст рассылки. Выделите слово и нажмите кнопку форматирования.">${esc(draft)}</textarea>
      <div class="adm-photo">${photo ? `<img src="${esc(photo)}" alt=""><button data-act="nophoto">Убрать фото</button>` : `<button data-act="photo">Добавить фото</button>`}</div>
      ${H("Кнопка под сообщением", "link")}
      <div class="seg flush adm-seg" id="abBtn"><button data-b="play" class="${btnMode === "play" ? "on" : ""}">«Играть»</button><button data-b="url" class="${btnMode === "url" ? "on" : ""}">Своя ссылка</button><button data-b="none" class="${btnMode === "none" ? "on" : ""}">Без кнопки</button></div>
      <div class="adm-row2" id="abUrl" ${btnMode === "url" ? "" : "hidden"}><input id="abBtnText" placeholder="Текст кнопки"><input id="abBtnUrl" placeholder="https://"></div>
      ${H("Предпросмотр", "think")}<div class="adm-prev" id="abPrev"></div>
      <div class="adm-btns"><button data-act="test">Отправить себе</button><button data-act="all" class="main">Разослать всем</button></div>`;
    const ta = $("#abText");
    const prev = () => {
      draft = ta.value;
      const html = draft.replace(/<tg-emoji emoji-id="\d+">(.*?)<\/tg-emoji>/g, "$1").replace(/<(?!\/?(b|i|u|s|code|pre|blockquote|tg-spoiler|a)( href="[^"]*")?>)[^>]*>/g, "").replace(/\n/g, "<br>");
      $("#abPrev").innerHTML = (photo ? `<img src="${esc(photo)}" alt="">` : "") + `<div>${html || '<span class="hint">Пусто</span>'}</div>` + (btnMode !== "none" ? `<span class="adm-prev-btn">${btnMode === "play" ? "🔥 Играть" : esc(($("#abBtnText") || {}).value || "Кнопка")}</span>` : "");
    };
    ta.oninput = prev; prev();
    body().oninput = (e) => { if (e.target.id === "abBtnText") prev(); };
    body().onclick = async (e) => {
      const w = e.target.closest("[data-wrap]");
      if (w) {
        const t = w.dataset.wrap, s0 = ta.selectionStart, s1 = ta.selectionEnd, sel = ta.value.slice(s0, s1) || "текст";
        const open = t === "a" ? `<a href="${prompt("Ссылка", "https://") || "https://"}">` : `<${t}>`;
        ta.setRangeText(`${open}${sel}</${t}>`, s0, s1, "end"); ta.focus(); return prev();
      }
      const dk = e.target.closest("[data-duck]");
      if (dk) { const k = dk.dataset.duck; ta.setRangeText(`<tg-emoji emoji-id="${DUCK_IDS[k]}">${DUCKS[k]}</tg-emoji>`, ta.selectionStart, ta.selectionEnd, "end"); ta.focus(); return prev(); }
      const bb = e.target.closest("[data-b]");
      if (bb) { btnMode = bb.dataset.b; all("#abBtn button").forEach((x) => x.classList.toggle("on", x === bb)); $("#abUrl").hidden = btnMode !== "url"; return prev(); }
      const a = e.target.closest("[data-act]"); if (!a) return;
      if (a.dataset.act === "photo") return pickPhoto();
      if (a.dataset.act === "nophoto") { photo = ""; return bc(); }
      const button = btnMode === "play" ? "play" : btnMode === "url" ? { text: $("#abBtnText").value.trim(), url: $("#abBtnUrl").value.trim() } : null;
      const test = a.dataset.act === "test";
      if (!draft.trim() && !photo) return toast("Пустое сообщение");
      if (!test && !confirm("Разослать всем пользователям бота?")) return;
      try { const r = await api("POST", "/api/admin/broadcast", { text: draft, photo, button, test }); hap.win(); toast(test ? "Отправлено вам в бота" : `Рассылка запущена: ${r.targets} получателей`); } catch (er) { fail(er); }
    };
  }
  function pickPhoto() {
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = "image/*";
    inp.onchange = async () => {
      const f = inp.files && inp.files[0]; if (!f) return;
      const url = URL.createObjectURL(f), img = new Image();
      img.onload = async () => {
        const k = Math.min(1, 1600 / Math.max(img.width, img.height)), cv = document.createElement("canvas");
        cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
        cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        try { photo = (await api("POST", "/api/upload", { data: cv.toDataURL("image/jpeg", 0.88) })).url; bc(); } catch (e) { fail(e); }
      };
      img.src = url;
    };
    inp.click();
  }

  // ---------- NFT через аккаунт подарков (Telethon): вход, проверка, пополнение и вывод (server/nft.py) ----------
  const NFT_STATE = { stock: "в запасе", personal: "личный", sending: "отправляется" };
  const DEP_STATE = { credited: "зачислен", waiting: "ждёт входа игрока", new: "зачисляется", unknown: "нет в каталоге" };
  const WD_STATE = { done: "доставлен", failed: "не прошёл", sending: "отправляется" };
  const CHECK_ICON = { ok: "✓", warn: "!", bad: "✕" };
  const when = (ts) => (ts ? new Date(ts * 1000).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
  let nftRelogin = false;
  function walletHtml(d) {
    const w = d.wallet || {}, acc = w.account, lg = w.login, ck = w.check;
    const row = (l, v) => `<div class="row pn-row"><span class="grow">${l}</span><b>${v}</b></div>`;
    let html = acc ? H("Аккаунт подарков", "presents") : "";
    if (!w.installed) html += `<p class="adm-note bad">На сервере не установлен Telethon. Выполните на сервере: <code>pip install -r requirements.txt</code> и перезапустите службу.</p>`;
    if (acc) {
      html += `<section class="list">
        <div class="row pn-row adm-nft"><span class="grow"><b>${acc.username ? "@" + esc(acc.username) : "без username"}</b><i>${esc(acc.name || "")}${acc.name ? " · " : ""}id ${acc.id}${acc.phone ? " · " + esc(acc.phone) : ""}${acc.connected ? " · вход " + when(acc.connected) : ""}</i></span></div>
        ${row("Пополнение NFT", d.deposit ? "работает" : "выключено")}
        ${row("Вывод в Telegram", d.withdraw ? "работает" : "выключен")}
        ${d.balance != null ? row("Звёзды на аккаунте (комиссии за вывод)", `${STAR} ${fmt(d.balance)}`) : ""}
        ${w.sync_error ? `<div class="row pn-row adm-check bad"><i>✕</i><span class="grow">Сверка подарков: ${esc(w.sync_error)}</span></div>` : ""}
      </section>`;
      html += H(`Проверка аккаунта${w.checked_at ? " · " + when(w.checked_at) : ""}`, ck && !ck.ok ? "think" : "ok");
      html += ck ? `<section class="list">${ck.items.map((x) => `<div class="row pn-row adm-check ${x.level}"><i>${CHECK_ICON[x.level] || "·"}</i><span class="grow">${esc(x.text)}</span></div>`).join("")}
          <div class="row pn-row adm-check ${ck.ok ? "ok" : "bad"}"><i>${ck.ok ? "✓" : "✕"}</i><span class="grow"><b>${ck.ok ? "Аккаунт годится для пополнений и выводов" : "Есть проблемы: исправьте пункты с ✕ и проверьте ещё раз"}</b></span></div></section>`
        : `<p class="adm-note">Аккаунт ещё не проверяли с запуска сервера.</p>`;
      html += `<div class="adm-btns"><button data-w="check" class="main">Проверить аккаунт</button><button data-act="nftsync">Сверить подарки</button></div>
        <div class="adm-btns"><button data-w="relogin">${nftRelogin || lg ? "Скрыть вход" : "Сменить аккаунт"}</button><button data-w="logout" class="danger">Отключить</button></div>`;
    }
    if (!acc || nftRelogin || lg) html += loginHtml(w, lg);
    return html;
  }
  function loginHtml(w, lg) {
    if (lg && lg.step === "code") {
      return `${H("Вход · шаг 2 из 2", "lock")}<section class="list adm-form">
        <label class="adm-lab">Код отправлен ${lg.via === "sms" ? "по SMS" : lg.via === "call" ? "звонком" : "в приложение Telegram"} на <b>${esc(lg.phone)}</b></label>
        <input id="nwCode" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="12345">
        <p class="adm-note">Не пересылайте код никому, даже себе в чат: Telegram сразу его отменит, и вход не пройдёт.</p>
        <div class="adm-btns"><button data-w="code" class="main">Войти</button><button data-w="cancel">Отмена</button></div></section>`;
    }
    if (lg && lg.step === "password") {
      return `${H("Вход · облачный пароль", "lock")}<section class="list adm-form">
        <label class="adm-lab">У аккаунта включена двухэтапная проверка${lg.hint ? `. Подсказка: <b>${esc(lg.hint)}</b>` : ""}</label>
        <input id="nwPass" type="password" autocomplete="current-password" maxlength="256" placeholder="Облачный пароль">
        <p class="adm-note">Пароль уходит в Telegram для входа и на сервере не сохраняется.</p>
        <div class="adm-btns"><button data-w="password" class="main">Войти</button><button data-w="cancel">Отмена</button></div></section>`;
    }
    return `${H(`${w.account ? "Подключить другой аккаунт" : "Подключить аккаунт"} · шаг 1 из 2`, "link")}<section class="list adm-form">
      <p class="adm-note">На этот аккаунт игроки дарят NFT-подарки (пополнение), с него сервер передаёт подарки игрокам (вывод). Нужен обычный аккаунт Telegram с username и звёздами на комиссии. api_id и api_hash выдают на <b>my.telegram.org</b> → API development tools.</p>
      <label class="adm-lab">api_id</label><input id="nwId" inputmode="numeric" maxlength="12" value="${esc(w.api_id || "")}" placeholder="1234567">
      <label class="adm-lab">api_hash</label><input id="nwHash" maxlength="32" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="${w.api_hash ? esc(w.api_hash) + " · пусто: оставить сохранённый" : "32 знака"}">
      <label class="adm-lab">Телефон аккаунта</label><input id="nwPhone" type="tel" inputmode="tel" maxlength="20" placeholder="+79991234567">
      <div class="adm-btns"><button data-w="login" class="main">Получить код</button></div></section>`;
  }
  function nftPaint(d) {
    body().innerHTML = walletHtml(d) + `
      ${H(`Подарки на аккаунте · в запасе ${d.counts.stock || 0}, личных ${d.counts.personal || 0}, выведено ${d.counts.out || 0}`, "gift")}
      <section class="list">${d.stock.length ? d.stock.map((s) => `<div class="row pn-row adm-nft">
          <span class="grow"><b>${esc(s.title)}</b><i>${s.gift && byId[s.gift] ? esc(Object.values(A.Cat.traits(s.gift)).join(" · ")) + " · " + STAR + " " + fmt(s.price || 0) : "нет в каталоге"}${s.inv ? " · закреплён за игроком" : ""}${s.movable ? "" : " · нельзя передать"}${s.fee ? ` · комиссия ${fmt(s.fee)}` : ""}</i></span>
          ${s.state === "sending" || s.inv ? `<em>${NFT_STATE[s.state] || s.state}</em>` : `<button class="mini-btn ${s.state === "stock" ? "" : "ghost"}" data-nft="${esc(s.owned)}" data-to="${s.state === "stock" ? "personal" : "stock"}">${s.state === "stock" ? "В запасе" : "Личный"}</button>`}</div>`).join("")
        : `<div class="row pn-row"><span class="grow">Пока пусто</span></div>`}</section>
      <p class="adm-note">Подарки, которые лежали на аккаунте до первой сверки, считаются личными и игрокам не выдаются. «В запасе»: подарок могут выиграть и вывести игроки. Нажмите, чтобы переключить.</p>
      ${H("Пополнения", "money")}
      <section class="list">${d.deposits.length ? d.deposits.map((x) => `<div class="row pn-row adm-nft"><span class="grow">${esc(x.title)}<i>от id ${x.sender || "скрыт"} · ${when(x.sent)}</i></span><em>${DEP_STATE[x.deposit] || esc(x.deposit)}</em></div>`).join("") : `<div class="row pn-row"><span class="grow">Пока не было</span></div>`}</section>
      ${H("Выводы", "rocket")}
      <section class="list">${d.withdrawals.length ? d.withdrawals.map((x) => `<div class="row pn-row adm-nft"><span class="grow">${x.gift && byId[x.gift] ? esc(byId[x.gift].gift) : "Подарок"} → id ${x.user}<i>${when(x.created)}${x.fee ? ` · комиссия ${fmt(x.fee)}` : ""}${x.error ? " · " + esc(x.error) : ""}</i></span><em>${WD_STATE[x.status] || esc(x.status)}</em></div>`).join("") : `<div class="row pn-row"><span class="grow">Пока не было</span></div>`}</section>`;
    const focus = $("#nwCode") || $("#nwPass");
    if (focus) focus.focus();
    let busy = false;
    const wallet = async (btn, act, data, done) => {
      if (busy) return;
      busy = true; btn.disabled = true; const label = btn.textContent; btn.textContent = "Подождите…";
      try {
        const r = await api("POST", `/api/nft/admin/wallet/${act}`, data || {});
        if (act !== "check" && act !== "cancel") nftRelogin = false;
        nftPaint(r); if (done) done(r);
      } catch (er) {
        btn.disabled = false; btn.textContent = label;
        toast(er && er.status === 429 ? "Слишком много попыток, подождите" : er && er.message && er.message !== "error" ? er.message : "Не получилось, попробуйте ещё раз");
        if (act === "code" || act === "password") {      // вход могли сбросить: показать актуальный шаг
          try { const v = await api("GET", "/api/nft/admin"); if (!v.wallet.login || v.wallet.login.step !== act) nftPaint(v); } catch {}
        }
      } finally { busy = false; }
    };
    body().onclick = async (e) => {
      const sy = e.target.closest('[data-act="nftsync"]');
      if (sy) {
        try { nftPaint(await api("POST", "/api/nft/admin/sync", {})); hap.win(); toast("Подарки сверены"); } catch (er) { toast(er && er.message && er.message.startsWith("telegram") ? "Telegram ответил ошибкой: " + er.message.slice(9) : "Не получилось сверить"); }
        return;
      }
      const wb = e.target.closest("[data-w]");
      if (wb) {
        const act = wb.dataset.w;
        if (act === "relogin") { nftRelogin = !nftRelogin; hap.select && hap.select(); return nftPaint(d); }
        if (act === "login") {
          const api_id = $("#nwId").value.trim(), api_hash = $("#nwHash").value.trim(), phone = $("#nwPhone").value.trim();
          if (!/^\d{5,12}$/.test(api_id)) return toast("api_id: число с my.telegram.org");
          if (api_hash && !/^[0-9a-fA-F]{32}$/.test(api_hash)) return toast("api_hash: 32 знака с my.telegram.org");
          if (phone.replace(/\D/g, "").length < 7) return toast("Введите номер полностью, с кодом страны");
          return wallet(wb, "login", { api_id, api_hash, phone }, () => toast("Код отправлен"));
        }
        if (act === "code") { const code = $("#nwCode").value.replace(/\D/g, ""); if (code.length < 4) return toast("Введите код из Telegram"); return wallet(wb, "code", { code }, (r) => { if (!r.wallet.login) { hap.win(); toast(r.wallet.check && r.wallet.check.ok ? "Аккаунт подключён и проверен" : "Аккаунт подключён, но проверка нашла проблемы"); } }); }
        if (act === "password") { const password = $("#nwPass").value; if (!password) return toast("Введите облачный пароль"); return wallet(wb, "password", { password }, (r) => { hap.win(); toast(r.wallet.check && r.wallet.check.ok ? "Аккаунт подключён и проверен" : "Аккаунт подключён, но проверка нашла проблемы"); }); }
        if (act === "check") return wallet(wb, "check", {}, (r) => { const ok = r.wallet.check && r.wallet.check.ok; ok ? hap.win() : hap.soft(); toast(ok ? "Аккаунт в порядке" : "Проверка нашла проблемы"); });
        if (act === "cancel") return wallet(wb, "cancel");
        if (act === "logout") {
          if (!confirm("Отключить аккаунт подарков? Сессия закроется, пополнение и вывод NFT остановятся. Подарки на складе останутся в базе.")) return;
          return wallet(wb, "logout", {}, () => toast("Аккаунт отключён"));
        }
        return;
      }
      const b = e.target.closest("[data-nft]");
      if (b) { try { nftPaint(await api("POST", "/api/nft/admin/state", { owned: b.dataset.nft, state: b.dataset.to })); hap.select && hap.select(); } catch (er) { toast("Этот подарок сейчас нельзя переключить"); } }
    };
    body().onkeydown = (e) => {
      if (e.key !== "Enter") return;
      const btn = e.target.closest(".adm-form") && e.target.closest(".adm-form").querySelector("button.main");
      if (btn) { e.preventDefault(); btn.click(); }
    };
  }
  async function nft() {
    loading();
    try { nftPaint(await api("GET", "/api/nft/admin")); } catch (e) { fail(e); }
  }

  // ---------- касса: пополнение криптой через CryptoBot и xRocket (server/crypto.py) ----------
  const PAY_INFO = {
    cryptobot: { duck: "money", how: "В @CryptoBot: Crypto Pay → Create App → API Token. Цена счёта в долларах, игрок платит USDT, TON, BTC и другими монетами." },
    xrocket: { duck: "rocket", how: "В @xRocket: Pay API → ваше приложение → API Version: Current → API Token. Цена счёта в USDT." },
    keeper: { duck: "comet", how: "Адрес вашего TON-кошелька из Keeper (бывший Tonkeeper): «Получить» → скопировать адрес. Игроки переводят TON с комментарием, оплату сервер находит сам. Ключ не нужен." },
  };
  const PAY_STATE = { paid: "оплачен", active: "ждёт оплаты", failed: "не создался" };
  function payPaint(d) {
    const card = (k) => {
      const p = d.providers[k], st = d.stats[k] || { n: 0, stars: 0 };
      return `<section class="list adm-form adm-pay">
        <div class="adm-pay-top">${duck(PAY_INFO[k].duck, "lg")}<span class="grow"><b>${p.name}</b><i>${p.enabled ? `Подключён${p.app ? " · " + esc(p.app) : ""}${p.testnet ? " · тестовая сеть" : ""}` : p.token ? "Выключен" : "Не подключён"}</i></span>
          <em class="adm-pill ${p.enabled ? "ok" : ""}">${p.enabled ? "работает" : "выкл"}</em></div>
        ${p.enabled ? `<div class="adm-pay-stat"><span>Оплат: <b>${fmt(st.n)}</b></span><span>Зачислено: <b>${STAR}${fmt(st.stars)}</b></span></div>` : ""}
        ${k === "keeper" ? `<label class="adm-lab">Адрес кошелька</label><input data-pay-addr="${k}" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="${p.address ? esc(p.address) : "UQ… или EQ…"}">`
          : `<label class="adm-lab">Ключ API</label><input data-pay-token="${k}" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="${p.token ? esc(p.token) + " · пусто: оставить" : "вставьте API Token"}">`}
        <p class="adm-note">${PAY_INFO[k].how}</p>
        <label class="row pn-row"><span class="grow">Тестовая сеть</span><input type="checkbox" class="sw" data-pay-test="${k}" ${p.testnet ? "checked" : ""}></label>
        <label class="row pn-row"><span class="grow">Принимать оплату</span><input type="checkbox" class="sw" data-pay-on="${k}" ${p.enabled || !(p.token || p.address) ? "checked" : ""}></label>
        <div class="adm-btns sm"><button class="main" data-pay-save="${k}">${p.token || p.address ? "Сохранить" : "Подключить"}</button>${p.token || p.address ? `<button class="danger" data-pay-del="${k}">Отключить</button>` : ""}</div>
      </section>`;
    };
    body().innerHTML = `<div class="adm-hero">${duck("money", "xl", true)}<div><b>Пополнение криптой</b><span>За сутки ${STAR}${fmt(d.paid_day || 0)}. Курс: 1 ${STAR} = $${d.star_usd} (меняется в «Настройках»), 100 ${STAR} = $${(Math.ceil(100 * d.star_usd * 100 - 1e-9) / 100).toFixed(2)}</span></div></div>
      ${H("CryptoBot", "money")}${card("cryptobot")}${H("xRocket", "rocket")}${card("xrocket")}${H("Keeper (бывший Tonkeeper)", "comet")}${card("keeper")}
      ${H("Последние счета", "bag")}<section class="list">${d.recent.length ? d.recent.map((x) => `<div class="row pn-row adm-nft"><span class="grow"><b class="adm-inl">${STAR}${fmt(x.stars)} · $${esc(x.usd)} → id ${x.user}</b><i>${d.providers[x.provider] ? d.providers[x.provider].name : esc(x.provider)} · ${when(x.created)}${x.paid_with ? " · " + esc(x.paid_with) : ""}</i></span><em>${PAY_STATE[x.status] || esc(x.status)}</em></div>`).join("") : `<div class="row pn-row"><span class="grow">Пока не было</span></div>`}</section>`;
    let busy = false;
    body().onclick = async (e) => {
      const sv = e.target.closest("[data-pay-save]"), dl = e.target.closest("[data-pay-del]");
      const b = sv || dl; if (!b || busy) return;
      const k = b.dataset.paySave || b.dataset.payDel;
      if (dl && !confirm(`Отключить ${d.providers[k].name}? Новые счета создаваться не будут, а уже выставленные не проверятся.`)) return;
      busy = true; const label = b.textContent; b.disabled = true; b.textContent = "Проверяем…";
      try {
        const inp = $(`[data-pay-token="${k}"]`) || $(`[data-pay-addr="${k}"]`);
        const r = await api("POST", "/api/pay/admin", dl ? { provider: k, remove: true } : { provider: k, token: inp.value.trim(), address: inp.value.trim(), testnet: $(`[data-pay-test="${k}"]`).checked, enabled: $(`[data-pay-on="${k}"]`).checked });
        payPaint(r); hap.win(); toast(dl ? "Отключено" : k === "keeper" ? "Keeper: кошелёк найден" : `${r.providers[k].name}: ключ подошёл`);
      } catch (er) { b.disabled = false; b.textContent = label; toast(er && er.message && er.message !== "error" ? er.message : "Не получилось сохранить"); }
      finally { busy = false; }
    };
  }
  async function pay() {
    loading();
    try { payPaint(await api("GET", "/api/pay/admin")); } catch (e) { fail(e); }
  }

  // ---------- команда: группа поддержки, админы, партнёры ----------
  async function team() {
    loading();
    let d;
    try { d = await api("GET", "/api/admin/staff"); } catch (e) { return fail(e); }
    const s = d.support;
    const person = (u, text) => `<button class="row adm-user" data-uid="${u.id}"><span class="ava sm2 tint" style="--h:${(u.id * 47) % 360};${u.photo ? `background-image:url('${esc(u.photo)}')` : ""}">${u.photo ? "" : esc(u.name.charAt(0))}</span><span class="grow"><b>${esc(u.name)}</b><span>${text}</span></span></button>`;
    const empty = (t) => `<div class="row pn-row"><span class="grow">${t}</span></div>`;
    body().innerHTML = `${H("Поддержка", "phone")}
      ${!s ? `<section class="list">${empty("Бот выключен")}</section>` : s.group ? `<div class="adm-grid"><div class="adm-kpi ${s.wait ? "gold" : "ok"}">${duck("think")}<b>${fmt(s.wait)}</b><span>ждут ответа</span></div><div class="adm-kpi">${duck("lol")}<b>${fmt(s.open)}</b><span>открыто</span></div></div>
        <section class="list"><div class="row pn-row"><span class="grow">Группа</span><b>${esc(s.group)}</b></div></section>`
      : `<section class="list adm-sup"><p><b>Каждый игрок — отдельная тема в группе.</b> Ответ в теме сразу уходит игроку. Создайте группу, включите в ней «Темы» и добавьте бота.</p>
        <div class="adm-btns"><button class="main" data-act="addgroup">Добавить бота в группу</button></div></section>`}
      ${H(`Админы · ${d.staff.length}`, "cool")}<section class="list">${d.staff.map((u) => person(u, u.rights.length ? u.rights.map((r) => RIGHTS[r][0]).join(", ") : "заблокирован")).join("") || empty("Пока только вы")}</section>
      ${H(`Партнёры · ${d.partners.length}`, "moneyface")}<section class="list">${d.partners.map((u) => person(u, `баланс ${STAR}${fmt(u.demo)}`)).join("") || empty("Пока никого")}</section>
      <div class="adm-btns"><button data-act="pick">Выбрать игрока</button></div>
      <p class="adm-note">Права и тестовый баланс выдаются в карточке игрока. Он должен хотя бы раз открыть приложение.</p>`;
    body().onclick = (e) => {
      const r = e.target.closest("[data-uid]"); if (r) return userCard(Number(r.dataset.uid));
      const a = e.target.closest("[data-act]"); if (!a) return;
      if (a.dataset.act === "pick") { tab = "users"; return render(); }
      if (a.dataset.act === "addgroup" && s.add) { if (A.tg && A.tg.openTelegramLink) A.tg.openTelegramLink(s.add); else window.open(s.add, "_blank"); }
    };
  }

  // ---------- настройки ----------
  async function settings() {
    loading();
    let s;
    try { s = await api("GET", "/api/admin/settings"); } catch (e) { return fail(e); }
    const pct = (v) => Math.round(v * 100);
    body().innerHTML = `${H("Шансы", "mind")}
      <section class="list adm-form">
        <label class="adm-lab">Отдача игрокам (RTP): <b id="asRv">${pct(s.rtp)}%</b>. Чем выше, тем чаще выигрывают. Преимущество казино: <b id="asEdge">${100 - pct(s.rtp)}%</b></label>
        <div class="adm-mode"><input id="asRtp" type="range" min="0" max="100" step="1" value="${pct(s.rtp)}" class="grow"><input id="asRtpN" type="number" inputmode="numeric" min="0" max="100" value="${pct(s.rtp)}"><i>%</i></div>
        ${Object.keys(MODES).map((m) => `<div class="adm-mode"><span class="grow">${MODES[m]}</span><input type="number" inputmode="numeric" min="0" max="100" data-mode="${m}" placeholder="${pct(s.rtp)}" value="${s.modes[m] != null ? pct(s.modes[m]) : ""}"><i>%</i></div>`).join("")}
        <p class="adm-note">Пустое поле: режим берёт общий RTP. Новые шансы включаются у игрока со следующего запуска приложения.</p>
      </section>
      ${H("Цены подарков", "chart")}
      <section class="list">
        <label class="row pn-row"><span class="grow">Рыночные цены (Fragment)</span><input type="checkbox" class="sw" data-k="market_prices" ${s.market_prices !== false ? "checked" : ""}></label>
      </section>
      <section class="list adm-form">
        <label class="adm-lab">Курс звезды для пересчёта, $ за 1 ⭐</label><input id="asStar" type="number" inputmode="decimal" step="0.001" value="${s.star_usd || 0.013}">
        <p class="adm-note">${s.prices_date ? `Цены за ${esc(s.prices_date)}, загружено ${new Date((s.prices_at || 0) * 1000).toLocaleString("ru-RU")}. ` : "Цены ещё не загружались. "}Сервер обновляет их каждые 3 часа из открытых данных Fragment (минимальная цена коллекции).</p>
        <div class="adm-btns"><button data-act="prices">Обновить цены сейчас</button></div>
      </section>
      ${H("Функции", "rocket")}
      <section class="list">
        <label class="row pn-row"><span class="grow">Пополнение (звёзды и крипта)</span><input type="checkbox" class="sw" data-k="deposits" ${s.deposits ? "checked" : ""}></label>
        <label class="row pn-row"><span class="grow">Бесплатное яйцо раз в день</span><input type="checkbox" class="sw" data-k="free_egg" ${s.free_egg ? "checked" : ""}></label>
        <label class="row pn-row"><span class="grow">Умные напоминания в боте</span><input type="checkbox" class="sw" data-k="smart_push" ${s.smart_push !== false ? "checked" : ""}></label>
        <label class="row pn-row"><span class="grow">Технические работы</span><input type="checkbox" class="sw" data-k="maintenance" ${s.maintenance ? "checked" : ""}></label>
        <label class="row pn-row"><span class="grow">Передача подарков между игроками</span><input type="checkbox" class="sw" data-k="transfers" ${s.transfers !== false ? "checked" : ""}></label>
      </section>
      <p class="adm-note">Пополнение само закрыто, пока не подключён аккаунт подарков или пуст склад.</p>
      <section class="list adm-form">
        <label class="adm-lab">Текст на экране техработ</label><input id="asMaint" value="${esc(s.maint_text)}" maxlength="200">
        <label class="adm-lab">Надпись на кнопке вывода (пока аккаунт подарков не подключён)</label><input id="asWd" value="${esc(s.withdraw_note)}" maxlength="200">
        <label class="adm-lab">Бонус за приглашённого друга, звёзд</label><input id="asRef" type="number" inputmode="numeric" value="${s.ref_bonus}">
        <label class="adm-lab">Отыгрыш бесплатных звёзд, ×</label><input id="asWager" type="number" inputmode="decimal" value="${s.bonus_wager ?? 7}">
        <label class="adm-lab">Вывод открыт после пополнения на, звёзд (0: всем)</label><input id="asMinDep" type="number" inputmode="numeric" value="${s.withdraw_min_dep ?? 100}">
        <label class="adm-lab">Потолок выигрыша за раунд, звёзд. В апгрейде считается без ставки. Ставьте около 5% банка (0: без потолка)</label><input id="asMaxWin" type="number" inputmode="numeric" value="${s.max_win ?? 10000}">
        <label class="adm-lab">Максимальная ставка в Краше и на Арене, звёзд</label><input id="asMaxBet" type="number" inputmode="numeric" value="${s.max_bet || 10000}">
        <label class="adm-lab">Онлайн-выигрыш больше этой суммы ждёт вашей проверки, звёзд</label><input id="asHold" type="number" inputmode="numeric" value="${s.hold_over || 5000}">
        <label class="adm-lab">Сколько подарков игрок может передать за сутки</label><input id="asTrDay" type="number" inputmode="numeric" value="${s.transfers_day ?? 10}">
      </section>
      <div class="adm-btns"><button data-act="save" class="main">Сохранить</button></div>`;
    const syncR = (v) => { v = Math.max(0, Math.min(100, Math.round(Number(v) || 0))); $("#asRtp").value = v; $("#asRtpN").value = v; $("#asRv").textContent = v + "%"; $("#asEdge").textContent = 100 - v + "%"; };
    $("#asRtp").oninput = () => syncR($("#asRtp").value);
    $("#asRtpN").oninput = () => { if ($("#asRtpN").value !== "") syncR($("#asRtpN").value); };
    body().onclick = async (e) => {
      if (e.target.closest('[data-act="prices"]')) {
        try { const r = await api("POST", "/api/admin/prices/refresh", {}); hap.win(); toast(`Цены обновлены: ${r.count} подарков, данные за ${r.date}`); settings(); } catch (er) { toast("Источник цен недоступен, попробуйте позже"); }
        return;
      }
      if (!e.target.closest('[data-act="save"]')) return;
      const modes = {};
      all("[data-mode]", body()).forEach((i) => { if (i.value.trim() === "") return; const v = Number(i.value); if (v >= 0 && v <= 100) modes[i.dataset.mode] = v / 100; });
      const flags = {};
      all("[data-k]", body()).forEach((i) => (flags[i.dataset.k] = i.checked));
      try {
        await api("POST", "/api/admin/settings", { rtp: Number($("#asRtp").value) / 100, modes, ...flags, star_usd: Number($("#asStar").value) || 0.013, maint_text: $("#asMaint").value, withdraw_note: $("#asWd").value, ref_bonus: Number($("#asRef").value) || 0,
          max_bet: Number($("#asMaxBet").value) || 10000, hold_over: Number($("#asHold").value) || 5000, max_win: Number($("#asMaxWin").value) || 0, bonus_wager: Number($("#asWager").value) || 0, withdraw_min_dep: Number($("#asMinDep").value) || 0, transfers_day: Number($("#asTrDay").value) || 0 });
        hap.win(); toast("Настройки сохранены");
      } catch (er) { fail(er); }
    };
  }

  // поиск в выборе подарка
  document.addEventListener("input", (e) => {
    const i = e.target.closest && e.target.closest(".adm-gq"); if (!i) return;
    const sel = document.getElementById(i.dataset.for); if (sel) sel.innerHTML = giftOptions(i.value);
  });
  A.openAdmin = open;
  const prevBack = A.onBack;
  A.onBack = () => { if (view && view.classList.contains("on")) return close(); if (prevBack) prevBack(); };
  // ссылка из бота ?admin=1 сразу открывает админку
  if (new URLSearchParams(location.search).get("admin") === "1") setTimeout(() => { if (A.isAdmin) open(); else setTimeout(() => A.isAdmin && open(), 2500); }, 1500);
})();
