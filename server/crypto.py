"""Пополнение звёзд криптовалютой через @CryptoBot (Crypto Pay API), @xRocket (xRocket Pay API) и кошелёк Keeper (бывший Tonkeeper).

Keeper: игрок переводит TON на кошелёк владельца с комментарием DC-<номер счёта>. Ссылка app.tonkeeper.com/transfer
открывает готовый перевод в Keeper, а адрес, сумму и комментарий можно скопировать в любой TON-кошелёк.
Оплату находим по входящим переводам кошелька через публичный tonapi.io (сумма не меньше счёта и тот же комментарий).
Курс TON к доллару берём там же. Принимаем только TON: у ссылок на перевод USDT комментарий не задокументирован.

Как это работает: игрок выбирает, сколько звёзд купить, сервер создаёт счёт в долларах (CryptoBot) или в USDT (xRocket)
по курсу из настройки star_usd и отдаёт ссылку на оплату. Игрок платит в боте, сервер раз в 20 секунд и по запросу
приложения проверяет счёт и, когда он оплачен, зачисляет звёзды той же выдачей, что и оплата звёздами Telegram
(admin.record_payment: повтор той же оплаты не зачисляется).

Ключи приложений вводит админ во вкладке «Настройки»: CryptoBot → Crypto Pay → Create App → API Token;
xRocket → Pay API → приложение → API Version: Current → API Token. Ключи лежат в pay_wallet.json рядом с сервером
(или в PAY_DIR), права 0600, в базу и её копии не попадают, в админку возвращаются скрытыми.
"""
import json, math, os, threading, time, urllib.error, urllib.parse, urllib.request

G = {}
DIR = os.environ.get("PAY_DIR") or os.path.dirname(os.path.abspath(__file__))
CONF = os.path.join(DIR, "pay_wallet.json")
CHECK_EVERY = int(os.environ.get("PAY_CHECK_EVERY", "20"))
LIFETIME = 3600                      # счёт живёт час
MIN_STARS, MAX_STARS = 50, 1_000_000
PACKS = [100, 250, 500, 1000, 2500, 5000]
PROVIDERS = {
    "cryptobot": {"name": "CryptoBot", "main": "https://pay.crypt.bot", "test": "https://testnet-pay.crypt.bot"},
    "xrocket": {"name": "xRocket", "main": "https://pay.api.xrocket.exchange", "test": "https://pay.api.testnet.xrocket.exchange"},
    "keeper": {"name": "Keeper", "main": "https://tonapi.io", "test": "https://testnet.tonapi.io"},
}
KEEPER_LIFETIME = 2 * 3600           # счёт в TON ждём дольше: перевод в блокчейне иногда идёт несколько минут
_rate = {"at": 0, "usd": None}
# Адреса API можно подменить для проверки на своём компьютере: PAY_API_CRYPTOBOT, PAY_API_XROCKET
for _k, _p in PROVIDERS.items():
    _o = os.environ.get("PAY_API_" + _k.upper())
    if _o:
        _p["main"] = _p["test"] = _o.rstrip("/")
_kick = threading.Event()
_errs = {}


def bind(g):
    G.update(g)
    with G["lock"]:
        G["db"].executescript("""
        CREATE TABLE IF NOT EXISTS crypto_invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER, provider TEXT, ext TEXT,
          stars INTEGER, usd TEXT, status TEXT, url TEXT, created INTEGER, paid INTEGER, paid_with TEXT, error TEXT, amount TEXT);
        CREATE INDEX IF NOT EXISTS crypto_invoices_status ON crypto_invoices (status, created);
        CREATE INDEX IF NOT EXISTS crypto_invoices_user ON crypto_invoices (user, id);
        """)
        cols = {r[1] for r in G["db"].execute("PRAGMA table_info(crypto_invoices)").fetchall()}
        if "amount" not in cols:
            G["db"].execute("ALTER TABLE crypto_invoices ADD COLUMN amount TEXT")
    threading.Thread(target=loop, daemon=True).start()


def err(code, text):
    return G["HttpError"](code, text)


