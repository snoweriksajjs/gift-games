"""Аккаунт подарков через Telethon (MTProto): вход из админки, проверка, склад NFT и передача игрокам.

Админ подключает аккаунт во вкладке NFT: api_id и api_hash (my.telegram.org → API development tools), телефон,
код из Telegram и, если включена, облачный пароль. Файлы лежат рядом с сервером (или в папке NFT_DIR):
  nft_wallet.json     api_id, api_hash, id и username аккаунта (права 0600, в базу и её копии не попадает)
  nft_wallet.session  сессия Telethon (права 0600). Это ключ от аккаунта: не копировать, не коммитить.
Пока идёт вход, новая сессия пишется в nft_wallet_login.session, а действующая продолжает работать.

Telethon асинхронный, сервер на потоках: всё общение с Telegram идёт в одном фоновом потоке со своим циклом asyncio.
"""
import asyncio, json, os, time
from concurrent.futures import ThreadPoolExecutor

DIR = os.environ.get("NFT_DIR") or os.path.dirname(os.path.abspath(__file__))
CONF = os.path.join(DIR, "nft_wallet.json")
SESSION = os.path.join(DIR, "nft_wallet")             # Telethon сам добавит .session
PENDING = os.path.join(DIR, "nft_wallet_login")
TIMEOUT = 90
LOGIN_TTL = 600                                      # незавершённый вход сбрасываем через 10 минут

_worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="gift-wallet")
_loop = None
_client = None
_login = None


class Rejected(Exception):
    """Telegram отказал в передаче до отправки: подарок можно вернуть игроку."""


class LoginError(Exception):
    """Понятная админу причина, почему вход или проверка не прошли."""


def installed():
    try:
        import telethon  # noqa: F401
        return True
    except ImportError:
        return False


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


def _rm(base):
    for ext in (".session", ".session-journal"):
        try:
            os.remove(base + ext)
        except FileNotFoundError:
            pass


def ready():
    """Аккаунт подключён: есть настройки и сессия, Telethon установлен."""
    c = conf()
    return bool(c.get("api_id") and c.get("api_hash") and c.get("account_id")) and os.path.exists(SESSION + ".session") and installed()


def login_step():
    if _login and time.time() - _login["at"] > LOGIN_TTL:
        return None
    return _login and {"step": _login["need"], "phone": mask_phone(_login["phone"]), "hint": _login.get("hint") or "", "via": _login.get("via") or ""}


def mask_phone(p):
    p = str(p or "")
    return p[:3] + "•" * max(0, len(p) - 5) + p[-2:] if len(p) > 5 else p


def call(operation, *args, timeout=TIMEOUT):
    """Выполнить корутину в потоке Telethon и дождаться ответа."""
    def run():
        global _loop
        if _loop is None:
            _loop = asyncio.new_event_loop()
            asyncio.set_event_loop(_loop)
        return _loop.run_until_complete(operation(*args))
    return _worker.submit(run).result(timeout)


def _make(path, api_id, api_hash):
    from telethon import TelegramClient
    os.makedirs(DIR, exist_ok=True)
    c = TelegramClient(path, int(api_id), str(api_hash), request_retries=1, flood_sleep_threshold=0,
                       device_model="DuckChance server", app_version="DuckChance", system_version="server")
    return c


def _secure(base):
    try:
        os.chmod(base + ".session", 0o600)
    except OSError:
        pass


async def client():
    global _client
    if _client is None:
        c = conf()
        if not (c.get("api_id") and c.get("api_hash") and c.get("account_id")):
            raise LoginError("Аккаунт подарков не подключён")
        _client = _make(SESSION, c["api_id"], c["api_hash"])
    if not _client.is_connected():
        await _client.connect()
        _secure(SESSION)
    if not await _client.is_user_authorized():
        raise LoginError("Сессия аккаунта больше не действует: войдите заново")
    return _client


async def _drop(cl):
    try:
        if cl and cl.is_connected():
            await cl.disconnect()
    except Exception:
        pass


