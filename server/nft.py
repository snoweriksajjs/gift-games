"""NFT-подарки через аккаунт владельца (Telethon): пополнение и автоматический вывод.

Подключение (делает админ во вкладке NFT, один раз): api_id и api_hash с my.telegram.org, телефон аккаунта,
код из Telegram и облачный пароль, если он включён. Сессия хранится файлом на сервере (server/nft_telethon.py),
после входа аккаунт сразу проверяется: сессия жива, это не бот, есть username, подарки и звёзды читаются.
Пополнение и вывод работают, только пока последняя сверка подарков прошла успешно.

Пополнение: игрок дарит NFT-подарок аккаунту. Сервер раз в 30 секунд и по кнопке «Я отправил подарок» читает
подарки аккаунта, находит новый в каталоге по коллекции и кладёт игроку в инвентарь.
Подарки, которые лежали на аккаунте до первой сверки, личные: их не трогаем.

Вывод: в игре подарок одной коллекции один («Plush Pepe»), а модель выпадает случайно при выводе: сервер берёт
случайный подарок этой коллекции из запаса. Свой пополненный подарок игрок забирает обратно именно тот, а за
выигрышем из запаса закрепляется, что подарок коллекции будет, но не его модель. Комиссию Telegram за передачу аккаунт платит звёздами,
игрок возмещает её из игрового баланса. Передать можно только тому, кого аккаунт «знает»: игрок, который дарил
подарок или писал аккаунту.
"""
import json, os, random, threading, time
from concurrent.futures import TimeoutError as WaitTimeout

import bank
import catalog
import nft_telethon as mt

G = {}
SYNC_EVERY = int(os.environ.get("NFT_SYNC_EVERY", "30"))           # сверка подарков аккаунта, секунд
RESOLVE_AFTER = int(os.environ.get("NFT_RESOLVE_AFTER", "60"))     # через сколько секунд разбираем оборванный вывод
PRIZE_SHARE = 0.7                # подарок из запаса идёт в выигрыш, если стоит не меньше 70% суммы (остаток звёздами)
_active = None                   # аккаунт после последней удачной сверки
_last_sync = 0
_checked = {"at": 0, "result": None}      # последняя проверка аккаунта
_sync_err = {"at": 0, "text": ""}
_kick = threading.Event()
_sync_lock = threading.Lock()
_errs, _bal = {}, {"at": 0, "value": None}


def bind(g):
    G.update(g)
    with G["lock"]:
        G["db"].executescript("""
        CREATE TABLE IF NOT EXISTS nft_session (account INTEGER PRIMARY KEY, since INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS nft_stock (owned TEXT PRIMARY KEY, gift TEXT, name TEXT, title TEXT, sender INTEGER, sent INTEGER,
          fee INTEGER, next_at INTEGER, movable INTEGER, inv INTEGER, state TEXT, deposit TEXT, seen INTEGER, raw TEXT);
        CREATE INDEX IF NOT EXISTS nft_stock_gift ON nft_stock (gift, state);
        CREATE TABLE IF NOT EXISTS withdrawals (id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER, gift TEXT, owned TEXT,
          fee INTEGER, status TEXT, error TEXT, created INTEGER, done INTEGER);
        CREATE INDEX IF NOT EXISTS withdrawals_user ON withdrawals (user, id);
        """)
    threading.Thread(target=loop, daemon=True).start()


def err(code, text):
    return G["HttpError"](code, text)


def report(where, e):
    """Ошибка в журнал: одна и та же не чаще раза в 5 минут."""
    key, t = (where, repr(e)[:200]), time.time()
    if t - _errs.get(key, 0) >= 300:
        if len(_errs) > 100:
            _errs.clear()
        _errs[key] = t
        print(f"NFT ({where}):", repr(e)[:300], flush=True)


def account_name():
    return mt.conf().get("username") or str(G["admin"].settings().get("nft_account") or "").lstrip("@")


BLOCKING = ("user", "id", "owner", "status")      # пункты проверки, при которых аккаунтом пользоваться нельзя


