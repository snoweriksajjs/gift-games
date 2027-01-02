(() => {
  "use strict";
  const A = window.App, { $, all, STAR, fmt, fmtS, pct, xf } = A;
  const MAX_CHANCE = 0.8, MIN_CHANCE = 0.01;
  const targetSheet = $("#targetSheet"), shopGrid = $("#shopGrid"), shopSearch = $("#shopSearch"), shopSort = $("#shopSort"), priceSeg = $("#priceSeg"), xSeg = $("#xSeg");
  let dial, target = null, gotId = null, activePreset = null, priceRange = "all", xRange = "all", spinning = false;
  // Полосы иксов от ставки: цена цели = ставка × икс
  const X_BANDS = { "1.5": [1, 1.75], 2: [1.75, 2.5], 3: [2.5, 4], 5: [4, 7.5], 10: [7.5, 15], 20: [15, Infinity] };
  const shortPct = (c) => (c >= 0.1 ? Math.round(c * 100) : (Math.round(c * 1000) / 10)).toString().replace(".", ",") + "%";

  // Страйк (как в server/bank.py): в 10% оборотов в зоне шанса сектор с уткой. Попали — ×1 (подарок вдвое дороже цели),
  // дальше каждый оборот с шансом 40% удваивает ещё раз, промах — забираете последний. Ожидаемая стоимость страйка
  // вычитается из обычного шанса, поэтому отдача апгрейда та же.
  const STRIKE = { show: 0.1, p: 0.4, max: 8, wMin: 0.03, wMax: 0.08, minChance: 0.08 };
  // потолок выигрыша за раунд из админки считается без ставки (как в server/bank.py): дороже него только то, что лежит на складе
  const topWin = () => (A.live && A.live.max_win) || Infinity;
  const allowed = (g) => g.price - A.stakeValue() <= topWin() || ((A.live && A.live.big_stock) || []).includes(g.ci);
  const maxPrice = () => Math.min(topWin(), A.Cat ? A.Cat.maxPrice() : 0);
  const strikeKmax = (price) => { let k = 0; while (k < STRIKE.max && price * 2 ** (k + 1) <= maxPrice()) k++; return k; };
  const strikeMult = (kmax) => {
    if (kmax < 1) return 1;
    let ev = 0;
    for (let k = 1; k < kmax; k++) ev += STRIKE.p ** (k - 1) * (1 - STRIKE.p) * 2 ** k;
    return ev + STRIKE.p ** (kmax - 1) * 2 ** kmax;
  };
  const strikeChance = (base, price) => {
    const kmax = strikeKmax(price);
    if (kmax < 1 || base < STRIKE.minChance) return base;
    const extra = STRIKE.show * (strikeMult(kmax) - 1);
    let ch = base;
    for (let i = 0; i < 30; i++) {
      const wm = Math.min(STRIKE.wMax, ch * 0.5), ew = wm >= STRIKE.wMin ? (STRIKE.wMin + wm) / 2 : 0;
      ch = Math.max(base * 0.5, base - extra * ew);
    }
    return ch;
  };
  const baseChance = (v, price) => Math.min(MAX_CHANCE, (v / price) * A.rtp("classic"));
  const chanceFor = (v, price) => strikeChance(baseChance(v, price), price);
  const chance = () => {
    const v = A.stakeValue();
    if (!target || v <= 0) return 0;
    return chanceFor(v, A.byId[target].price);
  };

  // есть ли для ставки хоть одна цель: дороже её, в пределах потолка и с шансом от 1%
  const hasTarget = (v) => !A.Cat || A.Cat.sorted().some((g) => g.price > v && allowed(g) && baseChance(v, g.price) >= MIN_CHANCE);

  let shopLimit = 120;
  function renderShop() {
    if (A.sheet !== targetSheet) return;
    const q = shopSearch.value.trim().toLowerCase(), dir = shopSort.value === "asc" ? 1 : -1, v = A.stakeValue();
    xSeg.hidden = !(v > 0); priceSeg.hidden = v > 0;
    let lo, hi;
    if (v > 0) {
      // Только цели, которые реально можно взять: дороже ставки и шанс от 1%
      const maxP = Math.floor(v * A.rtp("classic") / MIN_CHANCE) + 1, [a, b] = X_BANDS[xRange] || [1, Infinity];
      lo = Math.max(Math.floor(v) + 1, Math.ceil(v * a)); hi = Math.min(maxP, v * b);
      all("button", xSeg).forEach((x) => {
        const band = X_BANDS[x.dataset.x], i = $("i", x); if (!band || !i) return;
        const c = chanceFor(v, v * Number(x.dataset.x));
        i.textContent = (x.dataset.x === "20" ? "≤" : "") + shortPct(c);
      });
    } else {
      [lo, hi] = priceRange === "all" ? [0, Infinity] : priceRange.split("-").map((x) => (x === "" ? Infinity : Number(x)));
    }
    const { items: shown, total } = A.Cat.search({ q, lo, hi, dir, limit: shopLimit, ok: allowed });
    const opt = (s) => {
      if (!(v > 0)) return {};
      const c = chanceFor(v, s.price);
      return { badge: xf(s.price / v), rib: shortPct(c), label: `, ${xf(s.price / v)}, шанс ${pct(c)}` };
    };
    shopGrid.innerHTML = total
      ? shown.map((s) => A.tile(s, target === s.id ? "sel" : "", `data-id="${s.id}"`, opt(s))).join("")
        + (total > shown.length ? `<button class="shop-more" data-more>Показать ещё · всего ${A.fmt(total)}</button>` : "")
      : `<div class="empty">${v > 0 && !hasTarget(v) ? "Для этой ставки нет цели" : v > 0 && !q ? "Нет подарков с таким множителем" : "Ничего не нашлось"}</div>`;
  }

  function render(keepResult) {
    const ch = chance(), v = A.stakeValue(), t = target && A.byId[target];
    const out = target || gotId;
    $("#outBody").innerHTML = out ? `<span class="pile">${A.chip(A.byId[out])}</span>` : `<span class="slot-add">+</span>`;
    $("#outSlot").classList.toggle("got", !target && !!gotId);
    $("#outLabel").textContent = !target && gotId ? "Получен" : "Цель";
    $("#outSum").textContent = fmtS(out ? A.byId[out].price : 0);
    all("#mults button").forEach((b) => b.classList.toggle("on", b.textContent === activePreset));
    $("#multVal").textContent = t && v ? xf(t.price / v) : "—";
    $("#winVal").innerHTML = t && v && t.price > v ? `+${fmtS(t.price - v)} ${STAR}` : "—";
    if (!keepResult) {
      dial.setBonus(null); dial.setStrike(false);
      dial.setZone(ch); dial.setChance(ch); dial.setGift(t || null); dial.mark(null);
      dial.setText(null, t ? "шанс" : "Выберите цель");
    }
    const ok = t && v > 0 && t.price > v && allowed(t) && baseChance(v, t.price) >= MIN_CHANCE;
    A.setCta({
      html: spinning ? "Крутится" : ok ? `Апгрейд за ${STAR}${fmt(v)}` : !v ? "Выберите ставку" : !hasTarget(v) ? "Для этой ставки нет цели" : !t ? "Выберите подарок-цель" : t.price <= v ? "Выберите цель дороже ставки" : !allowed(t) ? "Выберите цель дешевле" : "Шанс меньше 1%, выберите цель дешевле",
      disabled: !ok || spinning, fn: act,
    });
  }

  async function act() {
    if (spinning) return;
    const tgt = A.byId[target], body = { ...A.stakeBody(), target };
    spinning = true; A.busy = true;
    $("#mode-classic .stake-slot").classList.add("loading");
    render(true);
    let r;
    try { r = await A.money("/api/w/play/classic", body); }
    catch (e) {
      spinning = false; A.busy = false; $("#mode-classic .stake-slot").classList.remove("loading");
      A.toast(A.moneyErr(e)); if (A.syncWallet) A.syncWallet(); return render();
    }
    A.spendLocal(body);
    const round = r.round, ch = r.chance, win = r.win, bet = r.bet, st = r.strike;
    const entry = { mode: "classic", win, bet, id: tgt.id, mult: tgt.price / bet, ...round,
      text: `Апгрейд, шанс ${pct(ch)}. Для выигрыша нужно число меньше ${(ch * 100).toFixed(3).replace(".", ",")}` +
        (r.bonus ? `. Сектор страйка: от ${(r.bonus.from * 100).toFixed(3).replace(".", ",")} до ${(r.bonus.to * 100).toFixed(3).replace(".", ",")}` : "") +
        (st ? `. Страйк ×${st.mult}` : "") };
    A.log(entry, true);
    dial.setZone(ch); dial.setText(null, "крутится");
    dial.setStrike(false); dial.setBonus(r.bonus || null, ch);
    if (r.bonus) A.hap.coin();
    window.scrollTo({ top: 0, behavior: "smooth" });
    await dial.spin(round.roll, ch);
    if (st) return strikeRun(r, tgt, entry);

    dial.mark(win ? "win" : "lose");
    dial.setText(null, win ? "ваш" : "мимо");
    spinning = false; A.busy = false;
    $("#mode-classic .stake-slot").classList.remove("loading");
    A.applyServer(r.state);
    A.logShow(entry);
    if (win) {
      target = null; gotId = tgt.id; activePreset = null;
      A.showPrize({ gift: tgt, uid: r.uid, sub: xf(tgt.price / bet) });
    } else {
      A.showMiss("Не выпало", `−${fmt(bet)} ${STAR}`);
    }
    A.renderStake(); render(true);
  }

  // Страйк: «СТРИК», круг фиолетовый, каждый удачный оборот удваивает приз, промах — забираете последний
  const wait = (ms) => new Promise((res) => setTimeout(res, A.state().fast === 2 ? Math.min(ms, 150) : ms));
  async function strikeRun(r, tgt, entry) {
    const st = r.strike, base = st.base;
    const giftAt = (k) => A.Cat.best ? A.Cat.best(base * 2 ** k) : null;
    const show = (k, label) => {
      const g = giftAt(k);
      dial.setText(`×${k}`, label);
      if (g) { dial.setGift(g); $("#outBody").innerHTML = `<span class="pile">${A.chip(g)}</span>`; $("#outSum").textContent = fmtS(g.price); }
      $("#multVal").textContent = xf((base * 2 ** k) / r.bet);
      $("#winVal").innerHTML = `+${fmtS(base * 2 ** k - r.bet)} ${STAR}`;
    };
    dial.mark("win"); A.hap.win();
    dial.setText("СТРИК", "попали в утку!");
    dial.root.classList.add("strike-hit");
    await wait(1100);
    dial.root.classList.remove("strike-hit");
    dial.setBonus(null); dial.setStrike(true); dial.mark(null);
    let k = 1;
    show(k, "подарок вдвое дороже");
    await wait(900);
    for (const s of st.steps) {
      dial.setZone(st.chance); dial.setText(`×${k}`, "крутится");
      await dial.spin(s.round.roll, st.chance, { turns: 4, dur: A.state().fast ? 1200 : 2600 });
      if (s.win) { k++; A.hap.coin(); dial.root.classList.add("strike-hit"); show(k, "ещё удвоение!"); await wait(700); dial.root.classList.remove("strike-hit"); }
      else { dial.mark("lose"); dial.setText(`×${k}`, "стрик закончился"); await wait(700); }
    }
    spinning = false; A.busy = false;
    $("#mode-classic .stake-slot").classList.remove("loading");
    dial.setStrike(false); dial.mark("win"); dial.setText("Победа", `страйк ×${k}`);
    A.applyServer(r.state);
    A.logShow(entry);
    const g = st.prize.gift && A.byId[st.prize.gift];
    target = null; gotId = g ? g.id : null; activePreset = null;
    A.confetti && A.confetti(["#9b5cff", "#ffc531", "#ffffff", "#5ab8ff"], 140);
    A.showPrize({ gift: g || null, uid: st.prize.uid, stars: st.prize.stars, sub: `Страйк ×${k} · ${xf((base * 2 ** k) / r.bet)}` });
    A.renderStake(); render(true);
  }

  A.registerMode("classic", {
    chanceFor, MAX_CHANCE,
    init() {
      dial = new A.Dial($("#dialClassic"));
      $("#outSlot").addEventListener("click", () => A.openSheet(targetSheet));
      targetSheet.addEventListener("sheet:open", () => { targetSheet.hidden = false; shopLimit = 120; setTimeout(renderShop, 0); });
      shopGrid.addEventListener("click", (e) => {
        if (e.target.closest("[data-more]")) { shopLimit += 120; A.hap.soft(); return renderShop(); }
        const c = e.target.closest("[data-id]"); if (spinning || !c || A.pressed) return;
        target = c.dataset.id; gotId = null; activePreset = null;
        A.hap.select(); A.closeSheet(); render();
      });
      let searchT = null;
      shopSearch.addEventListener("input", () => { clearTimeout(searchT); searchT = setTimeout(() => { shopLimit = 120; renderShop(); }, 250); });
      shopSort.addEventListener("change", () => { shopLimit = 120; renderShop(); });
      priceSeg.addEventListener("click", (e) => {
        const b = e.target.closest("[data-r]"); if (!b) return;
        priceRange = b.dataset.r; shopLimit = 120;
        all("button", priceSeg).forEach((x) => x.classList.toggle("on", x === b));
        renderShop();
      });
      xSeg.addEventListener("click", (e) => {
        const b = e.target.closest("[data-x]"); if (!b) return;
        xRange = b.dataset.x === xRange ? "all" : b.dataset.x; shopLimit = 120;
        all("button", xSeg).forEach((x) => x.classList.toggle("on", x.dataset.x === xRange));
        A.hap.select(); shopGrid.closest(".sheet-body").scrollTop = 0;
        renderShop();
      });
      $("#mults").addEventListener("click", (e) => {
        const b = e.target.closest("[data-m], [data-chance]"); if (!b || spinning) return;
        const v = A.stakeValue(); if (!v) return A.toast("Сначала выберите ставку");
        const requestedChance = Number(b.dataset.chance) / 100;
        const want = requestedChance ? v * A.rtp("classic") / requestedChance : v * Number(b.dataset.m);
        const best = A.Cat.near(want, v, allowed);
        if (!best) return A.toast("Нет подарка дороже ставки");
        const real = best.price / v, m = Number(b.dataset.m);
        if (chanceFor(v, best.price) < MIN_CHANCE) return A.toast("Нет подходящей цели с шансом от 1%");
        if (!requestedChance && (real > m * 1.6 || real < m / 1.6)) return A.toast(`Подарка около ×${String(m).replace(".", ",")} нет: ближайший даёт ${xf(real)}. Выберите цель вручную`);
        if (!requestedChance && Math.abs(real / m - 1) > 0.15) A.toast(`Ближайшая цель даёт ${xf(real)}`);
        target = best.id; gotId = null; activePreset = b.textContent;
        if (requestedChance && Math.abs(chanceFor(v, best.price) - requestedChance) >= 0.005) {
          A.toast(`Подобрана цель с шансом ${pct(chanceFor(v, best.price))}`);
        }
        A.hap.select(); render();
      });
      const NAMES = ["Обычно", "Быстро", "Мгновенно"];
      const sync = () => {
        const f = Number(A.state().fast) || 0;
        all("[data-fast]").forEach((i) => (i.checked = f > 0));
        all("[data-fast-label]").forEach((l) => (l.textContent = NAMES[f]));
      };
      all("[data-fast]").forEach((i) => i.addEventListener("change", () => {
        A.state().fast = ((Number(A.state().fast) || 0) + 1) % 3; A.save(); sync(); A.hap.select();
        A.playDuck($(".duck", i.closest(".stat")), false);
      }));
      sync();
    },
    enter() { render(); },
    onStake() {
      if (spinning) return;
      if (target && (A.byId[target].price <= A.stakeValue() || !allowed(A.byId[target]))) target = null;
      if (A.stakeValue() > 0) gotId = null;
      activePreset = null;
      render(); renderShop();
    },
  });
})();
