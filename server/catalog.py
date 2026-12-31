"""Каталог подарков для сервера: тот же gifts.js, что у сайта. В игре один подарок на коллекцию («c12.0.0»)
с одной ценой: минимальная цена коллекции на рынке (в звёздах). Модель выпадает случайно при выводе.
Номера «c12.5.33» (коллекция.модель.фон) и g0…g8176 остались в инвентарях с прежних версий и на складе NFT:
они читаются как подарок той же коллекции по той же цене."""
import json, math, os, re
from urllib.parse import quote as _quote


def quote(t):
    """На CDN файлы названы с обычным апострофом: «Eve’s Apple» лежит как «Eve's Apple»."""
    return _quote(t.replace("\u2019", "'"))

HERE = os.path.dirname(os.path.abspath(__file__))
CDN = "https://cdn.changes.tg/gifts"
D, floors, _cache = {}, [], {}
ID = re.compile(r"^c(\d+)\.(\d+)\.(\d+)$")


def _load():
    if D:
        return
    for path in (os.path.join(HERE, "gifts.js"), os.path.join(HERE, "..", "gifts.js")):
        if os.path.exists(path):
            src = open(path, encoding="utf-8").read()
            start = src.index("window.GIFT_DATA = ") + len("window.GIFT_DATA = ")
            D.update(json.loads(src[start:src.index(";\n", start)]))
            break
    else:
        raise FileNotFoundError("gifts.js")
    for c in D["cols"]:
        floors.append(c[1])


def parse(gid):
    _load()
    if not isinstance(gid, str):
        return None
    if gid.startswith("g") and gid[1:].isdigit():
        i = int(gid[1:])
        return parse(D["legacy"][i]) if i < len(D["legacy"]) and D["legacy"][i] else None
    m = ID.match(gid)
    if not m:
        return None
    ci, mi, li = map(int, m.groups())
    if ci < len(D["cols"]) and mi < len(D["cols"][ci][2]) and li < len(D["cols"][ci][3]):
        return ci, mi, li
    return None


_names = {}


def _norm(s):
    return re.sub(r"[^0-9a-z]", "", str(s or "").replace("\u2019", "'").lower())


def find(collection, model=None, backdrop=None):
    """Номер подарка по названиям из Telegram (UniqueGift: base_name, model.name, backdrop.name). Важна только коллекция:
    модель и фон нужны админу, чтобы узнать подарок на складе. Коллекции нет в каталоге: None."""
    _load()
    if not _names:
        for ci, c in enumerate(D["cols"]):
            _names[_norm(c[0])] = ci
    ci = _names.get(_norm(collection))
    if ci is None:
        return None
    c = D["cols"][ci]
    mi = next((i for i, m in enumerate(c[2]) if _norm(m[0]) == _norm(model)), 0)
    li = next((i for i, b in enumerate(c[3]) if _norm(D["bds"][b[0]][0]) == _norm(backdrop)), 0)
    return f"c{ci}.{mi}.{li}"


def col(gid):
    """Номер коллекции: подарки одной коллекции в игре одинаковы."""
    p = parse(gid)
    return p[0] if p else None


def get(gid):
    g = _cache.get(gid)
    if g:
        return g
    ci = col(gid)
    if ci is None:
        return None
    name = D["cols"][ci][0]
    g = {"id": gid, "gift": name, "ci": ci, "price": price_of(ci), "img": f"{CDN}/models/{quote(name)}/png/Original.png"}
    _cache[gid] = g
    return g


def price_of(ci):
    """Цена как в браузере: Math.max(1, Math.round(floor)). Округление .5 вверх, как Math.round."""
    return max(1, math.floor(floors[ci] + 0.5))


def best(value):
    """Самый дорогой подарок не дороже суммы (выигрыш превращается в подарок, остаток звёздами)."""
    _load()
    top = max(((price_of(ci), ci) for ci in range(len(floors)) if price_of(ci) <= value), default=None)
    return get(f"c{top[1]}.0.0") if top else None


def max_price():
    """Цена самого дорогого подарка в каталоге (потолок для страйка в апгрейде)."""
    _load()
    return max(price_of(ci) for ci in range(len(floors)))


def base_floors():
    _load()
    return {c[0]: c[1] for c in D["cols"]}


def set_floors(f):
    _load()
    for i, c in enumerate(D["cols"]):
        floors[i] = f.get(c[0]) or c[1]
    for g in list(_cache.values()):
        g["price"] = price_of(g["ci"])


class _Lazy:
    """Похож на словарь {номер: подарок}; values() отдаёт по подарку на коллекцию."""
    def __getitem__(self, k):
        g = get(k)
        if g is None:
            raise KeyError(k)
        return g

    def __contains__(self, k):
        return get(k) is not None

    def get(self, k, default=None):
        return get(k) or default

    def values(self):
        _load()
        return [get(f"c{ci}.0.0") for ci in range(len(D["cols"]))]


def catalog():
    _load()
    return _Lazy()