def conn():
    """Аккаунт, с которым можно работать: последняя сверка прошла недавно и проверка не нашла запретов."""
    ck = _checked["result"]
    if ck and any(x["level"] == "bad" and x["key"] in BLOCKING for x in ck["items"]):
        return None
    return _active if time.monotonic() - _last_sync < max(120, 3 * SYNC_EVERY) else None


def tg_error(e):
    return str(e)[:200] if isinstance(e, (mt.LoginError, mt.Rejected)) else (type(e).__name__ + ": " + str(e))[:200]


def _bg(fn, *a):
    threading.Thread(target=fn, args=a, daemon=True).start()


def send_to(uid, text, button=True):
    """Сообщение игроку от бота (если он запускал бота; иначе Telegram откажет, и это не страшно)."""
    def go():
        try:
            kw = {"reply_markup": {"inline_keyboard": [[{"text": "Открыть DuckChance", "web_app": {"url": f"{G['SITE']}?v={G['VER']}"}}]]}} if button else {}
            G["tg_call"]("sendMessage", chat_id=uid, text=text, **kw)
        except Exception:
            pass
    _bg(go)


def admins(text):
    for a in G["admin"].ADMINS:
        send_to(a, text, button=False)


def kick():
    """Сверить подарки аккаунта сейчас, не дожидаясь очередной сверки."""
    _kick.set()


# ---------- сверка подарков аккаунта ----------
def describe(og):
    g = og.get("gift") or {}
    gid = catalog.find(g.get("base_name"), (g.get("model") or {}).get("name"), (g.get("backdrop") or {}).get("name"))
    movable = 1 if og.get("can_be_transferred") and not g.get("is_from_blockchain") and not g.get("is_burned") else 0
    return {"gift": gid, "name": g.get("name") or "", "title": f"{g.get('base_name') or 'Подарок'} #{g.get('number') or ''}".strip(" #"),
            "sender": (og.get("sender_user") or {}).get("id"), "fee": int(og.get("transfer_star_count") or 0),
            "next_at": int(og.get("next_transfer_date") or 0) or None, "movable": movable}


def sync():
    global _active, _last_sync
    if not mt.ready():
        _active = None
        return False
    with _sync_lock:
        uid, username, snapshot = mt.call(mt.inventory)
        c = {"user": uid, "username": username}
        now, unknown, owned = int(time.time()), [], {}
        with bank.tx():
            previous = bank.q1("SELECT account, since FROM nft_session LIMIT 1")
            if previous and previous["account"] != uid:
                raise mt.LoginError("Склад в базе принадлежит другому аккаунту")
            since = previous["since"] if previous else now + 1      # всё, что лежало до первой сверки, личное
            bank.ex("INSERT OR IGNORE INTO nft_session (account, since) VALUES (?, ?)", uid, since)
            for msg, og in snapshot.items():
                key = f"mt:{uid}:{msg}"
                if not previous:
                    # подарки, записанные ещё при бизнес-аккаунте: у них другие номера, узнаём по slug
                    old = bank.q1("SELECT owned FROM nft_stock WHERE name=? AND owned NOT LIKE 'mt:%' AND state IN ('stock', 'personal', 'sending')", og["gift"]["name"])
                    if old:
                        bank.ex("UPDATE nft_stock SET owned=? WHERE owned=?", key, old["owned"])
                        bank.ex("UPDATE withdrawals SET owned=? WHERE owned=? AND status='sending'", key, old["owned"])
                owned[key] = og
            rows = {r["owned"]: dict(r) for r in G["db"].execute("SELECT owned, state FROM nft_stock").fetchall()}
            for oid, og in owned.items():
                d = describe(og)
                if oid not in rows:
                    personal = int(og.get("send_date") or 0) < since
                    deposit = None
                    if not personal and d["sender"] and d["sender"] != uid:
                        deposit = "new" if d["gift"] else "unknown"
                        if not d["gift"]:
                            unknown.append(d)
                    G["db"].execute("INSERT INTO nft_stock (owned, gift, name, title, sender, sent, fee, next_at, movable, inv, state, deposit, seen, raw) "
                                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)",
                                    (oid, d["gift"], d["name"], d["title"], d["sender"], int(og.get("send_date") or 0), d["fee"], d["next_at"], d["movable"],
                                     "personal" if personal else "stock", deposit, now, json.dumps(og, ensure_ascii=False)[:6000]))
                else:
                    G["db"].execute("UPDATE nft_stock SET fee=?, next_at=?, movable=?, seen=?, state=CASE WHEN state='gone' THEN 'stock' ELSE state END WHERE owned=?",
                                    (d["fee"], d["next_at"], d["movable"], now, oid))
            for oid, r in rows.items():
                if oid.startswith(f"mt:{uid}:") and oid not in owned and r["state"] in ("stock", "personal"):   # владелец сам передал или продал подарок
                    G["db"].execute("UPDATE nft_stock SET state='gone', seen=? WHERE owned=?", (now, oid))
        _active, _last_sync = c, time.monotonic()
        _sync_err["text"] = ""
        resolve_sending(owned)
    for d in unknown:
        admins(f"Пришёл NFT-подарок {d['title']} от id {d['sender']}, но его коллекции нет в каталоге. Зачислите игроку вручную через выдачи.")
        send_to(d["sender"], f"Подарок {d['title']} получен. Зачислим после ручной проверки.")
    credit_pending()
    return True


