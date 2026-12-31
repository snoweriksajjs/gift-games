"""Умные напоминания бота: кому, когда и что написать.

Игроку пишем не каждый день подряд, а по тому, сколько его не было: через день, 3, 7, 14 и 30 дней. После 30 дней молчим.
Вернулся — отсчёт начинается заново. Пишем в тот час, когда он обычно играет (с 12 до 21 по Москве).
Тому, кто только что много проиграл, неделю не пишем. Бонус бывает на 7-й и 30-й день, не чаще раза в 45 дней, с отыгрышем.
Правда в текстах обязательна: выигрыш не обещаем, сроков, которых нет, не выдумываем."""
import json, time
from html import escape

HOUR, DAY, MSK = 3600, 86400, 3 * 3600
STEPS = [("d1", 20 * HOUR), ("d3", 3 * DAY), ("d7", 7 * DAY), ("d14", 14 * DAY), ("d30", 30 * DAY)]
BONUS = {"d7": 15, "d30": 25}
BONUS_EVERY = 45 * DAY
GIVE_UP = 60 * DAY            # не был дольше: не трогаем
BIG_LOSS = 1000               # столько звёзд в минус за последние трое суток игры: неделю не зовём
H_FROM, H_TO, H_DEFAULT = 12, 21, 18

# {n} имя, {g} самый дорогой подарок, {s} баланс, {b} бонус. (условие, эмодзи, текст, кнопка, что открыть)
TEXTS = {
    "new": {
        "d1": [("", "think", "<b>{n}, минута в приложении и всё? Серьёзно?</b>\n\nДаже яйцо целое, а оно бесплатное", "Разбить яйцо", "egg"),
               ("", "hi", "<b>{n}, твоё первое яйцо так и лежит целое</b>\n\nРазбить его секунд пять. Внутри звёзды", "Разбить яйцо", "egg")],
        "d3": [("", "cool", "<b>Спорим, ты даже не знаешь, что внутри</b>\n\nБесплатное яйцо ждёт. Три тапа и узнаешь", "Проверить", "egg")],
        "d7": [("", "party", "<b>{n}, держи {b} ⭐ просто так</b>\n\nНа первую игру. Уже ждут в приложении", "Забрать {b} ⭐", "egg"),
               ("nobonus", "think", "<b>{n}, неделя прошла, яйцо всё ещё целое</b>\n\nУ кого-то железные нервы", "Разбить яйцо", "egg")]},
    "old": {
        "d1": [("g", "wow", "<b>{g} скучает</b>\n\nЛежит у тебя в профиле и ждёт хозяина. А рядом новое бесплатное яйцо", "Навестить", "egg"),
               ("s", "money", "<b>{n}, у тебя на балансе {s} ⭐</b>\n\nИ сегодняшнее яйцо ещё не разбито. Оно бесплатное", "Разбить яйцо", "egg"),
               ("", "party", "<b>Новое яйцо, {n}</b>\n\nВчерашнее уже не вернуть, сегодняшнее ещё можно", "Разбить яйцо", "egg"),
               ("", "think", "<b>Что сегодня в яйце, {n}?</b>\n\nЯ знаю. Не скажу", "Узнать", "egg")],
        "d3": [("g", "think", "<b>{n}, а как же {g}?</b>\n\nТри дня лежит без присмотра", "Проверить", "profile"),
               ("s", "cool", "<b>{s} ⭐ лежат без дела третий день</b>\n\nУ меня бы не залежались", "Открыть", "egg"),
               ("", "point", "<b>Три дня тишины. Обиделись?</b>\n\nЯйцо бесплатное, мириться можно с него", "Помириться", "egg")],
        "d7": [("", "party", "<b>{n}, неделя без тебя. Лови {b} ⭐</b>\n\nЭто подарок, пополнять ничего не надо. Уже ждут в приложении", "Забрать {b} ⭐", "egg"),
               ("nobonus", "hi", "<b>Неделя, {n}</b>\n\nСемь яиц мимо. Сегодняшнее ещё твоё", "Разбить яйцо", "egg")],
        "d14": [("g", "wow", "<b>{g} всё ещё твой</b>\n\nДве недели прошло, а он на месте. Глянь", "Посмотреть", "profile"),
                ("", "think", "<b>{n}, две недели. Мы вообще ещё общаемся?</b>\n\nЗагляни на минуту, яйцо сегодня бесплатное", "Заглянуть", "egg")],
        "d30": [("", "love", "<b>{n}, это последнее сообщение</b>\n\nМесяц тебя нет, больше не надоедаю. На прощание {b} ⭐, лежат в приложении", "Забрать {b} ⭐", "egg"),
                ("nobonus", "love", "<b>{n}, больше не надоедаю</b>\n\nМесяц тебя нет, так что это последнее. Захочешь вернуться, всё на месте", "Открыть", "egg")]},
}


def init(adm):
    adm.run("CREATE TABLE IF NOT EXISTS push_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER, kind TEXT, step TEXT, "
            "var INTEGER, bonus INTEGER, at INTEGER)")
    adm.run("CREATE INDEX IF NOT EXISTS push_log_user ON push_log (user, at)")


