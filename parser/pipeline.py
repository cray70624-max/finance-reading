"""解析管线：PDF 校验 → 页序映射 → 定位三表 → 抽取 → 归一 → 科目映射 → 勾稽 → 公司包。"""
import hashlib
import os
import re
import time

import pymupdf
from rapidfuzz import fuzz

from . import accounts as ACC
from . import extract as EX
from .normalize import parse_number, to_thousand

PP_TOP = [re.compile(r"第\s*(\d+)\s*页\s*共\s*(\d+)\s*页"), re.compile(r"^\s*(\d{1,3})\s*/\s*(\d{1,4})\s*$")]
PP_BOT = re.compile(r"^\s*(\d{1,3})\s*$")


class ParseError(Exception):
    def __init__(self, msg, stage="", detail=None):
        super().__init__(msg)
        self.stage = stage
        self.detail = detail or {}


def printed_page(page):
    """返回 (印刷页码, 是否可靠)。不同公司的页眉页脚格式不同，两处都试。"""
    H = page.rect.height
    top = page.get_text("text", clip=pymupdf.Rect(0, 0, page.rect.width, 70)).strip()
    bot = page.get_text("text", clip=pymupdf.Rect(0, H - 60, page.rect.width, H)).strip()
    for pat in PP_TOP:
        m = pat.search(top)
        if m:
            return int(m.group(1)), True
    for line in bot.splitlines():
        m = PP_BOT.match(line)
        if m:
            return int(m.group(1)), True
    return None, False


def norm_label(s):
    s = (s or "").replace("　", "").replace(" ", "")
    s = s.replace("（", "(").replace("）", ")").replace("：", ":")
    return s.strip(":;； 。.")


def build_index(stmt):
    """同义词索引：长词优先，避免「营业收入」抢走「营业总收入」。"""
    idx = []
    for a in ACC.by_stmt(stmt):
        for s in [a["name"]] + a["syn"]:
            idx.append((norm_label(s), a))
    idx.sort(key=lambda x: -len(x[0]))
    return idx


GENERIC_LABELS = {"合计", "小计", "总计", "其中", "余额", "年末余额", "年初余额", "期末余额", "期初余额",
                  "本期", "上期", "本期金额", "上期金额", "增加", "减少", "转回", "转销", "其他"}


def map_label(label, idx, choices):
    n = norm_label(label)
    if not n or len(n) < 2:
        return None, 0.0, "empty"
    for s, a in idx:
        if n == s:
            return a, 0.99, "exact"
    # 「合计」这类通用行不是报表科目，不能靠包含/模糊匹配硬套到长科目名上；
    # 「其中：营业收入」这种去掉前缀后仍是真实科目的写法保留。
    core = re.sub(r"^(?:其中|减|加|包括)[::]", "", n)
    if core in GENERIC_LABELS:
        return None, 0.0, "unmapped"
    for s, a in idx:
        if len(s) >= 3 and (s in n or n in s):
            return a, 0.92, "contain"
    best, score = None, 0
    for s, a in idx:
        sc = fuzz.partial_ratio(n, s)
        if sc > score:
            best, score = a, sc
    if score >= 93:
        return best, 0.85, "fuzzy"
    if score >= 84:
        return best, 0.68, "fuzzy-low"
    return None, 0.0, "unmapped"


def pick_cols(rows_by_key, k):
    """决定「本期/上期」用哪两列。默认前两列；勾稽不过则试后两列。"""
    def pair_score(pair):
        a = rows_by_key
        try:
            at = a["assets_total"]["raw"][pair[0]]
            lt = a["liab_total"]["raw"][pair[0]]
            et = a["equity_total"]["raw"][pair[0]]
            if at is None or lt is None or et is None:
                return -1
            return abs(at - (lt + et))
        except KeyError:
            return -1
    if k <= 2:
        return [0, 1]
    s01 = pair_score([0, 1])
    s23 = pair_score([2, 3])
    if s01 >= 0 and (s23 < 0 or s01 <= s23):
        return [0, 1]
    if s23 >= 0:
        return [2, 3]
    return [0, 1]