def report(where, e):
    key, t = (where, repr(e)[:200]), time.time()
    if t - _errs.get(key, 0) >= 300:
        if len(_errs) > 100:
            _errs.clear()
        _errs[key] = t
        print(f"Крипта ({where}):", repr(e)[:300], flush=True)


# ---------- ключи ----------
def conf():
    try:
        with open(CONF, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _write_conf(d):
    tmp = CONF + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False)
    os.replace(tmp, CONF)


def on(provider):
    c = conf().get(provider) or {}
    return bool(c.get("raw") if provider == "keeper" else c.get("token")) and c.get("enabled", True)


def star_usd():
    try:
        return max(0.001, float(G["admin"].settings().get("star_usd") or 0.013))
    except (TypeError, ValueError):
        return 0.013


def usd_for(stars):
    """Цена в долларах, с округлением вверх до цента."""
    return math.ceil(stars * star_usd() * 100 - 1e-9) / 100


# ---------- запросы к платёжкам ----------
class PayError(Exception):
    pass


def _http(method, url, headers, body=None, timeout=15):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", "Accept": "application/json",
                                                                       "User-Agent": "DuckChance", **headers})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        try:
            j = json.loads(e.read().decode("utf-8", "ignore") or "{}")
        except ValueError:
            j = {}
        raise PayError(_why(j) or f"HTTP {e.code}") from e
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise PayError("нет связи с платёжкой") from e


def _why(j):
    if isinstance(j.get("error"), dict):          # CryptoBot: {"ok": false, "error": {"code", "name"}}
        return str(j["error"].get("name") or j["error"].get("code"))
    return str(j.get("detail") or j.get("title") or j.get("message") or "")   # xRocket: problem details


def _base(provider):
    c = conf().get(provider) or {}
    p = PROVIDERS[provider]
    return (p["test"] if c.get("testnet") else p["main"]), c.get("token") or ""


def cb_call(method, params=None, token=None, testnet=None):
    base, tok = _base("cryptobot")
    if token is not None:
        tok, base = token, PROVIDERS["cryptobot"]["test" if testnet else "main"]
    r = _http("POST", f"{base}/api/{method}", {"Crypto-Pay-API-Token": tok}, params or {})
    if not r.get("ok"):
        raise PayError(_why(r) or "CryptoBot ответил ошибкой")
    return r["result"]


def xr_call(method, path, body=None, token=None, testnet=None):
    base, tok = _base("xrocket")
    if token is not None:
        tok, base = token, PROVIDERS["xrocket"]["test" if testnet else "main"]
    return _http(method, f"{base}/api/v1/{path}", {"Authorization": f"Bearer {tok}"}, body)


def ton_api(path):
    base = PROVIDERS["keeper"]["test" if (conf().get("keeper") or {}).get("testnet") else "main"]
    return _http("GET", f"{base}/v2/{path}", {})


def ton_usd():
    """Курс TON в долларах, не чаще раза в минуту."""
    if time.time() - _rate["at"] > 60 or not _rate["usd"]:
        r = ton_api("rates?tokens=ton&currencies=usd")
        usd = float(((r.get("rates") or {}).get("TON") or {}).get("prices", {}).get("USD") or 0)
        if usd <= 0:
            raise PayError("нет курса TON")
        _rate.update(at=time.time(), usd=usd)
    return _rate["usd"]


def create_ext(provider, inv_id, stars, usd, uid):
    """Создать счёт в платёжке. Возвращает (номер счёта у платёжки, ссылка на оплату)."""
    if provider == "keeper":
        c = conf()["keeper"]
        nano = math.ceil(usd / ton_usd() * 1000) * 1_000_000          # вверх до 0,001 TON
        comment = f"DC-{inv_id}"
        url = f"https://app.tonkeeper.com/transfer/{c['address']}?" + urllib.parse.urlencode({"amount": nano, "text": comment})
        return comment, url, str(nano)
    desc = f"DuckChance: {stars} звёзд на баланс"
    if provider == "cryptobot":
        r = cb_call("createInvoice", {"currency_type": "fiat", "fiat": "USD", "amount": f"{usd:.2f}", "description": desc,
                                      "payload": f"dc:{inv_id}", "expires_in": LIFETIME, "allow_comments": False, "allow_anonymous": False})
        url = r.get("mini_app_invoice_url") or r.get("bot_invoice_url") or r.get("pay_url")
        return str(r["invoice_id"]), url, None
    r = xr_call("POST", "invoices", {"priceAmount": f"{usd:.2f}", "priceCurrency": "USDT", "numPayments": 1, "description": desc,
                                     "clientInvoiceId": f"dc-{inv_id}", "expiresIn": LIFETIME * 1000,
                                     "customer": {"id": str(uid), "telegramId": str(uid)}})
    links = r.get("links") or {}
    return str(r["id"]), links.get("telegramBotLink") or links.get("telegramMiniAppLink") or links.get("webLink"), None