def loop():
    time.sleep(3)
    kick()
    while True:
        _kick.wait(SYNC_EVERY)
        _kick.clear()
        try:
            sync()
        except Exception as e:
            _sync_err.update(at=int(time.time()), text=tg_error(e))
            report("сверка", e)


# ---------- пополнение ----------
def credit(r):
    uid = r["sender"]
    with bank.tx():
        if not bank.wallet(uid):          # игрок ещё не открывал приложение: зачислим, когда откроет
            fresh = G["db"].execute("UPDATE nft_stock SET deposit='waiting' WHERE owned=? AND deposit='new'", (r["owned"],)).rowcount
            inv = None
        else:
            if G["db"].execute("UPDATE nft_stock SET deposit='credited' WHERE owned=? AND state='stock' AND deposit IN ('new', 'waiting')", (r["owned"],)).rowcount != 1:
                return
            inv = bank.add_gift(uid, r["gift"], "пополнение NFT-подарком")
            G["db"].execute("UPDATE nft_stock SET inv=? WHERE owned=?", (inv, r["owned"]))
    if inv is None:
        if fresh:
            send_to(uid, f"Подарок {r['title']} получен. Откройте DuckChance, чтобы забрать его.")
        return
    G["admin"].ref_activate(uid)          # пополнение засчитывается для бонуса пригласившему
    g = catalog.get(r["gift"])
    send_to(uid, f"Подарок {r['title']} зачислен" + (f". Цена: {g['price']} ⭐" if g else ""))


def credit_pending(uid=None):
    """Пополнения, которые ещё не дошли до игрока (новые или ждали, пока он откроет приложение)."""
    sql = "SELECT owned, gift, title, sender FROM nft_stock WHERE deposit IN ('new', 'waiting') AND state='stock' AND gift IS NOT NULL"
    for r in G["q"](sql + (" AND sender=?" if uid else ""), *([uid] if uid else [])):
        try:
            credit(r)
        except Exception as e:
            report("зачисление", e)


def credit_user(uid):
    credit_pending(uid)


