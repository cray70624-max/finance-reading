"""PDF → 表格行：定位三表、按列簇切分、抽取行项目与行级锚点。"""
import re
import pymupdf

from .accounts import STATEMENTS
from .normalize import is_numeric, parse_number, detect_unit

YEAR = re.compile(r"^(19|20)\d{2}$")
NOTE_REF = re.compile(r"^[（(]\d{1,3}[)）]$")
NOTE_PAT = re.compile(r"[一二三四五六七八九十]+(?:[、.．]\s*\d+|[（(]\d+[)）])\s*$")
NOTE_PAT2 = re.compile(r"[（(]\d{1,3}[)）]\s*$")

TERMINAL = {
    "bs": ["股东权益合计", "所有者权益合计", "负债和股东权益总计", "负债及股东权益总计"],
    "is": ["归属于母公司", "少数股东损益", "综合收益总额"],
    "cf": ["期末现金及现金等价物余额", "年末现金及现金等价物余额"],
}


def is_value(t):
    """表格里的数值 token。
    排除：附注编号 (63)、四位数年份、以及「七、45」里单独掉出来的小整数。
    真实金额在元/千元口径下至少 4 位，或带千分位/小数点。"""
    s = (t or "").strip()
    if not is_numeric(s):
        return False
    if NOTE_REF.match(s):
        return False
    core = s.strip("()（）-")
    digits = re.sub(r"[^\d]", "", core)
    if YEAR.match(digits):
        return False
    if "," in core or "." in core:
        return True
    return len(digits) >= 4


def top_lines(page, n=10, ocr=None):
    if ocr is not None:
        return [t for _, t in ocr["lines"][:n]]
    out = []
    for b in page.get_text("dict")["blocks"]:
        if b.get("type") != 0:
            continue
        for l in b["lines"]:
            t = "".join(s["text"] for s in l["spans"]).strip()
            if t:
                out.append((l["bbox"][1], t))
    out.sort()
    return [t for _, t in out[:n]]


def page_words(page):
    W, H = page.rect.width, page.rect.height
    words = []
    for w in page.get_text("words"):
        x0, y0, x1, y1, t = w[0], w[1], w[2], w[3], w[4]
        if y1 < 34 or y0 > H - 34:      # 页眉页脚
            continue
        if not t.strip():
            continue
        words.append({"x0": x0, "y0": y0, "x1": x1, "y1": y1,
                      "xc": (x0 + x1) / 2, "yc": (y0 + y1) / 2, "t": t.strip()})
    return words


def group_rows(words, tol=5.2):
    words = sorted(words, key=lambda w: (w["yc"], w["x0"]))
    groups = []
    for w in words:
        if groups and abs(w["yc"] - groups[-1]["yc"]) <= tol:
            g = groups[-1]
            g["items"].append(w)
            g["yc"] = (g["yc"] * g["n"] + w["yc"]) / (g["n"] + 1)
            g["n"] += 1
        else:
            groups.append({"yc": w["yc"], "n": 1, "items": [w]})
    # 第二遍：只有数字、没有文字的「孤立行」并入最近的、还没有数字的完整行。
    # 有些报表相邻列的基线相差 3~7pt，会被第一遍切成两行。
    merged = list(groups)
    for g in [x for x in groups if not _has_text(x)]:
        cands = [x for x in merged if _has_text(x) and not any(is_value(w["t"]) for w in x["items"])]
        if not cands:
            continue
        near = min(cands, key=lambda l: abs(l["yc"] - g["yc"]))
        if abs(near["yc"] - g["yc"]) <= 9.0:
            near["items"].extend(g["items"])
            merged.remove(g)
    out = []
    for g in merged:
        g["items"].sort(key=lambda w: w["x0"])
        g["x0"] = min(i["x0"] for i in g["items"])
        g["x1"] = max(i["x1"] for i in g["items"])
        g["y0"] = min(i["y0"] for i in g["items"])
        g["y1"] = max(i["y1"] for i in g["items"])
        out.append(g)
    return sorted(out, key=lambda g: g["yc"])


def _has_text(g):
    return any(not is_value(w["t"]) for w in g["items"])