# ---------- вход из админки ----------
def _why(e):
    """Ошибка Telegram при входе → текст для админа."""
    n = type(e).__name__
    sec = getattr(e, "seconds", None)
    return {
        "ApiIdInvalidError": "Неверные api_id или api_hash: проверьте их на my.telegram.org",
        "ApiIdPublishedFloodError": "Этот api_id опубликован в интернете и заблокирован Telegram: создайте свой на my.telegram.org",
        "PhoneNumberInvalidError": "Неверный номер телефона: нужен полный номер с кодом страны, например +79991234567",
        "PhoneNumberBannedError": "Этот номер заблокирован в Telegram",
        "PhoneNumberUnoccupiedError": "На этот номер нет аккаунта Telegram",
        "PhoneNumberFloodError": "Слишком много попыток входа с этим номером: попробуйте позже",
        "PhonePasswordFloodError": "Слишком много попыток ввода пароля: попробуйте позже",
        "SendCodeUnavailableError": "Telegram больше не отправляет коды этому номеру: попробуйте позже",
        "PhoneCodeInvalidError": "Неверный код",
        "PhoneCodeEmptyError": "Введите код",
        "PhoneCodeExpiredError": "Код устарел: запросите новый",
        "PasswordHashInvalidError": "Неверный облачный пароль",
        "AuthRestartError": "Telegram попросил начать вход заново",
        "FloodWaitError": f"Telegram просит подождать {sec} с перед следующей попыткой",
        "UserDeactivatedError": "Аккаунт удалён",
        "UserDeactivatedBanError": "Аккаунт заблокирован Telegram",
    }.get(n) or f"Telegram: {n}"


async def login_start(api_id, api_hash, phone):
    """Шаг 1: отправить код на аккаунт. Действующая сессия при этом продолжает работать."""
    global _login
    from telethon import errors
    if _login:
        await _drop(_login["client"])
    _login = None
    _rm(PENDING)
    cl = _make(PENDING, api_id, api_hash)
    try:
        await cl.connect()
        _secure(PENDING)
        sent = await cl.send_code_request(phone)
    except (errors.RPCError, ValueError, TypeError) as e:
        await _drop(cl)
        _rm(PENDING)
        raise LoginError(_why(e) if isinstance(e, errors.RPCError) else "Неверный номер телефона") from e
    via = type(getattr(sent, "type", None)).__name__
    _login = {"client": cl, "phone": phone, "api_id": int(api_id), "api_hash": str(api_hash), "need": "code", "at": time.time(),
              "via": "app" if "App" in via else "sms" if "Sms" in via else "call" if "Call" in via else ""}
    return login_step()


def _active_login(need):
    if not _login or time.time() - _login["at"] > LOGIN_TTL:
        raise LoginError("Вход не начат или устарел: запросите код заново")
    if _login["need"] != need:
        raise LoginError("Сейчас нужен " + ("код" if _login["need"] == "code" else "облачный пароль"))
    return _login


async def login_code(code, allow):
    """Шаг 2: код из Telegram. Если у аккаунта есть облачный пароль, попросим его."""
    from telethon import errors, functions
    lg = _active_login("code")
    try:
        await lg["client"].sign_in(phone=lg["phone"], code=str(code).strip())
    except errors.SessionPasswordNeededError:
        lg["need"] = "password"
        try:
            lg["hint"] = (await lg["client"](functions.account.GetPasswordRequest())).hint or ""
        except Exception:
            lg["hint"] = ""
        return login_step()
    except errors.RPCError as e:
        raise LoginError(_why(e)) from e
    return await _finish(allow)


async def login_password(password, allow):
    """Шаг 3: облачный пароль (двухэтапная проверка)."""
    from telethon import errors
    lg = _active_login("password")
    try:
        await lg["client"].sign_in(password=str(password))
    except errors.RPCError as e:
        raise LoginError(_why(e)) from e
    return await _finish(allow)


async def _finish(allow):
    """Вход прошёл: проверить аккаунт, заменить прежнюю сессию новой и запомнить аккаунт."""
    global _client, _login
    lg = _login
    cl = lg["client"]
    me = await cl.get_me()
    if not me or me.bot:
        await _cancel()
        raise LoginError("Это бот, а нужен обычный аккаунт Telegram")
    try:
        allow(me.id)                          # nft.py: склад не принадлежит другому аккаунту
    except Exception:
        try:
            await cl.log_out()                # новая сессия не нужна: закрываем её и в Telegram
        except Exception:
            pass
        _login = None
        _rm(PENDING)
        raise
    c = conf()
    if c.get("api_id") and os.path.exists(SESSION + ".session"):
        old = _client or _make(SESSION, c["api_id"], c["api_hash"])
        try:
            if not old.is_connected():
                await old.connect()
            if await old.is_user_authorized():
                await old.log_out()           # прежняя сессия больше не нужна: убираем её из «Устройств» аккаунта
        except Exception:
            pass
        await _drop(old)
    _client = None
    await _drop(cl)
    _rm(SESSION)
    os.replace(PENDING + ".session", SESSION + ".session")
    _secure(SESSION)
    _write_conf({"api_id": lg["api_id"], "api_hash": lg["api_hash"], "phone": mask_phone(lg["phone"]),
                 "account_id": me.id, "username": me.username or "", "name": " ".join(x for x in (me.first_name, me.last_name) if x),
                 "connected": int(time.time())})
    _login = None
    return {"step": "done", "id": me.id, "username": me.username or ""}