# ---------- выигрыш подарком из запаса ----------
def prize_from_stock(uid, value):
    """Вызывается внутри транзакции выигрыша: самый дорогой свободный подарок из запаса не дороже суммы.
    Возвращает (подарок каталога, номер в инвентаре) или None."""
    if value <= 0 or not public()["withdraw"]:
        return None
    rows = G["db"].execute("SELECT s.owned, s.gift FROM nft_stock s WHERE s.state='stock' AND COALESCE(s.deposit, '') NOT IN ('new', 'waiting') AND s.movable=1 AND s.gift IS NOT NULL "
                           "AND (s.inv IS NULL OR NOT EXISTS (SELECT 1 FROM inventory i WHERE i.uid=s.inv))").fetchall()
    best = None
    for r in random.sample(rows, len(rows)):        # среди одинаковых по цене берём случайный
        g = catalog.get(r["gift"])
        if g and value * PRIZE_SHARE <= g["price"] <= value and (not best or g["price"] > best[0]["price"]):
            best = (g, r["owned"])
    if not best:
        return None
    g = catalog.get(f"c{best[0]['ci']}.0.0")          # игроку: просто коллекция, модель выпадет при выводе
    inv = bank.add_gift(uid, g["id"], "выигрыш подарком из наличия")
    G["db"].execute("UPDATE nft_stock SET inv=? WHERE owned=?", (inv, best[1]))
    return g, inv


def reserve(inv, gid):
    """Выигранный подарок (апгрейд) закрепляем за игроком, если в запасе есть подарок той же коллекции. Внутри транзакции."""
    ci = catalog.col(gid)
    rows = [r["owned"] for r in free_stock() if catalog.col(r["gift"]) == ci]
    if ci is not None and rows:
        G["db"].execute("UPDATE nft_stock SET inv=? WHERE owned=?", (inv, random.choice(rows)))


STOCK = ("SELECT s.owned, s.gift, s.fee, s.next_at, s.inv, s.sender, s.deposit FROM nft_stock s WHERE s.state='stock' "
         "AND COALESCE(s.deposit, '') NOT IN ('new', 'waiting') AND s.movable=1 AND s.gift IS NOT NULL ")


def free_stock():
    return [dict(r) for r in G["db"].execute(
        STOCK + "AND (s.inv IS NULL OR NOT EXISTS (SELECT 1 FROM inventory i WHERE i.uid=s.inv))").fetchall()]


# ---------- вывод ----------
def availability(uid, now=None):
    """Какие подарки игрока можно вывести: {номер в инвентаре: {"pool", "fee", "at"}}. Под общей блокировкой.
    pool: подарки склада, из которых при выводе случайно выпадет один. Свой пополненный подарок игрок забирает обратно
    именно тот. Закрепление за выигрышем гарантирует, что подарок коллекции будет, но не какая у него модель."""
    now = now or int(time.time())
    items = [dict(r) for r in G["db"].execute("SELECT uid, gift FROM inventory WHERE user=? AND stake IS NULL ORDER BY uid", (uid,)).fetchall()]
    if not items:
        return {}
    pins = {r["inv"]: dict(r) for r in G["db"].execute(
        STOCK + "AND s.inv IN (SELECT uid FROM inventory WHERE user=? AND stake IS NULL)", (uid,)).fetchall()}
    failed = {r["owned"] for r in G["db"].execute("SELECT owned FROM withdrawals WHERE user=? AND status='failed'", (uid,)).fetchall()}
    free = {}
    for s in free_stock():
        free.setdefault(catalog.col(s["gift"]), []).append(s)
    ready = lambda rows: [s for s in rows if not s["next_at"] or s["next_at"] <= now]
    out, taken = {}, {}
    for i in items:
        ci = catalog.col(i["gift"])
        spare, pin = free.get(ci, []), pins.get(i["uid"])
        own = pin and pin["deposit"] == "credited" and pin["sender"] == uid
        if pin and (own or pin["owned"] in failed):   # сорвавшийся вывод повторяем с той же моделью, перевыбрать нельзя
            pool, at = ready([pin]), pin["next_at"]
        elif pin:
            pool, at = ready([pin] + spare), pin["next_at"]
        else:                                     # незакреплённых подарков можно вывести не больше, чем свободных на складе
            n = taken.get(ci, 0)
            if n >= len(spare):
                continue
            taken[ci] = n + 1
            pool = ready(spare)
            later = sorted(s["next_at"] for s in spare if s not in pool)
            if n >= len(pool):
                at, pool = later[n - len(pool)], []
        out[i["uid"]] = {"pool": pool, "fee": max((int(s["fee"] or 0) for s in pool), default=0), "at": None if pool else at}
    return out


