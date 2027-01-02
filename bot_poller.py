"""Бот DuckChance: меню из трёх кнопок, анимированный баннер профиля, поддержка, оплата звёздами,
приглашения и напоминания о бесплатном яйце.

Запуск:  TG_TOKEN=<токен бота> python3 bot_poller.py
Telegram ждёт ответ на pre_checkout_query не дольше 10 секунд, поэтому бот должен работать постоянно.
Токен в код не вписывается, он берётся из переменной окружения.

Меню: «Играть» открывает приложение, «Поддержка» принимает вопрос и пересылает его админам
(админ отвечает ответом на пересланное сообщение, бот возвращает ответ игроку). Если подключена группа с темами,
вопросы идут туда: у каждого игрока своя тема, команда отвечает прямо в ней. «Профиль» присылает
анимированный баннер: обложка, рамка, баланс и лучшие подарки (рисует server/profile_card.py).

Премиум-эмодзи с утками работают, если у владельца бота есть Telegram Premium. Если Telegram их не примет,
бот сам переходит на обычные эмодзи.

Приглашения: ссылка t.me/<бот>?start=ref_<id>. За нового человека пригласивший получает кнопку с бонусом.
Напоминания: раз в день в 12:00 по Москве тем, кто давно не заходил. /stop выключает, /remind включает.
"""
import hashlib, hmac, json, os, re, sqlite3, sys, threading, time, urllib.error, urllib.request, urllib.parse, uuid
from datetime import datetime, timedelta, timezone

TOKEN = os.environ.get("TG_TOKEN") or sys.exit("Нужна переменная окружения TG_TOKEN")
API = f"{os.environ.get('TG_API', 'https://api.telegram.org').rstrip('/')}/bot{TOKEN}/"
SITE = os.environ.get("SITE", "https://snoweriksajjs.github.io/gift-games/")
BANNER = os.environ.get("BANNER", "https://snoweriksajjs.github.io/gift-games/img/logo-banner.jpg")
def ref_bonus():
    """Бонус за друга из админки (одно число для бота и приложения)."""
    adm = sys.modules.get("admin")
    try:
        return int(adm.settings().get("ref_bonus") or 0) if adm else 100
    except Exception:
        return 100
VER = os.environ.get("APP_VER", "29")
LOG = os.environ.get("PAY_LOG", "payments.log")
SEEN = os.environ.get("SEEN_FILE", "seen_users.json")
STATE = os.environ.get("BOT_STATE", os.path.join(os.path.dirname(os.path.abspath(SEEN)), "bot_state.json"))
DB = os.environ.get("DB", "")          # база сервера: профиль, баланс, кто давно не заходил
ADMINS = [int(x) for x in os.environ.get("ADMIN_IDS", "8083284748").split(",") if x.strip().isdigit()]
MSK = timezone(timedelta(hours=3))

# утиные премиум-эмодзи из набора UtyaDuckEmojis
DUCK = {"hi": ("👋", "5258029913021119781"), "money": ("🤑", "5260436911478043287"), "fire": ("🔥", "5258044395650841388"),
        "party": ("🥳", "5260515582394005038"), "cool": ("😎", "5260256767664747296"), "strong": ("💪", "5260237109599431823"),
        "love": ("🫶", "5258183535411360332"), "think": ("🤔", "5260486002954237511"), "wow": ("🍾", "5260414358604771183"),
        "ok": ("👌", "5260429575673902036"), "point": ("🫵", "5260324447759402046"), "heart": ("❤️", "5260634973894900408"),
        # свой набор DuckChance Pack (t.me/addemoji/DuckChancePack_by_DuckChanceApp): логотип-утка
        "logo": ("🦆", "5463279992005766057"), "logo_hop": ("🐤", "5460872310649039083"), "logo_shine": ("✨", "5460810802422393483"),
        "logo_swim": ("🌊", "5463381924464602165"), "logo_static": ("🦆", "5463377221475415405")}
premium = {"text": True, "buttons": True}     # снимается, если Telegram откажет


def staff_rights(uid):
    """Права в админке: владелец из ADMIN_IDS и те, кому он выдал доступ."""
    adm = sys.modules.get("admin")
    if adm:
        return adm.rights(uid)
    return ["owner", "content"] if uid in ADMINS else []


def e(name):
    ch, eid = DUCK[name]
    return f'<tg-emoji emoji-id="{eid}">{ch}</tg-emoji>'


COMMANDS = [
    {"command": "play", "description": "Открыть DuckChance"},
    {"command": "profile", "description": "Мой профиль"},
    {"command": "egg", "description": "Бесплатное яйцо дня"},
    {"command": "invite", "description": "Пригласить друга и получить звёзды"},
    {"command": "support", "description": "Написать в поддержку"},
    {"command": "help", "description": "Как играть"},
    {"command": "stop", "description": "Выключить напоминания"},
]


def welcome():
    return (f"{e('hi')} <b>DuckChance</b>\n\n"
            "Игры на NFT-подарки Telegram: апгрейд, контракт, арена, краш.\n\n"
            f"{e('party')} Бесплатное яйцо каждый день\n"
            f"{e('cool')} Шанс виден до ставки\n"
            f"{e('love')} Чаты и передача подарков")


HELP = ("<b>Как играть</b>\n\n"
        "<b>Апгрейд.</b> Выберите подарок дороже ставки. Чем он дороже, тем ниже шанс.\n"
        "<b>Страйк.</b> Попадите в утку на круге апгрейда. Каждый удачный оборот удваивает приз.\n"
        "<b>Контракт.</b> Обменяйте 3–10 подарков на один случайный.\n"
        "<b>Арена.</b> Больше ставка — больше территория. Где остановится мяч, тот игрок забирает банк за вычетом комиссии.\n"
        "<b>Краш.</b> Заберите выигрыш до взрыва ракеты.\n"
        "<b>Яйцо.</b> Одно в день бесплатно.\n\n"
        "<blockquote>Вывести можно только подарки, звёзды — нельзя.</blockquote>")

lock = threading.Lock()