def fetch_status(rows):
    """Статусы счетов у платёжек: {номер у нас: (статус, чем оплачено)}. Статусы: active, paid, expired, cancelled."""
    out = {}
    cb = [r for r in rows if r["provider"] == "cryptobot"]
    for k in range(0, len(cb), 100):
        part = cb[k:k + 100]
        res = cb_call("getInvoices", {"invoice_ids": ",".join(r["ext"] for r in part), "count": len(part)})
        by = {str(i["invoice_id"]): i for i in res.get("items") or []}
        for r in part:
            i = by.get(r["ext"])
            if i:
                out[r["id"]] = (i.get("status"), f"{i.get('paid_amount') or ''} {i.get('paid_asset') or ''}".strip())
    kp = [r for r in rows if r["provider"] == "keeper"]
    if kp:
        raw = (conf().get("keeper") or {}).get("raw")
        got = {}                                                   # комментарий → (сумма в нанотонах, хеш события)
        res = ton_api(f"accounts/{urllib.parse.quote(raw)}/events?limit=100")
        for e in res.get("events") or []:
            if e.get("in_progress"):
                continue
            for a in e.get("actions") or []:
                t = a.get("TonTransfer") or {}
                if a.get("type") != "TonTransfer" or a.get("status") != "ok" or (t.get("recipient") or {}).get("address") != raw:
                    continue
                cm = str(t.get("comment") or "").strip().upper()
                if cm.startswith("DC-"):
                    got[cm] = (got.get(cm, (0,))[0] + int(t.get("amount") or 0), e.get("event_id"))
        for r in kp:
            paid, _ = got.get(r["ext"].upper(), (0, None))
            if paid and paid >= int(r["amount"] or 0):
                out[r["id"]] = ("paid", f"{paid / 1e9:.3f} TON")
            elif r["created"] < time.time() - KEEPER_LIFETIME - 3 * 3600:
                out[r["id"]] = ("expired", "")
    for r in rows:
        if r["provider"] == "xrocket":
            i = xr_call("GET", "invoice?" + urllib.parse.urlencode({"invoiceId": r["ext"]}))
            out[r["id"]] = (i.get("status"), f"{i.get('priceAmount') or ''} {i.get('priceCurrency') or ''}".strip())
    return out


# ---------- зачисление ----------
def settle(rows):
    """Проверить счета и зачислить оплаченные. Зачисляется один раз: статус active → paid меняет только один поток."""
    if not rows:
        return
    try:
        st = fetch_status(rows)
    except PayError as e:
        report("проверка счетов", e)
        return
    now = int(time.time())
    for r in rows:
        s, paid_with = st.get(r["id"], (None, ""))
        if s == "paid":
            with G["lock"]:
                n = G["db"].execute("UPDATE crypto_invoices SET status='paid', paid=?, paid_with=? WHERE id=? AND status='active'",
                                    (now, paid_with[:60], r["id"])).rowcount
            if n == 1:
                G["admin"].record_payment(r["user"], r["stars"], f"crypto:{r['provider']}:{r['id']}", f"{r['provider']}:{r['ext']}")
                print("Криптооплата:", r["user"], r["stars"], r["provider"], paid_with, flush=True)
                notify(r["user"], r["stars"], PROVIDERS[r["provider"]]["name"])
        elif s in ("expired", "cancelled"):
            with G["lock"]:
                G["db"].execute("UPDATE crypto_invoices SET status=? WHERE id=? AND status='active'", (s, r["id"]))