def public():
    c = conn()
    return {"account": (c and c.get("username")) or account_name(), "deposit": bool(c and c.get("username")), "withdraw": bool(c)}


def mine(uid):
    with G["lock"]:
        av = availability(uid)
        w = bank.wallet(uid)
        dep = bank.deposit_left(uid)
    left = bank.wager_left(w)
    return {"items": [{"uid": u, "fee": a["fee"], "at": a["at"]} for u, a in av.items()], "wager_left": left, "deposit_left": dep, **public()}


def finish(w):
    with bank.tx():
        if G["db"].execute("UPDATE withdrawals SET status='done', done=? WHERE id=? AND status='sending'", (int(time.time()), w["id"])).rowcount == 1:
            G["db"].execute("UPDATE nft_stock SET state='out' WHERE owned=?", (w["owned"],))


def undo(w, why):
    """Передача не состоялась: подарок обратно в инвентарь, комиссия обратно на баланс."""
    with bank.tx():
        if G["db"].execute("UPDATE withdrawals SET status='failed', error=?, done=? WHERE id=? AND status='sending'",
                           (why[:300], int(time.time()), w["id"])).rowcount != 1:
            return False
        inv = bank.add_gift(w["user"], w["gift"], "вывод не состоялся, подарок вернулся")
        G["db"].execute("UPDATE nft_stock SET state='stock', inv=? WHERE owned=? AND state='sending'", (inv, w["owned"]))
        if w["fee"]:
            bank.move(w["user"], int(w["fee"]), "возврат комиссии за вывод")
    return True


def resolve_sending(owned):
    """Вывод, который оборвался на середине (перезапуск, обрыв связи): подарок ушёл, если у него новый владелец — игрок.
    Если подарок всё ещё на аккаунте, оставляем «отправляется»: Telegram мог ещё не провести оплату комиссии,
    такой вывод админ разбирает сам по истории передач."""
    for w in G["q"]("SELECT * FROM withdrawals WHERE status='sending' AND created<?", int(time.time()) - RESOLVE_AFTER):
        if w["owned"] in owned:
            continue
        stock = bank.q1("SELECT name FROM nft_stock WHERE owned=?", w["owned"])
        try:
            if stock and stock["name"] and mt.call(mt.owner, stock["name"]) == w["user"]:
                finish(w)
        except Exception as e:
            report("проверка вывода", e)


def write_first(why):
    t = why.lower()
    return any(x in t for x in ("peer", "chat", "active", "24", "user_not", "privacy"))


def checking(uid, e):
    report("вывод", e)
    kick()
    with G["lock"]:
        return {"checking": True, "state": bank.state(uid)}


def withdraw(uid, body):
    with _sync_lock:              # сверка и вывод не идут одновременно: иначе сверка увидит подарок «на полпути»
        return _withdraw(uid, body)