# ---------- запросы к Telegram ----------
def call(method, **params):
    data = urllib.parse.urlencode({k: json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list, bool)) else v for k, v in params.items()}).encode()
    with urllib.request.urlopen(API + method, data=data, timeout=70) as r:
        return json.load(r)["result"]


def call_file(method, field, path, **params):
    """Отправка файла: multipart/form-data без сторонних библиотек."""
    b = uuid.uuid4().hex
    parts = []
    for k, v in params.items():
        v = json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list, bool)) else str(v)
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    with open(path, "rb") as f:
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{field}"; filename="{os.path.basename(path)}"\r\nContent-Type: {"image/jpeg" if path.endswith(".jpg") else "video/mp4"}\r\n\r\n'.encode() + f.read() + b"\r\n")
    parts.append(f"--{b}--\r\n".encode())
    req = urllib.request.Request(API + method, data=b"".join(parts), headers={"Content-Type": f"multipart/form-data; boundary={b}"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)["result"]


def strip_premium(params):
    """Убирает премиум-эмодзи из текста и оформление кнопок."""
    out = dict(params)
    for k in ("text", "caption"):
        if k in out:
            out[k] = re.sub(r'<tg-emoji emoji-id="\d+">(.*?)</tg-emoji>', r"\1", out[k])
    kb = out.get("reply_markup")
    if isinstance(kb, dict) and "inline_keyboard" in kb:
        out["reply_markup"] = {"inline_keyboard": [[{k: v for k, v in btn.items() if k not in ("style", "icon_custom_emoji_id")} for btn in row] for row in kb["inline_keyboard"]]}
    return out


def tg(method, file=None, **params):
    """Отправка с премиум-эмодзи; если Telegram их не принимает, повтор без них и дальше без них."""
    send_fn = (lambda p: call_file(method, file[0], file[1], **p)) if file else (lambda p: call(method, **p))
    if not premium["text"]:
        params = strip_premium(params)
    try:
        return send_fn(params)
    except urllib.error.HTTPError as err:
        body = err.read().decode("utf-8", "ignore")
        if err.code == 400 and premium["text"] and params != strip_premium(params):   # любая ошибка 400 при оформлении: пробуем без него
            res = send_fn(strip_premium(params))      # без оформления прошло: значит, дело было в нём
            print("Премиум-эмодзи недоступны, перехожу на обычные:", body[:160], flush=True)
            premium["text"] = False
            return res
        raise urllib.error.HTTPError(err.url, err.code, body, err.headers, None)


def send(chat, text, **kw):
    return tg("sendMessage", chat_id=chat, text=text, parse_mode="HTML", **kw)


def ref_grant(ref, friend):
    """Бонус за друга: выдача на сервере (раньше был подписанный код, а ключ подписи лежал в коде сайта).
    Сумма берётся из админки (ref_bonus). Один бонус за каждого друга."""
    adm = sys.modules.get("admin")
    if not adm:
        return 0
    amount = int(adm.settings().get("ref_bonus") or 0)
    note = f"За приглашённого друга #{friend}"
    if amount <= 0 or adm.q1("SELECT id FROM grants WHERE user=? AND note=?", ref, note):
        return 0
    adm.run("INSERT INTO grants (user, kind, amount, gift, wager, note, created) VALUES (?, 'add', ?, NULL, ?, ?, ?)",   # 'add' понимают и старые версии приложения
            ref, amount, float(adm.settings().get("bonus_wager") or 0), note, int(time.time()))
    return amount


def app_url(**query):
    return f"{SITE}?{urllib.parse.urlencode({'v': VER, **query})}"


def app_btn(text, icon=None, style=None, **query):
    b = {"text": text, "web_app": {"url": app_url(**query)}}
    if icon:
        b["icon_custom_emoji_id"] = DUCK[icon][1]
    if style:
        b["style"] = style
    return b


def play_button(text, **query):
    return {"inline_keyboard": [[app_btn(text, **query)]]}


def bot_name():
    if not hasattr(bot_name, "v"):
        bot_name.v = call("getMe")["username"]
    return bot_name.v


def share_url(uid):
    link = f"https://t.me/{bot_name()}?start=ref_{uid}"
    return "https://t.me/share/url?" + urllib.parse.urlencode({"url": link, "text": "DuckChance — игры на NFT-подарки Telegram"})


def main_menu(ref=""):
    return {"inline_keyboard": [
        [app_btn("Играть", icon="fire", style="primary", **({"ref": ref} if ref else {}))],
        [{"text": "Поддержка", "callback_data": "support", "icon_custom_emoji_id": DUCK["think"][1]},
         {"text": "Профиль", "callback_data": "profile", "icon_custom_emoji_id": DUCK["cool"][1]}],
    ]}


# ---------- хранение ----------
def load_json(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except Exception:
        return default


def save_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f)
    os.replace(tmp, path)


seen = set(load_json(SEEN, []))
state = load_json(STATE, {})
for k, v in {"subs": [], "muted": [], "reminded": "", "tickets": {}, "cards": {}, "sup": None, "topics": {}}.items():
    state.setdefault(k, v)
waiting_support = {}      # кто сейчас пишет вопрос в поддержку


def save_state():
    with lock:
        if len(state["tickets"]) > 3000:
            state["tickets"] = dict(list(state["tickets"].items())[-2000:])
        if len(state["cards"]) > 500:
            state["cards"] = dict(list(state["cards"].items())[-300:])
        save_json(STATE, state)


# ---------- профиль ----------
def user_row(uid):
    if not DB or not os.path.exists(DB):
        return None
    try:
        con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=5)
        con.row_factory = sqlite3.Row
        r = con.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
        con.close()
        return dict(r) if r else None
    except Exception as err:
        print("База недоступна:", err, flush=True)
        return None


def fmt(n):
    return f"{int(n):,}".replace(",", " ")