def split_columns(nums, k):
    """按数值 token 的中心 x 切成 k 簇：取 k-1 个最大间隙。"""
    xs = sorted(n["xc"] for n in nums)
    if k <= 1 or len(xs) <= k:
        return [sum(xs) / len(xs)] if xs else []
    gaps = sorted(((xs[i + 1] - xs[i], i) for i in range(len(xs) - 1)), reverse=True)[: k - 1]
    cuts = sorted(i for _, i in gaps)
    cols, start = [], 0
    for c in cuts:
        seg = xs[start:c + 1]
        cols.append(sum(seg) / len(seg))
        start = c + 1
    cols.append(sum(xs[start:]) / len(xs[start:]))
    return cols


def extract_page(page, y_from=0.0, ocr=None):
    """返回 {rows:[{label, vals:[str], y, bbox}], cols:n, unit:str}
    y_from：只抽这一行以下的区域（一页里有多张表时用来切段）。
    ocr：图片页的 OCR 结果 {words, lines, text}；不传则读 PDF 文本层。"""
    if ocr is not None:
        words = [w for w in ocr["words"] if w["yc"] >= y_from]
        text = ocr.get("text", "")
    else:
        words = [w for w in page_words(page) if w["yc"] >= y_from]
        text = None
    if not words:
        return {"rows": [], "cols": 0, "unit": "元"}
    groups = group_rows(words)
    top_band = page.rect.height * 0.30

    # 数值 token（排除表头年份、附注编号）
    num_rows = []
    for g in groups:
        nums = [w for w in g["items"] if is_value(w["t"])]
        if nums:
            num_rows.append((g, nums))
    if not num_rows:
        return {"rows": [], "cols": 0, "unit": detect_unit(text if text is not None else page.get_text())}

    max_n = max(len(n) for _, n in num_rows)
    k = 4 if max_n >= 4 else (3 if max_n == 3 else 2)
    all_nums = [w for _, n in num_rows for w in n]
    cols = split_columns(all_nums, k)
    if not cols:
        return {"rows": [], "cols": 0, "unit": detect_unit(text if text is not None else page.get_text())}

    # 表头 y：最后一个数值行的上边界之上，页脚编号之外
    rows = []
    txt_only = [g for g in groups if _has_text(g) and not any(is_value(w["t"]) for w in g["items"])]
    used = set()
    for g, nums in num_rows:
        label_parts = [w["t"] for w in g["items"]
                       if not any(w is n for n in nums) and w["x1"] < cols[0] - 6]
        label = "".join(label_parts).strip()
        if not label:
            # 少数报表把科目名和数字排在不同基线上，按 y 就近取一次
            cands = [t for t in txt_only if id(t) not in used and abs(t["yc"] - g["yc"]) <= 10]
            if cands:
                near = min(cands, key=lambda t: abs(t["yc"] - g["yc"]))
                used.add(id(near))
                label = "".join(w["t"] for w in near["items"] if w["x1"] < cols[0] - 6).strip()
        label = NOTE_PAT.sub("", label).strip()
        label = NOTE_PAT2.sub("", label).strip()
        vals = {}
        for n in nums:
            ci = min(range(len(cols)), key=lambda i: abs(cols[i] - n["xc"]))
            if ci not in vals:
                vals[ci] = n["t"]
        arr = [vals.get(i) for i in range(len(cols))]
        if not label and all(v is None for v in arr):
            continue
        rows.append({
            "label": label,
            "vals": arr,
            "y": g["yc"],
            "bbox": [g["x0"], g["y0"], g["x1"], g["y1"]],
        })
    return {"rows": rows, "cols": len(cols),
            "unit": detect_unit(text if text is not None else page.get_text())}


def page_is_statement(page, kind, ocr=None):
    """页面顶部若干行是否是该表的标题（排除正文里顺带提到）。"""
    kw = STATEMENTS[kind]["kw"]
    if kind == "cfs":
        t = ocr["text"] if ocr is not None else page.get_text()[:1200]
        return kw in re.sub(r"\s+", "", t[:1200])
    lines = top_lines(page, 8, ocr=ocr)
    for t in lines:
        if "合并" in t and kw in t:
            return True
    return False


def statement_title(page, kind, ocr=None):
    """页面靠前位置是否有「合并资产负债表」这类独立标题行。

    有的年报把三表接在审计报告后面（标题不在最顶部），所以放宽到前 40 行；
    同时要求是短标题行，排除正文句子、附注里的「合并财务报表项目注释」以及
    「利润表及现金流量表相关科目变动分析表」这类分析表。
    """
    kw = STATEMENTS[kind]["kw"]
    for t in top_lines(page, 40, ocr=ocr):
        s = re.sub(r"\s+", "", t)
        if len(s) > 32 or kw not in s or "合并" not in s:
            continue
        if any(x in s for x in ("变动", "分析", "主要", "项目", "情况", "附注", "注释")):
            continue
        return True
    return False


