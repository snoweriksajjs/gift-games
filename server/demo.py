"""Партнёрский режим: свой баланс и настраиваемые шансы, не трогая настоящие деньги.

Кошелёк лежит в тех же таблицах под номером -id, поэтому с настоящим балансом не пересекается.
Подарки со склада не закрепляет, в ленту, статистику и на вывод не попадает.
Доступ выдаёт админ в карточке игрока (users.partner)."""
import json, sys

G = {}
MAX = 1_000_000
PLAY = {("state",), ("seed",), ("sell",), ("play", "classic"), ("play", "streak"), ("play", "contract"), ("play", "egg")}


def bind(g):
    G.update(g)
    g["add_column"]("users", "partner", "INTEGER")
    g["add_column"]("users", "partner_rtp", "TEXT")


def is_partner(uid):
    return bool((G["q1"]("SELECT partner FROM users WHERE id=?", uid) or {}).get("partner"))


def partner_rtp(uid):
    r = G["q1"]("SELECT partner_rtp FROM users WHERE id=?", abs(uid))
    try:
        return json.loads(r["partner_rtp"]) if r and r.get("partner_rtp") else None
    except (ValueError, TypeError):
        return None


def balance(uid):
    return (G["q1"]("SELECT balance FROM wallets WHERE user=?", -uid) or {}).get("balance", 0)


def handle(method, p, uid, body, query, now):
    bank, err = sys.modules["bank"], G["HttpError"]
    G["admin"].guard(uid)
    if not is_partner(uid):
        raise err(403, "not partner")
    me = -uid
    with bank.tx():
        if not bank.wallet(me):
            bank.do_import(me, {})

    if p == ["demo", "topup"] and method == "POST":
        G["limit"](uid, "demo", 30, 60)
        with bank.tx():
            bank.move(me, bank.as_int(body.get("stars"), 0, MAX, "bad stars") - bank.wallet(me)["balance"], "партнёр: баланс")
            return bank.state(me)

    if p == ["demo", "withdraw"] and method == "POST":
        G["limit"](uid, "demo", 30, 60)
        gift_uid = bank.as_int(body.get("uid"), 1, 10 ** 12, "bad gift")
        with bank.tx():
            row = G["q1"]("SELECT gift FROM inventory WHERE uid=? AND user=?", gift_uid, me)
            if not row:
                raise err(409, "gift not yours")
            gift_id = row["gift"]
            bank.ex("DELETE FROM inventory WHERE uid=? AND user=?", gift_uid, me)
            catalog = sys.modules.get("catalog")
            g = catalog.get(gift_id) if catalog else None
            title = g["gift"] if g else gift_id
            return {"title": title, "state": bank.state(me)}

    if p == ["demo", "rtp"] and method == "POST":
        G["limit"](uid, "demo", 10, 60)
        rtp_val = body.get("rtp")
        if not isinstance(rtp_val, (int, float)) or not (10 <= rtp_val <= 200):
            raise err(400, "bad rtp")
        rtp_val = round(rtp_val)
        G["run"]("UPDATE users SET partner_rtp=? WHERE id=?", json.dumps({"all": rtp_val / 100}), uid)
        return {"ok": True, "rtp": rtp_val}

    if p == ["demo", "config"] and method == "GET":
        pr = partner_rtp(uid)
        rtp_val = round((pr or {}).get("all", G["admin"].settings()["rtp"]) * 100)
        return {"rtp": rtp_val, "balance": balance(uid)}

    if p and p[0] == "w" and tuple(p[1:]) in PLAY:
        return bank.handle(method, p, me, body, query, now)

    raise err(403, "demo")