async def _cancel():
    global _login
    if _login:
        await _drop(_login["client"])
    _login = None
    _rm(PENDING)


async def login_cancel():
    await _cancel()
    return None


async def logout():
    """Отключить аккаунт: закрыть сессию в Telegram и удалить её файлы с сервера."""
    global _client
    await _cancel()
    c = conf()
    if c.get("api_id") and os.path.exists(SESSION + ".session") and installed():
        try:
            cl = _client or _make(SESSION, c["api_id"], c["api_hash"])
            await cl.connect()
            if await cl.is_user_authorized():
                await cl.log_out()
            await _drop(cl)
        except Exception:
            pass
    _client = None
    _rm(SESSION)
    try:
        os.remove(CONF)
    except FileNotFoundError:
        pass
    return None


# ---------- проверка аккаунта ----------
async def check(owner_id=None):
    """Проверить, что аккаунт годится для пополнений и выводов. Возвращает список пунктов:
    level ok / warn / bad. bad: работать нельзя, warn: работает, но что-то не так."""
    out = []

    def add(key, level, text):
        out.append({"key": key, "level": level, "text": text})

    if not installed():
        add("lib", "bad", "На сервере не установлен Telethon: pip install -r requirements.txt")
        return {"ok": False, "items": out, "me": None}
    c = conf()
    if not c.get("account_id"):
        add("session", "bad", "Аккаунт не подключён")
        return {"ok": False, "items": out, "me": None}
    from telethon import errors, functions, types
    try:
        cl = await client()
        me = await cl.get_me()
    except LoginError as e:
        add("session", "bad", str(e))
        return {"ok": False, "items": out, "me": None}
    except (errors.AuthKeyUnregisteredError, errors.SessionRevokedError, errors.UserDeactivatedError, errors.UserDeactivatedBanError) as e:
        add("session", "bad", "Сессия закрыта или аккаунт заблокирован: войдите заново (" + type(e).__name__ + ")")
        return {"ok": False, "items": out, "me": None}
    except Exception as e:
        add("session", "bad", "Не удалось связаться с Telegram: " + type(e).__name__)
        return {"ok": False, "items": out, "me": None}
    add("session", "ok", "Сессия действует")
    info = {"id": me.id, "username": me.username or "", "name": " ".join(x for x in (me.first_name, me.last_name) if x), "premium": bool(me.premium)}
    if me.bot:
        add("user", "bad", "Это бот, а нужен обычный аккаунт")
    if me.id != c["account_id"]:
        add("id", "bad", f"Сессия от другого аккаунта (id {me.id}, ожидали {c['account_id']}): войдите заново")
    if owner_id and owner_id != me.id:
        add("owner", "bad", f"Склад в базе принадлежит другому аккаунту (id {owner_id})")
    if getattr(me, "deleted", False) or getattr(me, "restricted", False) or getattr(me, "scam", False) or getattr(me, "fake", False):
        add("status", "bad", "Telegram ограничил аккаунт (удалён, ограничен или помечен как scam/fake)")
    else:
        add("status", "ok", "Аккаунт без ограничений Telegram")
    if me.username:
        add("username", "ok", f"Username @{me.username}: на него игроки дарят подарки")
    else:
        add("username", "bad", "У аккаунта нет username: игроки не найдут его, чтобы подарить подарок. Задайте username в настройках Telegram")
    try:
        page = await cl(functions.payments.GetSavedStarGiftsRequest(peer=types.InputPeerSelf(), offset="", limit=1))
        add("gifts", "ok", f"Подарки аккаунта читаются: всего {page.count}")
    except errors.RPCError as e:
        add("gifts", "bad", "Не удалось прочитать подарки аккаунта: " + type(e).__name__)
    try:
        st = await cl(functions.payments.GetStarsStatusRequest(peer=types.InputPeerSelf()))
        bal = getattr(st.balance, "amount", st.balance)
        info["stars"] = int(bal or 0)
        add("stars", "ok" if bal else "warn", f"Звёзды на аккаунте: {bal}" + ("" if bal else ". Без звёзд не пройдёт вывод подарков с комиссией Telegram"))
    except errors.RPCError as e:
        add("stars", "warn", "Не удалось узнать баланс звёзд: " + type(e).__name__)
    return {"ok": not any(x["level"] == "bad" for x in out), "items": out, "me": info}