def send_profile(chat, uid, tg_user):
    row = user_row(uid)
    if not row:
        send(chat, f"{e('think')} Сначала откройте DuckChance", reply_markup=play_button("Открыть DuckChance"))
        return
    try:
        call("sendChatAction", chat_id=chat, action="upload_video")
    except Exception:
        pass
    try:
        look = json.loads(row.get("look") or "null") or {}
    except ValueError:
        look = {}
    try:
        gifts = json.loads(row.get("gifts") or "[]")
    except ValueError:
        gifts = []
    data = {"name": row.get("name") or tg_user.get("first_name") or "Игрок", "handle": row.get("handle") or "",
            "photo": row.get("photo") or "", "look": look, "balance": int(row.get("balance") or 0),
            "gifts": gifts, "staked": int(row.get("staked") or 0)}
    import profile_card
    cat = profile_card._catalog()
    value = sum(cat[g]["price"] for g in gifts if g in cat)
    caption = (f"{e('cool')} <b>{escape(data['name'])}</b>" + (f"  <i>@{escape(data['handle'])}</i>" if data["handle"] else "") + "\n\n"
               f"{e('money')} Баланс: <b>{fmt(data['balance'])} ⭐</b>\n"
               f"{e('party')} Подарков: <b>{len([g for g in gifts if g in cat])}</b> на <b>{fmt(value)} ⭐</b>\n"
               + (f"{e('strong')} В стейкинге: <b>{data['staked']}</b>\n" if data["staked"] else ""))
    kb = {"inline_keyboard": [[app_btn("Открыть профиль", icon="cool", style="primary", open="profile")],
                              [{"text": "Пригласить друга", "callback_data": "invite"}, {"text": "Обновить", "callback_data": "profile"}]]}
    key = profile_card._key(data)
    try:
        if key in state["cards"]:
            tg("sendAnimation", chat_id=chat, animation=state["cards"][key], caption=caption, parse_mode="HTML", reply_markup=kb)
            return
        path = profile_card.render(data)
        m = tg("sendAnimation", file=("animation", path), chat_id=chat, caption=caption, parse_mode="HTML", reply_markup=kb,
               width=profile_card.W, height=profile_card.H)
        fid = (m.get("animation") or m.get("document") or {}).get("file_id")
        if fid:
            state["cards"][key] = fid
            save_state()
    except Exception as err:
        print("Баннер профиля не вышел:", err, flush=True)
        send(chat, caption, reply_markup=kb)