def _withdraw(uid, body):
    c = conn()
    if not c:
        raise err(503, "withdraw off")
    G["limit"](uid, "withdraw", 6, 60)
    inv_uid = body.get("uid")
    if isinstance(inv_uid, bool) or not isinstance(inv_uid, int):
        raise err(400, "bad gift")
    now = int(time.time())
    with bank.tx():
        w = bank.need(uid)
        # свой подарок, который игрок сам пополнил, можно забрать всегда
        own = bank.q1("SELECT 1 x FROM nft_stock WHERE inv=? AND sender=? AND deposit='credited' AND state='stock'", inv_uid, uid)
        if not own and bank.wager_left(w):
            raise err(403, "wager")
        if not own and bank.deposit_left(uid):
            raise err(403, f"deposit:{bank.deposit_left(uid)}")
        item = bank.q1("SELECT uid, gift, stake FROM inventory WHERE uid=? AND user=?", inv_uid, uid)
        if not item or item["stake"]:
            raise err(409, "gift not yours")
        a = availability(uid, now).get(inv_uid)
        if not a:
            raise err(409, "not in stock")
        if a["at"]:
            raise err(409, f"later:{a['at']}")
        cap = body.get("fee")                 # комиссия, на которую согласился игрок: дороже не берём
        pool = a["pool"] if isinstance(cap, bool) or not isinstance(cap, int) else [s for s in a["pool"] if int(s["fee"] or 0) <= cap]
        if not pool:
            raise err(409, "not in stock")
        pick = random.choice(pool)
        st = bank.q1("SELECT owned, gift, name, title, fee, raw FROM nft_stock WHERE owned=? AND state='stock'", pick["owned"])
        fee = int(st["fee"] or 0)
        if fee and (star_balance(c) or 0) < fee:      # комиссию платит аккаунт: без звёзд Telegram откажет
            low_stars(fee)
            raise err(503, "no stars")
        if fee:
            bank.move(uid, -fee, f"комиссия Telegram за вывод {st['title']}")
        bank.ex("DELETE FROM inventory WHERE uid=? AND user=?", inv_uid, uid)
        bank.ex("INSERT INTO ledger (user, delta, reason, at) VALUES (?, 0, ?, ?)", uid, f"-{item['gift']} вывод в Telegram ({st['title']})", now)
        bank.ex("UPDATE nft_stock SET state='sending', inv=NULL WHERE owned=?", st["owned"])
        wid = bank.ex("INSERT INTO withdrawals (user, gift, owned, fee, status, created) VALUES (?, ?, ?, ?, 'sending', ?)",
                      uid, item["gift"], st["owned"], fee, now).lastrowid
    rec = {"id": wid, "user": uid, "gift": item["gift"], "owned": st["owned"], "fee": fee}
    try:
        mt.call(mt.transfer, st["owned"].split(":")[-1], uid, fee)
    except mt.Rejected as e:              # Telegram отказал до передачи: возвращаем подарок и комиссию
        why = str(e)
        undo(rec, why)
        print("Вывод не прошёл:", uid, st["title"], why, flush=True)
        raise err(409, "write first" if write_first(why) else f"telegram: {why[:160]}")
    except Exception as e:                # ответ неясен или обрыв связи: подарок мог уйти, ждём сверку
        return checking(uid, e)
    finish(rec)
    _bal["at"] = 0                        # после передачи звёзд на аккаунте стало меньше
    with G["lock"]:
        return {"ok": True, "title": st["title"], "name": st["name"], "model": model_of(st), "fee": fee, "state": bank.state(uid)}


def model_of(st):
    """Какая модель выпала: из данных Telegram о подарке."""
    try:
        return ((json.loads(st["raw"] or "{}").get("gift") or {}).get("model") or {}).get("name") or ""
    except ValueError:
        return ""


_low = {"at": 0}


def low_stars(fee):
    """Напомнить админу пополнить звёзды аккаунта: не чаще раза в час."""
    if time.time() - _low["at"] > 3600:
        _low["at"] = time.time()
        admins(f"Игрок хотел вывести подарок, но на аккаунте подарков не хватает звёзд на комиссию Telegram ({fee}). Пополните звёзды на аккаунте @{account_name()}.")


# ---------- админка ----------
def star_balance(c):
    if not c:
        return None
    if time.time() - _bal["at"] > 60:
        try:
            _bal["value"] = mt.call(mt.balance)
        except Exception as e:
            report("баланс", e)
        _bal["at"] = time.time()
    return _bal["value"]


def owner_account():
    r = G["q1"]("SELECT account FROM nft_session LIMIT 1")
    return r["account"] if r else None