def notify(uid, stars, via):
    def go():
        try:
            G["tg_call"]("sendMessage", chat_id=uid, text=f"Оплата через {via} прошла: +{stars} ⭐ на балансе DuckChance.")
        except Exception:
            pass
    threading.Thread(target=go, daemon=True).start()


def pending(uid=None):
    sql = "SELECT * FROM crypto_invoices WHERE status='active' AND created>?"
    args = [int(time.time()) - KEEPER_LIFETIME - 3 * 3600]       # TON-переводы проверяем ещё 3 часа после срока
    if uid:
        sql += " AND user=?"
        args.append(uid)
    return G["q"](sql + " ORDER BY id LIMIT 300", *args)


def loop():
    time.sleep(5)
    while True:
        _kick.wait(CHECK_EVERY)
        _kick.clear()
        try:
            rows = [r for r in pending() if on(r["provider"])]
            settle(rows)
            with G["lock"]:     # счета, которые давно истекли, а платёжка про них так и не ответила
                G["db"].execute("UPDATE crypto_invoices SET status='expired' WHERE status='active' AND provider!='keeper' AND created<?", (int(time.time()) - LIFETIME - 3600,))
                G["db"].execute("UPDATE crypto_invoices SET status='expired' WHERE status='active' AND provider='keeper' AND created<?", (int(time.time()) - KEEPER_LIFETIME - 4 * 3600,))
        except Exception as e:
            report("цикл", e)


# ---------- для приложения ----------
def public():
    return {"providers": [k for k in PROVIDERS if on(k)], "star_usd": star_usd(), "min": MIN_STARS, "packs": PACKS}


def create(uid, body):
    provider = body.get("provider")
    if provider not in PROVIDERS or not on(provider):
        raise err(409, "provider off")
    s = G["admin"].settings()
    if not G["admin"].deposits_on(s):
        raise err(409, "deposits off")
    stars = body.get("stars")
    if isinstance(stars, bool) or not isinstance(stars, int) or not MIN_STARS <= stars <= MAX_STARS:
        raise err(400, "bad amount")
    G["limit"](uid, "cryptopay", 8, 60)
    usd = usd_for(stars)
    now = int(time.time())
    with G["lock"]:
        open_n = G["db"].execute("SELECT COUNT(*) FROM crypto_invoices WHERE user=? AND status='active' AND created>?", (uid, now - LIFETIME)).fetchone()[0]
        if open_n >= 10:
            raise err(429, "too many invoices")
        inv = G["db"].execute("INSERT INTO crypto_invoices (user, provider, stars, usd, status, created) VALUES (?, ?, ?, ?, 'new', ?)",
                              (uid, provider, stars, f"{usd:.2f}", now)).lastrowid
    try:
        ext, url, amount = create_ext(provider, inv, stars, usd, uid)
    except PayError as e:
        with G["lock"]:
            G["db"].execute("UPDATE crypto_invoices SET status='failed', error=? WHERE id=?", (str(e)[:200], inv))
        report("создание счёта", e)
        raise err(502, "pay error")
    with G["lock"]:
        G["db"].execute("UPDATE crypto_invoices SET ext=?, url=?, amount=?, status='active' WHERE id=?", (ext, url, amount, inv))
    _kick.set()
    out = {"id": inv, "url": url, "stars": stars, "usd": f"{usd:.2f}", "provider": provider}
    if provider == "keeper":
        out.update(address=conf()["keeper"]["address"], ton=f"{int(amount) / 1e9:.3f}", comment=ext)
    return out


def status(uid, inv):
    r = G["q1"]("SELECT * FROM crypto_invoices WHERE id=? AND user=?", inv, uid)
    if not r:
        raise err(404, "not found")
    if r["status"] == "active" and on(r["provider"]):
        settle([r])
        r = G["q1"]("SELECT * FROM crypto_invoices WHERE id=?", inv)
    return {"id": r["id"], "status": r["status"], "stars": r["stars"]}


# ---------- админка ----------
def mask(t):
    return ("•" * 8 + t[-4:]) if t else ""