def parse_statement(doc, kind, bs_start=0, ocr_pages=None):
    if kind == "cfs":
        pages = EX.find_supplement(doc, ocr_pages=ocr_pages)
    elif kind == "kpi":
        pages = [(i, 0.0) for i in EX.find_kpi(doc)]
    else:
        idx0 = build_index(kind)
        mp = bs_start if kind in ("is", "cf") else 0
        pages = EX.find_pages(doc, kind, lambda lb: map_label(lb, idx0, [s for s, _ in idx0]), mp,
                              ocr_pages=ocr_pages)
        if pages:
            pages = [(p, 0.0) for p in pages]
    if not pages or pages == [None]:
        return None
    idx = build_index(kind)
    choices = [s for s, _ in idx]
    rows = []
    units = {}
    for pi, y_from in pages:
        page = doc[pi]
        pp, ok = printed_page(page)
        ex = EX.extract_page(page, y_from, ocr=(ocr_pages or {}).get(pi))
        units[ex["unit"]] = units.get(ex["unit"], 0) + 1
        for r in ex["rows"]:
            a, conf, how = map_label(r["label"], idx, choices)
            if not a:
                rows.append({"unmapped": r["label"], "page": pi + 1})
                continue
            rows.append({"acc": a, "conf": conf, "how": how, "label": r["label"],
                         "vals": r["vals"], "page": pi + 1, "printed": pp,
                         "bbox": r["bbox"], "unit": ex["unit"], "cols": ex["cols"]})
    # 以出现次数最多的单位为准
    unit = max(units.items(), key=lambda kv: kv[1])[0] if units else "元"
    return {"pages": [p + 1 for p, _ in pages], "rows": rows, "unit": unit}


def assemble(stmt_data, kind):
    """同一个科目可能在两页出现；取信息量最大的一条，并确定列映射。"""
    if not stmt_data:
        return [], {}, 0
    rows = [r for r in stmt_data["rows"] if "acc" in r]
    k = max([r["cols"] for r in rows], default=2)
    # 先归一为千元
    for r in rows:
        r["num"] = [to_thousand(parse_number(v), r["unit"]) if v else None for v in r["vals"]]
    buckets = {}
    for r in rows:
        buckets.setdefault(r["acc"]["key"], []).append(r)
    # 同一科目多次出现时，取阅读顺序最靠前、且有数值的那一条
    # （「其中：利息收入」这类子项通常排在主项之后，不会被误取）
    def rank(x):
        return (x["page"], x["bbox"][1], -sum(1 for y in x["num"] if y is not None))
    by_key = {}
    for k2, v in buckets.items():
        withval = [x for x in v if any(y is not None for y in x["num"])] or v
        by_key[k2] = sorted(withval, key=rank)[0]
    colmap = pick_cols(by_key, k)
    out = []
    for key, r in by_key.items():
        arr = r["num"]
        cur = arr[colmap[0]] if len(arr) > colmap[0] else None
        prev = arr[colmap[1]] if len(arr) > colmap[1] else None
        conf = r["conf"]
        flags = []
        if cur is None and prev is None:
            continue
        if (cur is None) != (prev is None):
            conf = max(0.35, conf - 0.14)
            flags.append("单期缺失")
        if r["how"] == "fuzzy-low":
            flags.append("名称模糊匹配，建议人工确认")
        out.append({
            "key": key,
            "name": r["acc"]["name"],
            "group": r["acc"]["group"],
            "raw": r["label"],
            "cur": cur, "prev": prev,
            "unit": "千元", "sourceUnit": r["unit"],
            "scope": "合并",
            "conf": round(conf, 2),
            "how": r["how"],
            "flags": flags,
            "page": r["page"], "printed": r["printed"],
            "anchor": f"{kind}:{key}",
            "bbox": r["bbox"],
        })
    order = {a["key"]: i for i, a in enumerate(ACC.by_stmt(kind))}
    out.sort(key=lambda x: order.get(x["key"], 999))
    unmapped = [r for r in stmt_data["rows"] if "unmapped" in r]
    return out, by_key, unmapped


def rel(a, b):
    if a is None or b is None:
        return None
    return a - b