# ---------- склад и передача ----------
def epoch(value):
    return int(value.timestamp()) if hasattr(value, "timestamp") else int(value or 0)


async def inventory():
    """Все уникальные (NFT) подарки аккаунта в том же виде, что раньше отдавал Bot API бизнес-аккаунта."""
    from telethon import functions, types
    cl = await client()
    me = await cl.get_me()
    if not me or me.bot or me.id != int(conf().get("account_id") or 0):
        raise LoginError("Сессия не от того аккаунта, который подключали")
    out, offsets, offset = {}, set(), ""
    while offset not in offsets:
        offsets.add(offset)
        page = await cl(functions.payments.GetSavedStarGiftsRequest(peer=types.InputPeerSelf(), offset=offset, limit=100))
        for saved in page.gifts:
            gift = saved.gift
            if not isinstance(gift, types.StarGiftUnique) or not saved.msg_id or saved.refunded:
                continue
            attrs = {type(a).__name__: getattr(a, "name", "") for a in gift.attributes}
            out[str(saved.msg_id)] = {
                "gift": {"name": gift.slug, "base_name": gift.title, "number": gift.num,
                         "model": {"name": attrs.get("StarGiftAttributeModel")},
                         "backdrop": {"name": attrs.get("StarGiftAttributeBackdrop")},
                         "is_from_blockchain": bool(getattr(gift, "gift_address", None)), "is_burned": bool(getattr(gift, "burned", False))},
                "sender_user": {"id": getattr(saved.from_id, "user_id", None)},
                "send_date": epoch(saved.date), "next_transfer_date": epoch(saved.can_transfer_at),
                "transfer_star_count": saved.transfer_stars or 0, "can_be_transferred": True,
            }
        offset = page.next_offset
        if not offset:
            return me.id, me.username or "", out
    raise RuntimeError("Telegram отдал неполный список подарков")


async def balance():
    from telethon import functions, types
    cl = await client()
    st = await cl(functions.payments.GetStarsStatusRequest(peer=types.InputPeerSelf()))
    return int(getattr(st.balance, "amount", st.balance) or 0)


async def transfer(message_id, uid, fee):
    from telethon import functions, types, errors
    cl = await client()
    try:
        peer = await cl.get_input_entity(types.PeerUser(uid))
    except ValueError as exc:
        async for dialog in cl.iter_dialogs():
            if dialog.id == uid and dialog.is_user:
                peer = dialog.input_entity
                break
        else:
            raise Rejected("peer unknown: напишите аккаунту подарков") from exc
    gift = types.InputSavedStarGiftUser(msg_id=int(message_id))
    try:
        if not fee:
            await cl(functions.payments.TransferStarGiftRequest(stargift=gift, to_id=peer))
            return
        invoice = types.InputInvoiceStarGiftTransfer(stargift=gift, to_id=peer)
        form = await cl(functions.payments.GetPaymentFormRequest(invoice=invoice))
        if form.invoice.currency != "XTR" or sum(p.amount for p in form.invoice.prices) != fee:
            raise Rejected("Комиссия Telegram изменилась")
        receipt = await cl(functions.payments.SendStarsFormRequest(form_id=form.form_id, invoice=invoice))
        if not isinstance(receipt, types.payments.PaymentResult):
            raise RuntimeError("Telegram просит подтвердить оплату")
    except errors.RPCError as exc:
        if 400 <= exc.code < 500:
            raise Rejected(type(exc).__name__) from exc
        raise


async def owner(slug):
    from telethon import functions
    cl = await client()
    result = await cl(functions.payments.GetUniqueStarGiftRequest(slug=slug))
    return getattr(result.gift.owner_id, "user_id", None)
