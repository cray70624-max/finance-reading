"""数值与单位归一。

年报里同一个数字可能有这些写法：
  1,234,567.89   千分位
  (1,234)        括号表示负数
  -1,234         负号
  —  / - / --    空值或零
  单位：元 / 千元 / 万元
统一换算为「人民币千元」后进入计算层。
"""
import re

_NUM = re.compile(r"^[（(]?-?\d[\d,]*(?:\.\d+)?[)）]?$")
_EMPTY = {"—", "-", "–", "－", "--", "——", "", "/", "不适用"}
_UNIT = re.compile(r"(?:金额)?单位\s*(?:为|[:：])?\s*([人民币]*)\s*(千元|万元|元)")

SCALE = {"元": 0.001, "千元": 1.0, "万元": 10.0}


def is_numeric(text: str) -> bool:
    t = (text or "").strip().replace(" ", "").replace("\u3000", "")
    if t in _EMPTY:
        return True
    return bool(_NUM.match(t))


def parse_number(text: str):
    """返回浮点数；空值返回 None。"""
    t = (text or "").strip().replace(" ", "").replace("\u3000", "")
    if t in _EMPTY:
        return None
    neg = False
    if t.startswith("(") or t.startswith("（"):
        neg = True
    t = t.strip("()（）")
    if t.startswith("-"):
        neg = True
        t = t[1:]
    t = t.replace(",", "")
    if not t:
        return None
    try:
        v = float(t)
    except ValueError:
        return None
    return -v if neg else v


def detect_unit(page_text: str, default: str = "元") -> str:
    m = _UNIT.search(page_text or "")
    if m:
        return m.group(2)
    return default


def to_thousand(v, unit: str):
    if v is None:
        return None
    return v * SCALE.get(unit, 1.0)


def fmt_wan(v, unit="千元"):
    """千元 → 亿元字符串"""
    if v is None:
        return "—"
    return f"{v / 100000:.2f} 亿元"