def reconcile(bs, is_, cf):
    def get(rows, key, f="cur"):
        for r in rows:
            if r["key"] == key:
                return r[f]
        return None
    out = []

    def chk(name, lhs, rhs, tol=0.006, unit="千元"):
        if lhs is None or rhs is None:
            out.append({"name": name, "ok": None, "status": "数据缺失", "lhs": lhs, "rhs": rhs})
            return
        d = lhs - rhs
        ok = abs(d) <= max(2.0, abs(rhs) * tol)
        out.append({"name": name, "ok": ok, "status": "一致" if ok else "不一致",
                    "lhs": lhs, "rhs": rhs, "diff": d})

    at, lt, et = get(bs, "assets_total"), get(bs, "liab_total"), get(bs, "equity_total")
    if lt is not None and et is not None and at is not None:
        chk("资产总计 = 负债合计 + 股东权益合计", at, lt + et)
    ca, nca = get(bs, "cur_a_total"), get(bs, "noncur_a_total")
    if ca is not None and nca is not None and at is not None:
        chk("流动资产合计 + 非流动资产合计 = 资产总计", ca + nca, at)
    cl, ncl = get(bs, "cur_l_total"), get(bs, "noncur_l_total")
    if cl is not None and ncl is not None and lt is not None:
        chk("流动负债合计 + 非流动负债合计 = 负债合计", cl + ncl, lt)
    ep, mi = get(bs, "equity_parent"), get(bs, "minority")
    if ep is not None and mi is not None and et is not None:
        chk("归母权益 + 少数股东权益 = 股东权益合计", ep + mi, et)
    le = get(bs, "le_total")
    if le is not None and at is not None:
        chk("负债和股东权益总计 = 资产总计", le, at)

    op, noi, noe, tp = get(is_, "op_profit"), get(is_, "nonop_inc"), get(is_, "nonop_exp"), get(is_, "total_profit")
    if op is not None and tp is not None:
        adj = op + (noi or 0) - abs(noe or 0)
        chk("营业利润 + 营业外收入 − 营业外支出 = 利润总额", adj, tp, 0.02)
    it, npp = get(is_, "income_tax"), get(is_, "net_profit")
    if tp is not None and it is not None and npp is not None:
        chk("利润总额 − 所得税费用 = 净利润", tp - abs(it), npp, 0.02)
    par, mio = get(is_, "np_parent"), get(is_, "minority_pl")
    if par is not None and mio is not None and npp is not None:
        chk("归母净利润 + 少数股东损益 = 净利润", par + mio, npp)
    rt, rv, ii, fi = get(is_, "rev_total"), get(is_, "rev"), get(is_, "interest_inc"), get(is_, "fee_inc")
    if rt is not None and rv is not None:
        chk("营业收入 + 利息收入 + 手续费收入 = 营业总收入", rv + (ii or 0) + (fi or 0), rt, 0.01)

    ni, dn = get(cf, "cash_net_inc"), None
    cb, ce = get(cf, "cash_begin"), get(cf, "cash_end")
    if cb is not None and ce is not None and ni is not None:
        chk("期末现金 − 期初现金 = 现金净增加额", ce - cb, ni)
    ocf, icf, fcf = get(cf, "ocf"), get(cf, "icf"), get(cf, "fcf")
    fx = get(cf, "fx_effect") or 0
    if None not in (ocf, icf, fcf, ni):
        chk("经营 + 投资 + 筹资 + 汇率 = 现金净增加额", ocf + icf + fcf + fx, ni, 0.01)
    return out


def company_meta(doc, fallback):
    t = doc[0].get_text()
    name = None
    m = re.search(r"([\u4e00-\u9fa5（）()]{2,30}?股份有限公司)", t)
    if m:
        name = m.group(1)
    ym = re.search(r"(20\d{2})\s*年(?:度)?\s*(?:年度)?报告", t)
    year = int(ym.group(1)) if ym else None
    code = None
    cm = re.search(r"股票代码[：:]?\s*(\d{6})", t) or re.search(r"\b(0\d{5}|6\d{5}|3\d{5})\b", t)
    if cm:
        code = cm.group(1)
    return {"name": name or fallback, "year": year, "code": code}


def _image_only_pages(doc):
    """没有文本层、整页是图片的页码（1 起）。"""
    out = []
    for i in range(doc.page_count):
        page = doc[i]
        if len(page.get_text().strip()) < 20 and page.get_images():
            out.append(i + 1)
    return out