def allow_account(new_id):
    """Можно ли подключить аккаунт new_id. Другой аккаунт можно, только если на складе прежнего нет подарков игроков."""
    with G["lock"]:
        prev = G["db"].execute("SELECT account FROM nft_session LIMIT 1").fetchone()
        if not prev or prev["account"] == new_id:
            return
        busy = G["db"].execute("SELECT COUNT(*) FROM nft_stock WHERE state IN ('stock', 'sending') AND owned LIKE ?",
                               (f"mt:{prev['account']}:%",)).fetchone()[0]
        if busy:
            raise mt.LoginError(f"На складе {busy} подарков прежнего аккаунта (id {prev['account']}). Сначала переключите их в личные "
                                f"или дождитесь выводов, потом подключайте другой аккаунт")
        G["db"].execute("UPDATE nft_stock SET state='gone' WHERE owned LIKE ? AND state='personal'", (f"mt:{prev['account']}:%",))
        G["db"].execute("DELETE FROM nft_session")


def run_check():
    """Проверить аккаунт и запомнить результат для вкладки NFT."""
    try:
        r = mt.call(mt.check, owner_account(), timeout=60)
    except Exception as e:
        r = {"ok": False, "items": [{"key": "session", "level": "bad", "text": "Проверка не завершилась: " + tg_error(e)}], "me": None}
    _checked.update(at=int(time.time()), result=r)
    if r.get("me") and r["me"].get("stars") is not None:
        _bal.update(at=time.time(), value=r["me"]["stars"])
    return r


def wallet_view():
    c = mt.conf()
    return {"installed": mt.installed(), "ready": mt.ready(),
            "account": {"id": c.get("account_id"), "username": c.get("username") or "", "name": c.get("name") or "",
                        "phone": c.get("phone") or "", "connected": c.get("connected")} if c.get("account_id") else None,
            "api_id": c.get("api_id"), "api_hash": ("•" * 8 + str(c["api_hash"])[-4:]) if c.get("api_hash") else "",
            "login": mt.login_step(), "check": _checked["result"], "checked_at": _checked["at"],
            "sync_error": _sync_err["text"], "owner": owner_account()}


def admin_view():
    c = conn()
    stock = G["q"]("SELECT owned, gift, name, title, sender, sent, fee, next_at, movable, inv, state, deposit FROM nft_stock "
                   "WHERE state IN ('stock', 'personal', 'sending') ORDER BY sent DESC LIMIT 300")
    for s in stock:
        g = catalog.get(s["gift"]) if s["gift"] else None
        s["price"] = g["price"] if g else None
    counts = {r["state"]: r["n"] for r in G["q"]("SELECT state, COUNT(*) n FROM nft_stock GROUP BY state")}
    wd = G["q"]("SELECT id, user, gift, owned, fee, status, error, created, done FROM withdrawals ORDER BY id DESC LIMIT 40")
    deps = G["q"]("SELECT owned, title, sender, sent, deposit FROM nft_stock WHERE deposit IS NOT NULL ORDER BY sent DESC LIMIT 40")
    return {"conn": c, "active": bool(c), "account": account_name(), "balance": star_balance(c), "wallet": wallet_view(),
            "stock": stock, "counts": counts, "withdrawals": wd, "deposits": deps, **public()}