def escape(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


# ---------- реферальный баннер ----------
def ref_caption():
    return (f"{e('party')} <b>DuckChance</b>\n\n"
            "Игры на NFT-подарки Telegram: Plush Pepe, Durov's Cap, Heart Locket и другие.\n\n"
            f"{e('fire')} Бесплатное яйцо каждый день\n"
            f"{e('cool')} Апгрейд, контракт, арена, краш\n"
            f"{e('ok')} Шанс виден до ставки")


def send_invite(chat, uid, tg_user):
    """Персональный анимированный баннер: его пересылают в чаты, кнопка со ссылкой уходит вместе с ним."""
    link = f"https://t.me/{bot_name()}?start=ref_{uid}"
    row = user_row(uid) or {}
    data = {"name": row.get("name") or tg_user.get("first_name") or "Друг", "photo": row.get("photo") or ""}
    kb = {"inline_keyboard": [[{"text": "Забрать бесплатно", "url": link, "style": "success", "icon_custom_emoji_id": DUCK["party"][1]}]]}
    try:
        call("sendChatAction", chat_id=chat, action="upload_video")
        import profile_card
        if profile_card.winter():                    # зимой: статичный баннер «Тебе подарок»
            try:
                key = "refny1:" + profile_card._key(data)
                if key in state["cards"]:
                    tg("sendPhoto", chat_id=chat, photo=state["cards"][key], caption=ref_caption(), parse_mode="HTML", reply_markup=kb)
                else:
                    m = tg("sendPhoto", file=("photo", profile_card.render_ref_ny(data)), chat_id=chat, caption=ref_caption(), parse_mode="HTML", reply_markup=kb)
                    if m.get("photo"):
                        state["cards"][key] = m["photo"][-1]["file_id"]
                        save_state()
                return
            except Exception as err:
                print("Зимний баннер не вышел:", err, flush=True)
        key = "ref:" + profile_card._key(data)
        if key in state["cards"]:
            tg("sendAnimation", chat_id=chat, animation=state["cards"][key], caption=ref_caption(), parse_mode="HTML", reply_markup=kb)
        else:
            mp4, _ = profile_card.render_ref(data)
            m = tg("sendAnimation", file=("animation", mp4), chat_id=chat, caption=ref_caption(), parse_mode="HTML", reply_markup=kb,
                   width=profile_card.W, height=profile_card.H)
            fid = (m.get("animation") or m.get("document") or {}).get("file_id")
            if fid:
                state["cards"][key] = fid
                save_state()
    except Exception as err:
        print("Реферальный баннер не вышел:", err, flush=True)
        send(chat, ref_caption(), reply_markup=kb)
    send(chat, f"{e('money')} Перешлите сообщение выше друзьям. <b>{ref_bonus()} ⭐</b> за каждого после первой игры или пополнения.\n\nСсылка: <code>{link}</code>",
         reply_markup={"inline_keyboard": [[{"text": "Выбрать чат", "url": share_url(uid)}]]}, disable_web_page_preview=True)


# ---------- рассылка и админ-меню ----------
admin_wait = {}       # админ сейчас присылает сообщение для рассылки
drafts = {}           # черновик рассылки: {admin: {"chat", "msg", "play", "ctl"}}


def bc_markup(play):
    return {"inline_keyboard": [[app_btn("Играть", icon="fire", style="primary")]]} if play else None


def _deliver(targets, send_one, admin, title, ctl=None):
    ok = bad = gone = 0
    for i, uid in enumerate(targets):
        try:
            send_one(uid)
            ok += 1
        except urllib.error.HTTPError as err:
            bad += 1
            if err.code == 403:
                gone += 1
                with lock:
                    state["subs"] = [x for x in state["subs"] if x != uid]
        except Exception:
            bad += 1
        if ctl and (i + 1) % 25 == 0:
            try:
                call("editMessageText", chat_id=admin, message_id=ctl, text=f"{title}: {i + 1} из {len(targets)}…")
            except Exception:
                pass
        time.sleep(0.05)          # не больше 20 сообщений в секунду
    save_state()
    report = f"{e('ok')} <b>{title} завершена</b>\n\nДоставлено: <b>{ok}</b>\nНе доставлено: <b>{bad}</b>" + (f" (заблокировали бота: {gone})" if gone else "")
    try:
        if ctl:
            call("editMessageText", chat_id=admin, message_id=ctl, text=re.sub(r"<[^>]+>", "", report))
        else:
            send(admin, report)
    except Exception:
        pass
    print(f"{title}: {ok} доставлено, {bad} нет", flush=True)


def broadcast_html(admin, targets, text, photo, markup, test=False):
    """Рассылка из админки в приложении: HTML-текст (с премиум-эмодзи), по желанию фото и кнопка."""
    def one(uid):
        if photo:
            tg("sendPhoto", chat_id=uid, photo=photo, caption=text[:1024], parse_mode="HTML", **({"reply_markup": markup} if markup else {}))
        else:
            tg("sendMessage", chat_id=uid, text=text, parse_mode="HTML", **({"reply_markup": markup} if markup else {}))
    _deliver(targets, one, admin, "Тестовая рассылка" if test else "Рассылка")


def broadcast_copy(admin, targets, chat, msg, markup, title, ctl=None):
    """Рассылка из бота: копия любого сообщения админа, со всем оформлением, эмодзи и вложениями."""
    def one(uid):
        call("copyMessage", chat_id=uid, from_chat_id=chat, message_id=msg, **({"reply_markup": markup} if markup else {}))
    _deliver(targets, one, admin, title, ctl)


def admin_menu(chat, mine=("content",)):
    st = sys.modules.get("admin")
    n = len(state["subs"])
    send(chat, f"{e('cool')} <b>Админка DuckChance</b>\n\nПользователей бота: <b>{n}</b>"
               + ("" if "content" not in mine else "\n\nРассылка: пришлите любое сообщение (текст с форматированием, премиум-эмодзи, фото, видео, файл), бот разошлёт его копию."),
         reply_markup={"inline_keyboard": [[app_btn("Открыть админку", icon="cool", style="primary", admin="1")],
                                           [{"text": "Статистика", "callback_data": "adm_stats"}] + ([{"text": "Рассылка", "callback_data": "adm_bc"}] if "content" in mine else [])]})


def admin_stats(chat):
    st = sys.modules.get("admin")
    if not st:
        return send(chat, "Статистика недоступна")
    d = st.stats()
    f = lambda n: fmt(n)
    send(chat, f"{e('money')} <b>Статистика</b>\n\n"
               f"<b>Игроки</b>\nВсего: {f(d['users'])} · в боте: {f(d['bot_users'])}\nНовых за сутки: {f(d['new_day'])} · за неделю: {f(d['new_week'])}\n"
               f"Активных за сутки: {f(d['active_day'])} · за неделю: {f(d['active_week'])} · онлайн: {f(d['online'])}\n\n"
               f"<b>Деньги</b>\nПополнений: {f(d['payments'])} на {f(d['paid_stars'])} ⭐ (за сутки {f(d['paid_day'])} ⭐)\nЗвёзд на балансах: {f(d['balances'])} ⭐\n\n"
               f"<b>Общение</b>\nГрупп: {f(d['chats'])} · каналов: {f(d['channels'])} · личных: {f(d['dms'])}\nСообщений: {f(d['messages'])} · передач подарков: {f(d['transfers'])}\n\n"
               f"Промокодов активировано: {f(d['promo_uses'])} · заданий выполнено: {f(d['tasks_done'])}" + push_line())


def push_line():
    try:
        import crm
        p = crm.stats(sys.modules["admin"], int(time.time()))
        return f"\n\nНапоминаний за неделю: {p['sent']} · получили {p['users']} · вернулись {p['back']}"
    except Exception:
        return ""


def draft_controls(admin):
    d = drafts[admin]
    n = len(state["subs"])
    kb = {"inline_keyboard": [
        [{"text": ("Кнопка «Играть»: вкл" if d["play"] else "Кнопка «Играть»: выкл"), "callback_data": "adm_bc_play"}],
        [{"text": "Отправить себе", "callback_data": "adm_bc_test"}, {"text": f"Разослать всем ({n})", "callback_data": "adm_bc_ask"}],
        [{"text": "Отмена", "callback_data": "adm_bc_cancel"}]]}
    return kb


def on_admin_draft(m):
    admin = m["from"]["id"]
    admin_wait.pop(admin, None)
    drafts[admin] = {"chat": m["chat"]["id"], "msg": m["message_id"], "play": True}
    send(admin, f"{e('think')} <b>Черновик рассылки готов.</b> Сообщение выше уйдёт как есть: оформление, эмодзи и вложения сохранятся.",
         reply_markup=draft_controls(admin))


def on_admin_callback(q, data):
    admin, chat, mid = q["from"]["id"], q["message"]["chat"]["id"], q["message"]["message_id"]
    if data == "adm_stats":
        return admin_stats(chat)
    if data == "adm_bc":
        admin_wait[admin] = "bc"
        return send(chat, f"{e('point')} Пришлите сообщение для рассылки. Можно текст с форматированием и премиум-эмодзи, фото, видео, GIF, файл или голосовое.",
                    reply_markup={"inline_keyboard": [[{"text": "Отмена", "callback_data": "adm_bc_cancel"}]]})
    d = drafts.get(admin)
    if data == "adm_bc_cancel":
        admin_wait.pop(admin, None)
        drafts.pop(admin, None)
        return call("editMessageText", chat_id=chat, message_id=mid, text="Рассылка отменена.")
    if not d:
        return send(chat, "Черновик не найден, начните заново: /admin")
    if data == "adm_bc_play":
        d["play"] = not d["play"]
        return call("editMessageReplyMarkup", chat_id=chat, message_id=mid, reply_markup=draft_controls(admin))
    if data == "adm_bc_test":
        threading.Thread(target=broadcast_copy, args=(admin, [admin], d["chat"], d["msg"], bc_markup(d["play"]), "Тестовая рассылка"), daemon=True).start()
        return
    if data == "adm_bc_ask":
        n = len(state["subs"])
        return call("editMessageReplyMarkup", chat_id=chat, message_id=mid, reply_markup={"inline_keyboard": [
            [{"text": f"Да, разослать {n} пользователям", "callback_data": "adm_bc_go", "style": "danger"}],
            [{"text": "Назад", "callback_data": "adm_bc_back"}]]})
    if data == "adm_bc_back":
        return call("editMessageReplyMarkup", chat_id=chat, message_id=mid, reply_markup=draft_controls(admin))
    if data == "adm_bc_go":
        drafts.pop(admin, None)
        call("editMessageText", chat_id=chat, message_id=mid, text="Рассылка началась…")
        threading.Thread(target=broadcast_copy, args=(admin, list(state["subs"]), d["chat"], d["msg"], bc_markup(d["play"]), "Рассылка", mid), daemon=True).start()


# ---------- поддержка ----------
def ask_support(chat, uid):
    waiting_support[uid] = time.time()
    send(chat, f"{e('think')} <b>Поддержка DuckChance</b>\n\nОпишите вопрос одним сообщением, можно приложить скриншот.",
         reply_markup={"inline_keyboard": [[{"text": "Отмена", "callback_data": "support_cancel"}]]})


# Группа поддержки с темами. Владелец добавляет бота в группу (кнопка в админке → «Команда») или пишет в ней /support.
# У каждого игрока своя тема: его сообщения приходят туда, ответ команды в теме уходит игроку от имени бота.
# Значок темы: ❗ ждёт ответа, 💬 ответили, ✅ закрыта. Сообщения, которые начинаются с «/», игрок не видит.
ICONS = {"wait": ("❗", "❓"), "answer": ("💬", "🗣"), "done": ("✅", "🏁")}
CONTENT = ("text", "photo", "video", "animation", "document", "voice", "audio", "video_note", "sticker", "location", "contact", "poll", "story")
_icons = {}


class TgError(Exception):
    pass


def sup(method, **params):
    """Запрос к Telegram с понятным текстом ошибки."""
    try:
        return call(method, **params)
    except urllib.error.HTTPError as err:
        try:
            text = json.loads(err.read()).get("description", "")
        except ValueError:
            text = ""
        raise TgError(text or f"HTTP {err.code}") from None


def quiet(method, **params):
    try:
        return sup(method, **params)
    except Exception as err:
        print("Поддержка,", method, err, flush=True)


def has_content(m):
    return any(k in m for k in CONTENT)


def support_info():
    """Для админки: подключена ли группа и сколько вопросов ждёт ответа."""
    ts = list(state["topics"].values())
    try:
        link = f"https://t.me/{bot_name()}?startgroup=support&admin=manage_topics"
    except Exception:
        link = ""
    return {"group": (state["sup"] or {}).get("title"), "open": sum(1 for t in ts if t.get("open")),
            "wait": sum(1 for t in ts if t.get("open") and t.get("icon") == "wait"), "add": link}


def icon_id(kind):
    if not _icons:
        for st in sup("getForumTopicIconStickers"):
            _icons[st["emoji"].replace("\ufe0f", "")] = st["custom_emoji_id"]
    return next((_icons[x] for x in ICONS[kind] if x in _icons), None)


def set_icon(t, kind):
    if t.get("icon") == kind:
        return
    try:
        sup("editForumTopic", chat_id=state["sup"]["chat"], message_thread_id=t["t"], icon_custom_emoji_id=icon_id(kind) or "")
    except Exception as err:
        print("Значок темы:", err, flush=True)
    t["icon"] = kind


def topic_kb(uid, is_open):
    kb = {"inline_keyboard": [[{"text": "Закрыть вопрос", "callback_data": f"sup_close:{uid}", "icon_custom_emoji_id": DUCK["ok"][1]} if is_open
                                 else {"text": "Открыть снова", "callback_data": f"sup_open:{uid}", "icon_custom_emoji_id": DUCK["point"][1]}]]}
    return kb if premium["text"] else strip_premium({"reply_markup": kb})["reply_markup"]


def new_topic(u):
    uid, chat = u["id"], state["sup"]["chat"]
    name = " ".join(x for x in (u.get("first_name"), u.get("last_name")) if x) or "Игрок"
    try:
        icon = icon_id("wait")
    except Exception:
        icon = None
    th = sup("createForumTopic", chat_id=chat, name=f"ID:{uid} {name}"[:128], **({"icon_custom_emoji_id": icon} if icon else {}))["message_thread_id"]
    t = state["topics"][str(uid)] = {"t": th, "open": True, "icon": "wait", "head": True}
    save_state()
    row = user_row(uid) or {}
    try:
        gifts = len(json.loads(row.get("gifts") or "[]"))
    except ValueError:
        gifts = 0
    try:
        card = send(chat, f'{e("hi")} <b><a href="tg://user?id={uid}">{escape(name)}</a></b>' + (f" @{escape(u['username'])}" if u.get("username") else "")
                    + f"\nID <code>{uid}</code>\n\n{e('money')} Баланс: <b>{fmt(row.get('balance') or 0)} ⭐</b>\n{e('party')} Подарков: <b>{gifts}</b>"
                    + ("\n\n<b>Заблокирован</b>" if row.get("banned") else "")
                    + "\n\n<blockquote>Пишите ответ прямо сюда. Сообщение с / в начале игрок не увидит</blockquote>",
                    message_thread_id=th, reply_markup=topic_kb(uid, True))
        t["card"] = card["message_id"]
    except Exception as err:
        print("Карточка темы не вышла:", err, flush=True)
    return t


def to_topic(m):
    """Сообщение игрока в его тему. Тему удалили: создаём новую."""
    u, chat = m["from"], state["sup"]["chat"]
    t = state["topics"].get(str(u["id"])) or new_topic(u)
    if not t.get("open"):
        quiet("reopenForumTopic", chat_id=chat, message_thread_id=t["t"])
        mark_open(u["id"], t, True)
    copy = lambda th: sup("copyMessage", chat_id=chat, from_chat_id=m["chat"]["id"], message_id=m["message_id"], message_thread_id=th)
    try:
        copy(t["t"])
    except TgError as err:
        if not re.search(r"thread|topic", str(err), re.I):
            raise
        t = new_topic(u)
        copy(t["t"])
    set_icon(t, "wait")
    t["head"] = True
    save_state()


def mark_open(uid, t, is_open):
    t["open"] = is_open
    if t.get("card"):
        quiet("editMessageReplyMarkup", chat_id=state["sup"]["chat"], message_id=t["card"], reply_markup=topic_kb(uid, is_open))
    save_state()


def close_ticket(uid, t, close=True):
    if not t.get("open"):
        return
    set_icon(t, "done")
    if close:
        quiet("closeForumTopic", chat_id=state["sup"]["chat"], message_thread_id=t["t"])
    mark_open(uid, t, False)
    try:
        send(uid, f"{e('ok')} Вопрос закрыт. Появится новый, напишите: /support")
    except Exception as err:
        print("Игроку не дошло, что вопрос закрыт:", err, flush=True)


def on_support_callback(q, data):
    act, _, uid = data.partition(":")
    t = state["topics"].get(uid)
    here = state["sup"] and q["message"]["chat"]["id"] == state["sup"]["chat"]
    call("answerCallbackQuery", callback_query_id=q["id"], **({} if here and t else {"text": "Вопрос не найден"}))
    if not here or not t:
        return
    if act == "sup_close":
        close_ticket(int(uid), t)
    elif act == "sup_open" and not t.get("open"):
        quiet("reopenForumTopic", chat_id=state["sup"]["chat"], message_thread_id=t["t"])
        set_icon(t, "answer")
        mark_open(int(uid), t, True)


def bind_support(m, off=False):
    chat, uid = m["chat"], (m.get("from") or {}).get("id")
    say = lambda text: send(chat["id"], text, **({"message_thread_id": m["message_thread_id"]} if m.get("is_topic_message") else {}))
    if uid not in ADMINS:
        return say(f"{e('think')} Подключить группу может только владелец бота. Если вы владелец, выключите анонимность администратора.")
    if off:
        state["sup"], state["topics"] = None, {}
        save_state()
        return say(f"{e('ok')} Группа отключена. Вопросы снова приходят владельцу в личку.")
    try:
        full = sup("getChat", chat_id=chat["id"])
        me = sup("getChatMember", chat_id=chat["id"], user_id=sup("getMe")["id"])
    except TgError as err:
        return say(f"{e('think')} Telegram ответил: {escape(err)}")
    if not full.get("is_forum"):
        return say(f"{e('think')} Включите в настройках группы «Темы» и напишите /support")
    if me.get("status") != "administrator" or not me.get("can_manage_topics"):
        return say(f"{e('think')} Сделайте бота администратором с правом «Управление темами» и напишите /support")
    if (state["sup"] or {}).get("chat") != chat["id"]:
        state["topics"] = {}              # темы из прошлой группы сюда не относятся
    state["sup"] = {"chat": chat["id"], "title": chat.get("title") or "Поддержка"}
    save_state()
    say(f"{e('party')} <b>Поддержка подключена</b>\n\n{e('point')} У каждого игрока своя тема\n{e('love')} Ответ в теме сразу уходит игроку\n"
        f"{e('ok')} Закрыть вопрос: кнопка в теме или /close\n\n<blockquote>❗ ждёт ответа  💬 ответили  ✅ закрыт</blockquote>")


def on_group(m):
    """Сообщения в группах: бот отвечает только в группе поддержки."""
    chat, text = m["chat"]["id"], m.get("text") or ""
    words = text.split()
    cmd, _, to = (words[0].lower() if words and text.startswith("/") else "").partition("@")
    if to and to != bot_name().lower():
        return
    if cmd == "/support" or (cmd == "/start" and words[1:] == ["support"]):
        return bind_support(m, off=words[1:] == ["off"])
    if not state["sup"] or chat != state["sup"]["chat"]:
        return
    if m.get("migrate_to_chat_id"):
        state["sup"]["chat"] = m["migrate_to_chat_id"]
        return save_state()
    uid, t = next(((int(k), v) for k, v in state["topics"].items() if v["t"] == m.get("message_thread_id")), (None, None))
    if not t:
        return
    if "forum_topic_closed" in m or cmd == "/close":
        return close_ticket(uid, t, close=cmd == "/close")
    if "forum_topic_reopened" in m:
        return mark_open(uid, t, True)
    if cmd or text.startswith("/") or not has_content(m):
        return
    try:
        if t.get("head"):                 # подпись один раз на каждый вопрос, дальше обычная переписка
            tg("sendMessage", chat_id=uid, text=f"{e('love')} <b>Ответ поддержки</b>", parse_mode="HTML")
        sup("copyMessage", chat_id=uid, from_chat_id=chat, message_id=m["message_id"])
    except Exception as err:
        gone = "blocked" in str(err) or getattr(err, "code", 0) == 403
        return send(chat, f"{e('think')} " + ("Игрок заблокировал бота, ответ не дошёл" if gone else f"Не доставлено: {escape(err)}"), message_thread_id=t["t"])
    t["head"] = False
    quiet("setMessageReaction", chat_id=chat, message_id=m["message_id"], reaction=[{"type": "emoji", "emoji": "👌"}])
    if t.get("open"):
        set_icon(t, "answer")
    save_state()


def ticket_open(uid):
    return bool(state["sup"] and (state["topics"].get(str(uid)) or {}).get("open"))


def to_support(m):
    u = m["from"]
    if state["sup"]:
        again = ticket_open(u["id"])
        try:
            to_topic(m)
        except Exception as err:          # группу удалили или забрали права: вопрос не теряем, он уйдёт владельцу в личку
            print("Вопрос не попал в группу поддержки:", err, flush=True)
        else:
            if again:
                quiet("setMessageReaction", chat_id=m["chat"]["id"], message_id=m["message_id"], reaction=[{"type": "emoji", "emoji": "👌"}])
            else:
                send(m["chat"]["id"], f"{e('ok')} <b>Вопрос у поддержки</b>\n\nОтветим здесь. Можно дописать или приложить скриншот")
            return
    head = f"Вопрос в поддержку от <b>{escape(u.get('first_name', ''))}</b>" + (f" @{u['username']}" if u.get("username") else "") + f" (id {u['id']})\n<i>Ответьте на сообщение ниже, и бот перешлёт ответ.</i>"
    ok = False
    for admin in ADMINS:
        try:
            call("sendMessage", chat_id=admin, text=head, parse_mode="HTML")
            c = call("copyMessage", chat_id=admin, from_chat_id=m["chat"]["id"], message_id=m["message_id"])
            state["tickets"][f"{admin}:{c['message_id']}"] = u["id"]
            ok = True
        except Exception as err:
            print("Не удалось передать вопрос админу", admin, err, flush=True)
    save_state()
    if ok:
        send(m["chat"]["id"], f"{e('ok')} Вопрос отправлен. Ответим здесь.")
    else:
        send(m["chat"]["id"], "Не удалось отправить, попробуйте позже.")


def from_support(m):
    """Админ ответил на пересланный вопрос: возвращаем ответ игроку."""
    rep = m.get("reply_to_message") or {}
    uid = state["tickets"].get(f"{m['chat']['id']}:{rep.get('message_id')}")
    if not uid:
        return False
    try:
        send(uid, f"{e('love')} <b>Ответ поддержки</b>")
        call("copyMessage", chat_id=uid, from_chat_id=m["chat"]["id"], message_id=m["message_id"])
        send(m["chat"]["id"], "Ответ отправлен.")
    except Exception as err:
        send(m["chat"]["id"], f"Не доставлено: {escape(err)}")
    return True


# ---------- команды ----------
def on_start(m):
    uid, arg = m["from"]["id"], (m.get("text", "").split(" ", 1) + [""])[1].strip()
    with lock:
        is_new = uid not in seen
        seen.add(uid)
        save_json(SEEN, sorted(seen))
        if uid not in state["subs"]:
            state["subs"].append(uid)
    save_state()
    ref = arg[4:] if arg.startswith("ref_") and arg[4:].isdigit() else ""
    chat = arg[5:] if arg.startswith("chat_") and arg[5:].isdigit() else ""
    if chat:   # приглашение в группу или канал внутри приложения
        send(m["chat"]["id"], f"{e('point')} Вас пригласили в чат", reply_markup=play_button("Открыть чат", chat=chat))
        return
    try:
        tg("sendPhoto", chat_id=m["chat"]["id"], photo=BANNER, caption=welcome(), parse_mode="HTML", reply_markup=main_menu(ref))
    except Exception as err:   # картинка не загрузилась: присылаем текстом
        print("Баннер не отправился:", err, flush=True)
        send(m["chat"]["id"], welcome(), reply_markup=main_menu(ref))
    # бонус пригласившему: только за нового человека и не за самого себя
    if ref and is_new and int(ref) != uid:
        name = escape(m["from"].get("first_name", "Друг"))
        adm = sys.modules.get("admin")
        bonus = ref_bonus()
        try:
            if not adm or not adm.ref_add(uid, int(ref)) or not bonus:
                raise RuntimeError("бонус не записан")
            send(int(ref), f"{e('party')} Новый друг: {name}. <b>+{bonus} ⭐</b> после первой игры или пополнения.",
                 reply_markup=play_button("Открыть DuckChance"))
            print("Приглашение:", ref, "<-", uid, flush=True)
        except Exception as err:  # пригласивший мог не запускать бота или заблокировать его
            print("Не удалось написать пригласившему", ref, err, flush=True)


def on_command(m, cmd):
    uid, chat = m["from"]["id"], m["chat"]["id"]
    if cmd == "play":
        send(chat, f"{e('fire')} Открыть DuckChance:", reply_markup=main_menu())
    elif cmd == "profile":
        threading.Thread(target=send_profile, args=(chat, uid, m["from"]), daemon=True).start()
    elif cmd == "egg":
        send(chat, f"{e('party')} Бесплатное яйцо раз в день",
             reply_markup=play_button("Разбить яйцо", open="egg"))
    elif cmd == "chats":
        send(chat, f"{e('love')} Личные сообщения, группы и каналы",
             reply_markup=play_button("Открыть чаты", open="chats"))
    elif cmd == "invite":
        threading.Thread(target=send_invite, args=(chat, uid, m["from"]), daemon=True).start()
    elif cmd == "support":
        ask_support(chat, uid)
    elif cmd == "admin" and staff_rights(uid):
        admin_menu(chat, staff_rights(uid))
    elif cmd == "help":
        send(chat, HELP, reply_markup=play_button("Играть"))
    elif cmd == "stop":
        with lock:
            if uid not in state["muted"]:
                state["muted"].append(uid)
        save_state()
        send(chat, "Напоминания выключены. Включить снова: /remind")
    elif cmd == "remind":
        with lock:
            state["muted"] = [x for x in state["muted"] if x != uid]
        save_state()
        send(chat, f"{e('ok')} Напоминания включены. Выключить: /stop")


def on_callback(q):
    data, chat, uid = q.get("data"), q["message"]["chat"]["id"], q["from"]["id"]
    if data and data.startswith("adm_"):
        call("answerCallbackQuery", callback_query_id=q["id"])
        mine = staff_rights(uid)
        if "content" in mine or (mine and data == "adm_stats"):      # рассылка: только с правом на неё
            on_admin_callback(q, data)
        return
    if data and data.startswith("sup_"):
        return on_support_callback(q, data)
    call("answerCallbackQuery", callback_query_id=q["id"], **({"text": "Загружаем профиль…"} if data == "profile" else {"text": "Готовим приглашение…"} if data == "invite" else {}))
    if data == "mute":
        with lock:
            if uid not in state["muted"]:
                state["muted"].append(uid)
        save_state()
        send(chat, "Хорошо, больше не пишем. Передумаете: /remind")
    elif data == "help":
        send(chat, HELP, reply_markup=play_button("Играть"))
    elif data == "profile":
        threading.Thread(target=send_profile, args=(chat, uid, q["from"]), daemon=True).start()
    elif data == "support":
        ask_support(chat, uid)
    elif data == "invite":
        threading.Thread(target=send_invite, args=(chat, uid, q["from"]), daemon=True).start()
    elif data == "support_cancel":
        waiting_support.pop(uid, None)
        try:
            call("deleteMessage", chat_id=chat, message_id=q["message"]["message_id"])
        except Exception:
            pass


# ---------- умные напоминания: кому и что писать, решает server/crm.py ----------
def remind_loop():
    time.sleep(20)
    ready = False
    while True:
        adm = sys.modules.get("admin")
        try:
            if adm and adm.settings().get("smart_push", True) and not adm.settings().get("maintenance"):
                import crm
                if not ready:
                    crm.init(adm)
                    ready = True
                remind_round(adm, crm)
        except Exception as err:
            print("Ошибка напоминаний:", err, flush=True)
        time.sleep(600)


def remind_round(adm, crm):
    sent = gone = 0
    muted = set(state["muted"])
    for uid in [u for u in list(state["subs"]) if u not in muted]:
        try:
            m = crm.plan(adm, uid, int(time.time()))
            if not m:
                continue
            kb = {"inline_keyboard": [[app_btn(m["button"], open=m["open"])], [{"text": "Не писать мне", "callback_data": "mute"}]]}
            send(uid, f"{e(m['emoji'])} {m['text']}", reply_markup=kb)
            crm.sent(adm, uid, m, int(time.time()))
            sent += 1
        except urllib.error.HTTPError as err:
            if err.code == 403:          # человек заблокировал бота: больше не пишем
                with lock:
                    state["subs"] = [x for x in state["subs"] if x != uid]
                gone += 1
            elif err.code == 429:        # Telegram просит подождать: продолжим в следующий заход
                break
        except Exception as err:
            print("Напоминание не вышло:", err, flush=True)
        time.sleep(0.05)                 # не больше 20 сообщений в секунду
    if gone:
        save_state()
    if sent or gone:
        print(f"Напоминания: отправлено {sent}, заблокировали {gone}", flush=True)


def set_commands(uid):
    """Тем, у кого есть доступ в админку, в меню команд добавляется /admin."""
    if staff_rights(uid):
        quiet("setMyCommands", commands=COMMANDS + [{"command": "admin", "description": "Админка"}], scope={"type": "chat", "chat_id": uid})


def main():
    offset = 0
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    try:
        call("setMyCommands", commands=COMMANDS)
        for a in ADMINS:          # админам в меню команд ещё и /admin
            set_commands(a)
    except Exception as err:
        print("Команды не установлены:", err, flush=True)
    threading.Thread(target=remind_loop, daemon=True).start()
    print("Бот запущен", flush=True)
    while True:
        try:
            updates = call("getUpdates", offset=offset, timeout=50,
                           allowed_updates=["message", "pre_checkout_query", "callback_query"])
        except Exception as err:  # сеть моргнула: ждём и пробуем снова
            print("Ошибка сети:", err, flush=True)
            time.sleep(3)
            continue
        for u in updates:
            offset = u["update_id"] + 1
            try:
                q = u.get("pre_checkout_query")
                if q:
                    ok = q.get("currency") == "XTR" and q.get("invoice_payload", "").startswith("stars_")
                    adm = sys.modules.get("admin")
                    s = adm.settings() if adm else {}
                    closed = not adm or not adm.deposits_on(s) or s.get("maintenance")
                    why = "Счёт не распознан" if not ok else "Пополнение временно недоступно"
                    ok = ok and not closed      # без сервера звёзды некуда начислить: оплату не принимаем
                    call("answerPreCheckoutQuery", pre_checkout_query_id=q["id"], ok=ok, **({} if ok else {"error_message": why}))
                    print("Счёт", q["invoice_payload"], "от", q["from"]["id"], "подтверждён" if ok else "отклонён", flush=True)
                if u.get("callback_query"):
                    on_callback(u["callback_query"])
                m = u.get("message") or {}
                if m.get("chat", {}).get("type") not in (None, "private"):
                    if m["chat"]["type"] in ("group", "supergroup"):
                        on_group(m)     # группа поддержки; в остальных группах бот молчит
                    continue
                p = m.get("successful_payment")
                text = m.get("text", "")
                uid = (m.get("from") or {}).get("id")
                if p:
                    line = {"time": int(time.time()), "user": uid, "stars": p["total_amount"], "payload": p["invoice_payload"], "charge": p["telegram_payment_charge_id"]}
                    with open(LOG, "a") as f:
                        f.write(json.dumps(line) + "\n")
                    print("Оплата:", line, flush=True)
                    try:     # звёзды начисляет сервер выдачей: приложение заберёт их, даже если закрылось после оплаты
                        sys.modules["admin"].record_payment(uid, p["total_amount"], p["invoice_payload"], p["telegram_payment_charge_id"])
                    except Exception as err:
                        print("ОПЛАТА НЕ ЗАПИСАНА В БАЗУ, начислить вручную:", line, repr(err), flush=True)
                    send(m["chat"]["id"], f"{e('money')} Оплата прошла: <b>+{p['total_amount']} ⭐</b> на балансе.", reply_markup=play_button("Играть"))
                elif uid in ADMINS and m.get("reply_to_message") and from_support(m):
                    pass
                elif admin_wait.get(uid) == "bc" and "content" in staff_rights(uid) and not text.startswith("/"):
                    on_admin_draft(m)
                elif text.startswith("/start"):
                    on_start(m)
                elif text.startswith("/"):
                    waiting_support.pop(uid, None)
                    on_command(m, text[1:].split()[0].split("@")[0].lower())
                elif m and has_content(m) and (uid in waiting_support or ticket_open(uid)):
                    waiting_support.pop(uid, None)
                    to_support(m)
            except Exception as err:
                print("Ошибка обработки:", err, flush=True)


if __name__ == "__main__":
    main()