def build_pack(pdf_path, pack_id, display_name=None, progress=None):
    t0 = time.time()
    if not os.path.exists(pdf_path):
        raise ParseError("文件不存在", "validate", {"path": pdf_path})
    size = os.path.getsize(pdf_path)
    if size < 50_000:
        raise ParseError("文件过小，可能不是完整年报", "validate", {"size": size})
    with open(pdf_path, "rb") as f:
        head = f.read(1024)
    if b"%PDF" not in head:
        raise ParseError("不是 PDF 文件", "validate")
    doc = pymupdf.open(pdf_path)
    text_bytes = sum(len(doc[i].get_text()) for i in range(min(12, doc.page_count)))
    if text_bytes < 1500:
        raise ParseError("这份 PDF 没有可抽取的文本层（疑似扫描件）",
                         "validate", {"pages": doc.page_count})

    meta = company_meta(doc, display_name or pack_id)
    parsed, rows_by_key, anchors = {}, {}, {}
    unsupported = []
    bs_start = 0
    pack_pages = {}
    missing_reason = {"bs": "未定位到合并资产负债表", "is": "未定位到合并利润表",
                      "cf": "未定位到合并现金流量表", "cfs": "未找到现金流量表补充资料",
                      "kpi": "未找到主要会计数据表"}

    def parse_kinds(kinds, ocr_pages=None):
        nonlocal bs_start
        for kind in kinds:
            try:
                sd = parse_statement(doc, kind, bs_start, ocr_pages=ocr_pages)
            except Exception as e:                  # 单表失败不影响其它表
                sd = None
                if not any(u["kind"] == kind for u in unsupported):
                    unsupported.append({"kind": kind, "reason": "抽取异常，版式与预期不符", "detail": str(e)})
                continue
            if not sd:
                if not any(u["kind"] == kind for u in unsupported):
                    unsupported.append({"kind": kind, "reason": missing_reason[kind]})
                continue
            unsupported[:] = [u for u in unsupported if u["kind"] != kind]
            rows, bk, unm = assemble(sd, kind)
            if kind == "bs" and sd["pages"]:
                bs_start = sd["pages"][0] - 1
            parsed[kind] = {"rows": rows, "pages": sd["pages"], "unit": sd["unit"],
                            "unmapped": len(unm)}
            rows_by_key[kind] = bk
            for r in rows:
                anchors[r["anchor"]] = {
                    "page": r["page"], "printed": r["printed"],
                    "rects": [{"x": r["bbox"][0] / doc[r["page"] - 1].rect.width,
                               "y": r["bbox"][1] / doc[r["page"] - 1].rect.height,
                               "w": (r["bbox"][2] - r["bbox"][0]) / doc[r["page"] - 1].rect.width,
                               "h": (r["bbox"][3] - r["bbox"][1]) / doc[r["page"] - 1].rect.height}],
                }

    parse_kinds(["bs", "is", "cf", "cfs", "kpi"])

    ocr_info = None
    if not any(parsed.get(k, {}).get("rows") for k in ("bs", "is", "cf")):
        img_pages = _image_only_pages(doc)
        if len(img_pages) >= 2:
            # 三表在整页图片里：对图片页做 OCR 后再走同一套定位/抽取逻辑
            picked = [p - 1 for p in img_pages[:32]]
            ocr_pages = {}
            try:
                from . import ocr as OCR
                for n, i in enumerate(picked, 1):
                    if progress:
                        progress(f"OCR 识别图片页 {n}/{len(picked)}", 32 + int(28 * (n - 1) / len(picked)))
                    ocr_pages[i] = OCR.ocr_page(doc[i])
            except Exception as e:
                raise ParseError(
                    "这份年报的合并三表是图片页（没有文本层），OCR 识别不可用或失败；需要人工复核",
                    "ocr", {"imagePages": img_pages[:30], "detail": str(e)})
            bs_start = 0
            parse_kinds(["bs", "is", "cf", "cfs"], ocr_pages=ocr_pages)
            ocr_info = {"engine": "rapidocr", "pages": [i + 1 for i in picked]}
            if not any(parsed.get(k, {}).get("rows") for k in ("bs", "is", "cf")):
                raise ParseError(
                    "已对图片型三表页做 OCR，但仍未识别出合并三表；需要人工复核",
                    "ocr", {"imagePages": img_pages[:30], "ocrPages": ocr_info["pages"]})

    bs = parsed.get("bs", {}).get("rows", [])
    is_ = parsed.get("is", {}).get("rows", [])
    cf = parsed.get("cf", {}).get("rows", [])
    recon = reconcile(bs, is_, cf)

    low = []
    for kind, d in parsed.items():
        for r in d["rows"]:
            if r["conf"] < 0.85:
                low.append({**{k: r[k] for k in ("key", "name", "raw", "conf", "flags", "page", "printed")},
                            "stmt": kind})

    h = hashlib.sha256()
    with open(pdf_path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    sha = h.hexdigest()

    # 科目下钻（best-effort，附注找不到就标 missing）
    try:
        from .notes import build_drilldowns
        draft = {"id": pack_id, "statements": parsed, "anchors": anchors, "pages": pack_pages}
        note_start = (parsed.get("cf", {}).get("pages") or [bs_start or 1])[-1]
        drill = build_drilldowns(doc, draft, max(note_start, bs_start))
    except Exception as e:
        print("drilldown skip:", e)
        drill = {}

    return {
        "id": pack_id,
        "pages": pack_pages,
        "drilldowns": drill,
        "displayName": display_name or meta["name"],
        "company": {"name": meta["name"], "code": meta["code"], "year": meta["year"]},
        "report": {"title": f"{meta['year'] or ''} 年年度报告".strip(),
                   "pdfPages": doc.page_count,
                   "file": os.path.basename(pdf_path),
                   "sha256": sha, "bytes": size},
        "unit": "千元",
        "statements": parsed,
        "anchors": anchors,
        "parse": {
            "durationMs": int((time.time() - t0) * 1000),
            "statements": {k: {"pages": v["pages"], "rows": len(v["rows"]), "unmapped": v["unmapped"]}
                           for k, v in parsed.items()},
            "recon": recon,
            "lowConfidence": low,
            "unsupported": unsupported,
            "ocr": ocr_info,
            "anchors": len(anchors),
        },
        "verified": False,
    }