def admin_view():
    c = conf()
    out = {}
    for k, p in PROVIDERS.items():
        x = c.get(k) or {}
        out[k] = {"name": p["name"], "token": mask(x.get("token") or ""), "testnet": bool(x.get("testnet")), "enabled": on(k),
                  "app": x.get("app") or "", "checked": x.get("checked"), "address": x.get("address") or ""}
    day = int(time.time()) - 86400
    stats = G["q"]("SELECT provider, COUNT(*) n, COALESCE(SUM(stars), 0) stars FROM crypto_invoices WHERE status='paid' GROUP BY provider")
    recent = G["q"]("SELECT id, user, provider, stars, usd, status, created, paid, paid_with FROM crypto_invoices "
                    "WHERE status IN ('paid', 'active', 'failed') ORDER BY id DESC LIMIT 30")
    return {"providers": out, "star_usd": star_usd(), "stats": {r["provider"]: r for r in stats}, "recent": recent,
            "paid_day": (G["q1"]("SELECT COALESCE(SUM(stars), 0) s FROM crypto_invoices WHERE status='paid' AND paid>?", day) or {}).get("s", 0)}


def check_token(provider, token, testnet):
    """Проверить ключ: платёжка отвечает и называет приложение."""
    try:
        if provider == "cryptobot":
            me = cb_call("getMe", token=token, testnet=testnet)
            return me.get("name") or f"app {me.get('app_id')}"
        me = xr_call("GET", "app-info", token=token, testnet=testnet)
        return me.get("name") or "приложение"
    except PayError as e:
        raise err(409, f"{PROVIDERS[provider]['name']}: ключ не подошёл ({e})")


def admin_save(uid, body):
    provider = body.get("provider")
    if provider not in PROVIDERS:
        raise err(400, "bad provider")
    c = conf()
    x = dict(c.get(provider) or {})
    if body.get("remove"):
        c.pop(provider, None)
        _write_conf(c)
        G["admin"].log(uid, "pay_remove", {"provider": provider})
        return admin_view()
    testnet = bool(body.get("testnet"))
    if provider == "keeper":
        addr = str(body.get("address") or "").strip() or x.get("address") or ""
        if not 40 <= len(addr) <= 70 or any(ch.isspace() for ch in addr):
            raise err(400, "Вставьте адрес TON-кошелька целиком (начинается с UQ или EQ)")
        x.update(address=addr, testnet=testnet)
        c[provider] = x
        try:
            acc = ton_api(f"accounts/{urllib.parse.quote(addr)}")
        except PayError as e:
            raise err(409, f"Keeper: адрес не найден в сети TON ({e})")
        x.update(raw=acc.get("address"), enabled=bool(body.get("enabled", True)), checked=int(time.time()),
                 app=f"баланс {int(acc.get('balance') or 0) / 1e9:.2f} TON" + ("" if acc.get("status") == "active" else " · кошелёк ещё не активирован"))
        _write_conf(c)
        G["admin"].log(uid, "pay_save", {"provider": provider, "address": addr})
        return admin_view()
    token = str(body.get("token") or "").strip() or x.get("token") or ""
    if not token or len(token) > 300 or any(ch.isspace() for ch in token):
        raise err(400, "Вставьте ключ API целиком")
    x.update(token=token, testnet=testnet, enabled=bool(body.get("enabled", True)),
             app=check_token(provider, token, testnet), checked=int(time.time()))
    c[provider] = x
    _write_conf(c)
    G["admin"].log(uid, "pay_save", {"provider": provider, "testnet": testnet, "enabled": x["enabled"]})
    return admin_view()


def handle(method, p, uid, body, query, now):
    if not p or p[0] != "pay":
        return None
    a = p[1:]
    if a == ["crypto"] and method == "POST":
        return create(uid, body)
    if len(a) == 2 and a[0] == "crypto" and a[1].isdigit() and method == "GET":
        return status(uid, int(a[1]))
    if a and a[0] == "admin":
        if uid not in G["admin"].ADMINS:
            raise err(403, "admins only")
        if a == ["admin"] and method == "GET":
            return admin_view()
        if a == ["admin"] and method == "POST":
            return admin_save(uid, body)
    raise err(404, "not found")