def is_continued(page, kind, ocr=None):
    lines = top_lines(page, 8, ocr=ocr)
    kw = STATEMENTS[kind]["kw"]
    for t in lines:
        if kw in t and ("续" in t or "合并" in t):
            return True
    return False


def find_pages(doc, kind, mapper=None, min_page=0, ocr_pages=None):
    """找到某张合并报表的起始页与续页。

    起始页判定：标题在页内 + 页内至少有 4 行能映射到该表科目（排除附注里顺带提到标题的页）。
    续页判定：还没出现该表的收口科目时，继续往后看，最多 4 页。
    ocr_pages：{页码索引: OCR 结果}，用于整页是图片的报表页。
    """
    kw = STATEMENTS[kind]["kw"]
    ocr_pages = ocr_pages or {}
    cands = []
    for i in range(min_page, doc.page_count):
        page = doc[i]
        ocr = ocr_pages.get(i)
        t = ocr["text"] if ocr is not None else page.get_text()
        if kw not in re.sub(r"\s+", "", t):
            continue
        if not statement_title(page, kind, ocr=ocr):
            continue
        ex = extract_page(page, ocr=ocr)
        if len(ex["rows"]) < 3:
            continue
        hits = 0
        if mapper:
            for r in ex["rows"]:
                a, conf, _ = mapper(r["label"])
                if a and conf >= 0.85:
                    hits += 1
        if hits >= 4:
            cands.append(i)
    if not cands:
        return []
    start = cands[0]
    pages = [start]
    terms = TERMINAL.get(kind, [])
    seen = [r["label"] for r in extract_page(doc[start], ocr=ocr_pages.get(start))["rows"]]

    def done():
        for lb in seen:
            if not lb:
                continue
            s = lb.replace(" ", "")
            if any(t in s for t in terms):
                return True
            if kind == "bs" and "权益" in s and "合计" in s:
                return True
        return False

    i = start + 1
    while i < doc.page_count and len(pages) < 4 and not done():
        ex = extract_page(doc[i], ocr=ocr_pages.get(i))
        if len(ex["rows"]) < 6:
            break
        pages.append(i)
        seen.extend(r["label"] for r in ex["rows"])
        i += 1
    return pages


def find_supplement(doc, ocr_pages=None):
    """现金流量表补充资料：返回 [(页码, 该表起始 y)]。
    一页里可能有多张表，用「将净利润调节为经营活动现金流量」这一行的 y 切段。"""
    ocr_pages = ocr_pages or {}
    out = []
    for i in range(doc.page_count):
        page = doc[i]
        ocr = ocr_pages.get(i)
        if ocr is not None:
            t = ocr["text"]
            if "将净利润调节为经营活动现金流量" not in re.sub(r"\s+", "", t):
                continue
            y = 0.0
            for ly, lt in ocr["lines"]:
                if "将净利润调节为经营活动现金流量" in re.sub(r"\s+", "", lt):
                    y = ly + 6
                    break
            out.append((i, y))
            tail = re.sub(r"\s+", "", t)
            if "经营活动产生的现金流量净额" not in tail:
                if i + 1 < doc.page_count:
                    out.append((i + 1, 0.0))
            break
        t = page.get_text()
        if "将净利润调节为经营活动现金流量" not in t:
            continue
        y = 0.0
        for b in page.get_text("dict")["blocks"]:
            if b.get("type") != 0:
                continue
            for l in b["lines"]:
                s = "".join(x["text"] for x in l["spans"])
                if "将净利润调节为经营活动现金流量" in s:
                    y = l["bbox"][3] + 2
                    break
            if y:
                break
        out.append((i, y))
        # 补充资料经常跨页；本页没有收口科目时把下一页接上
        if "经营活动产生的现金流量净额" not in t[t.find("将净利润调节为经营活动现金流量"):]:
            if i + 1 < doc.page_count:
                out.append((i + 1, 0.0))
        break
    return out


def find_kpi(doc):
    """第二节「主要会计数据和财务指标」所在页。"""
    for i in range(min(40, doc.page_count)):
        t = doc[i].get_text()
        if "扣除非经常性损益" in t and ("主要会计数据" in t or "归属于上市公司股东的净利润" in t):
            return [i]
    return []