def _connected(uid, r):
    """Вход прошёл: проверить аккаунт, сверить подарки и показать username игрокам."""
    global _active
    _active = None
    G["admin"].log(uid, "nft_login", {"account": r.get("id"), "username": r.get("username")})
    if r.get("username"):
        G["run"]("INSERT INTO settings (key, value) VALUES ('nft_account', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                 json.dumps(r["username"]))
    run_check()
    try:
        sync()
    except Exception as e:
        _sync_err.update(at=int(time.time()), text=tg_error(e))
        report("сверка", e)


def wallet_action(uid, act, body):
    """Вход в аккаунт подарков из админки: код, облачный пароль, проверка, отключение."""
    global _active
    if act in ("login", "code", "password"):
        G["limit"](uid, "nftlogin", 12, 600)
    if act != "check" and not mt.installed():
        raise err(409, "На сервере не установлен Telethon: pip install -r requirements.txt")
    try:
        if act == "login":
            api_id, api_hash = str(body.get("api_id") or "").strip(), str(body.get("api_hash") or "").strip()
            phone = "+" + "".join(ch for ch in str(body.get("phone") or "") if ch.isdigit())
            cur = mt.conf()
            if not api_hash and cur.get("api_hash") and api_id == str(cur.get("api_id")):
                api_hash = cur["api_hash"]                # api_hash уже сохранён: заново вводить не нужно
            if not api_id.isdigit() or not (5 <= len(api_id) <= 12):
                raise mt.LoginError("api_id: число с my.telegram.org")
            if len(api_hash) != 32 or any(ch not in "0123456789abcdef" for ch in api_hash.lower()):
                raise mt.LoginError("api_hash: 32 знака с my.telegram.org")
            if not (8 <= len(phone) <= 16):
                raise mt.LoginError("Номер телефона полностью, с кодом страны: +79991234567")
            mt.call(mt.login_start, int(api_id), api_hash.lower(), phone)
            G["admin"].log(uid, "nft_login_code", {"phone": mt.mask_phone(phone)})
        elif act == "code":
            code = "".join(ch for ch in str(body.get("code") or "") if ch.isdigit())
            if not 4 <= len(code) <= 8:
                raise mt.LoginError("Код из Telegram: 5 цифр")
            r = mt.call(mt.login_code, code, allow_account)
            if r and r.get("step") == "done":
                _connected(uid, r)
        elif act == "password":
            pw = str(body.get("password") or "")
            if not pw or len(pw) > 256:
                raise mt.LoginError("Введите облачный пароль")
            r = mt.call(mt.login_password, pw, allow_account)
            if r and r.get("step") == "done":
                _connected(uid, r)
        elif act == "cancel":
            mt.call(mt.login_cancel)
        elif act == "check":
            run_check()
        elif act == "logout":
            mt.call(mt.logout)
            _active = None
            _checked.update(at=0, result=None)
            G["admin"].log(uid, "nft_logout", {})
        else:
            raise err(404, "not found")
    except mt.LoginError as e:
        raise err(409, str(e))
    except WaitTimeout:
        raise err(504, "Telegram долго не отвечает, попробуйте ещё раз")
    return admin_view()


def handle(method, p, uid, body, query, now):
    if not p or p[0] != "nft":
        return None
    a = p[1:]
    if a == ["mine"] and method == "GET":
        return mine(uid)
    if a == ["withdraw"] and method == "POST":
        return withdraw(uid, body)
    if a == ["sync"] and method == "POST":      # «Я отправил подарок»: проверить сразу
        G["limit"](uid, "nftsync", 6, 60)
        kick()
        return {"ok": True}
    if a and a[0] == "admin":
        if uid not in G["admin"].ADMINS:
            raise err(403, "admins only")
        if a == ["admin"] and method == "GET":
            return admin_view()
        if a == ["admin", "sync"] and method == "POST":
            try:
                if not sync():
                    raise mt.LoginError("Аккаунт подарков не подключён")
            except Exception as e:
                _sync_err.update(at=int(time.time()), text=tg_error(e))
                raise err(502, f"telegram: {tg_error(e)}")
            return admin_view()
        if len(a) == 3 and a[1] == "wallet" and method == "POST":
            return wallet_action(uid, a[2], body)
        if a == ["admin", "state"] and method == "POST":
            st, oid = body.get("state"), str(body.get("owned") or "")
            if st not in ("stock", "personal"):
                raise err(400, "bad state")
            with G["lock"]:
                n = G["db"].execute("UPDATE nft_stock SET state=? WHERE owned=? AND state IN ('stock', 'personal') "
                                    "AND (inv IS NULL OR NOT EXISTS (SELECT 1 FROM inventory i WHERE i.uid=nft_stock.inv))", (st, oid)).rowcount
            if n != 1:
                raise err(409, "cannot change")
            G["admin"].log(uid, "nft_state", {"owned": oid, "state": st})
            return admin_view()
    raise err(404, "not found")