def player(adm, uid):
    """Всё, что нужно знать об игроке, или None, если он ещё не открывал приложение."""
    u = adm.q1("SELECT name, seen, banned FROM users WHERE id=?", uid)
    if not u:
        return None
    w = adm.q1("SELECT balance, stats FROM wallets WHERE user=?", uid) or {"balance": 0, "stats": "{}"}
    import catalog
    gifts = [catalog.get(r["gift"]) for r in adm.q("SELECT gift FROM inventory WHERE user=?", uid)]
    top = max((g for g in gifts if g), key=lambda g: g["price"], default=None)
    seen = u["seen"] or 0
    hour = adm.q1("SELECT CAST(strftime('%H', at + ?, 'unixepoch') AS INTEGER) h, COUNT(*) n FROM ledger WHERE user=? AND at>? "
                  "GROUP BY h ORDER BY n DESC LIMIT 1", MSK, uid, seen - 60 * DAY)
    lost = adm.q1("SELECT COALESCE(SUM(delta), 0) s FROM ledger WHERE user=? AND at>? AND reason<>'Пополнение'", uid, seen - 3 * DAY)["s"]
    return {"name": u["name"] or "Игрок", "seen": seen, "banned": bool(u["banned"]), "balance": w["balance"] or 0,
            "played": int(json.loads(w["stats"] or "{}").get("spins", 0)) > 0, "gift": top["gift"] if top else "",
            "hour": min(H_TO, max(H_FROM, hour["h"])) if hour else H_DEFAULT, "lost": -lost}


def due(p, last, now):
    """Какой шаг пора отправить. last: последняя отправка {"step", "at"} или None."""
    away = now - p["seen"]
    if (now + MSK) // DAY == (p["seen"] + MSK) // DAY:      # сегодня уже заходил: яйцо могло быть разбито
        return None
    if p["banned"] or away > GIVE_UP or time.gmtime(now + MSK).tm_hour != p["hour"]:
        return None
    sent = -1
    if last and last["at"] > p["seen"]:                 # после прошлого напоминания не заходил
        if now - last["at"] < 20 * HOUR:
            return None
        sent = [s for s, _ in STEPS].index(last["step"])
    ready = [i for i, (_, t) in enumerate(STEPS) if away >= t]
    if not ready or ready[-1] <= sent:
        return None
    step = STEPS[ready[-1]][0]
    if p["lost"] >= BIG_LOSS and away < 7 * DAY:
        return None
    if step not in TEXTS["old" if p["played"] else "new"]:
        return None
    return step


def compose(p, step, uid, n, can_bonus):
    """Текст под игрока: вариант чередуется, чтобы не повторяться."""
    kind = "old" if p["played"] else "new"
    bonus = BONUS.get(step, 0) if can_bonus else 0
    ok = {"": step not in BONUS or bonus, "g": p["gift"], "s": p["balance"] >= 50, "nobonus": step in BONUS and not bonus}
    fit = [(i, t) for i, t in enumerate(TEXTS[kind][step]) if ok[t[0]]]
    i, (_, emoji, text, button, where) = fit[(uid + n) % len(fit)]
    f = {"n": escape(p["name"].split()[0][:24] if p["name"].split() else "Игрок"), "g": escape(p["gift"]),
         "s": f"{p['balance']:,}".replace(",", " "), "b": bonus}
    return {"kind": kind, "var": i, "bonus": bonus, "emoji": emoji, "text": text.format(**f), "button": button.format(**f), "open": where}


def plan(adm, uid, now):
    p = player(adm, uid) if adm.settings().get("free_egg", True) else None      # тексты зовут за яйцом: без него молчим
    if not p:
        return None
    last = adm.q1("SELECT step, at FROM push_log WHERE user=? ORDER BY id DESC LIMIT 1", uid)
    step = due(p, last, now)
    if not step:
        return None
    n = adm.q1("SELECT COUNT(*) n FROM push_log WHERE user=?", uid)["n"]
    had = adm.q1("SELECT 1 x FROM push_log WHERE user=? AND bonus>0 AND at>?", uid, now - BONUS_EVERY)
    return {"step": step, **compose(p, step, uid, n, not had)}


def sent(adm, uid, m, now):
    """Сообщение дошло: запомнить и положить подарок."""
    adm.run("INSERT INTO push_log (user, kind, step, var, bonus, at) VALUES (?, ?, ?, ?, ?, ?)", uid, m["kind"], m["step"], m["var"], m["bonus"], now)
    if m["bonus"]:
        adm.run("INSERT INTO grants (user, kind, amount, gift, wager, note, created) VALUES (?, 'add', ?, NULL, ?, 'Подарок от DuckChance', ?)",
                uid, m["bonus"], float(adm.settings().get("bonus_wager") or 0), now)


def stats(adm, now, days=7):
    """Сколько игроков получили напоминание и сколько из них потом зашли."""
    r = adm.q1("SELECT COUNT(*) n, COUNT(DISTINCT user) u FROM push_log WHERE at>?", now - days * DAY)
    back = adm.q1("SELECT COUNT(DISTINCT p.user) n FROM push_log p JOIN users u ON u.id=p.user WHERE p.at>? AND u.seen>p.at", now - days * DAY)["n"]
    return {"sent": r["n"], "users": r["u"], "back": back}
