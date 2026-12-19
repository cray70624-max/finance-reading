"""科目下钻：定位附注表格、找关联科目、检索业务解释、给边界。

原则：只搬运年报里真实存在的内容。附注找不到就返回 missing，不生成明细；
业务解释只引用含科目名的完整原句，找不到就标「未披露」。
"""
import re

import pymupdf

from . import extract as EX
from .accounts import ACCOUNTS
from .normalize import detect_unit, parse_number, to_thousand

# 需要下钻的核心科目
CORE = [
    ("bs", "cash", "货币资金"), ("bs", "ar", "应收账款"), ("bs", "notes", "应收票据"),
    ("bs", "fin_recv", "应收款项融资"), ("bs", "other_recv", "其他应收款"),
    ("bs", "prepay", "预付款项"), ("bs", "inventory", "存货"), ("bs", "contract_liab", "合同负债"),
    ("bs", "fa", "固定资产"), ("bs", "cip", "在建工程"), ("bs", "intangible", "无形资产"),
    ("bs", "goodwill", "商誉"), ("bs", "st_loan", "短期借款"), ("bs", "ap", "应付账款"),
    ("is", "rev", "营业收入"), ("is", "cost", "营业成本"), ("is", "selling", "销售费用"),
    ("is", "admin", "管理费用"), ("is", "rd", "研发费用"), ("is", "np_parent", "归属于母公司股东的净利润"),
    ("cf", "ocf", "经营活动产生的现金流量净额"), ("cf", "cash_sales", "销售商品、提供劳务收到的现金"),
]

# 附注里带账龄表的科目；应付账款通常只有一句「账龄超过一年」文字说明
AGING_KEYS = {"ar", "other_recv", "prepay"}
OVERDUE_KEYS = {"ap"}

# 关联科目：key -> [(stmt, key, 关系说明)]
RELATED = {
    "cash": [
        {"stmt":"is","key":"interest_inc","type":"因果候选",
         "why":"银行存款产生的利息计入利息收入，是货币资金的直接产出",
         "meaning":"货币资金是平均余额的概念，利息收入则取决于利率与生息天数。余额上升而利息下降，通常意味着新增资金收益率偏低、或期内存放结构变化（活期占比上升）；也可能有受限资金不产生利息。",
         "next":"看受限资金规模、利率区间和平均余额，再看附注的利息收入明细。"},
        {"stmt":"cf","key":"ocf","type":"同向变动",
         "why":"经营活动收到的现金最终沉淀为货币资金",
         "meaning":"经营现金流是货币资金增加的主要来源之一。当货币资金增加额明显小于经营现金流时，说明投资、筹资或分红把一部分现金花掉了，需要看现金流量表的另外两段。",
         "next":"对照现金流量表的投资活动与筹资活动净额，看资金去向。"},
        {"stmt":"is","key":"finance_exp","type":"反向变动",
         "why":"存款利息收入会冲减财务费用",
         "meaning":"利息收入如果下降，财务费用里的利息净支出可能上升；但财务费用还受借款规模和汇率影响，不能只看一项。",
         "next":"拆开财务费用的利息支出、利息收入与汇兑损益。"},
    ],
    "ar": [
        {"stmt":"is","key":"rev","type":"构成关系","why":"应收账款由赊销形成，与营业收入同源",
         "meaning":"应收账款增速快于营业收入时，提示需要检查信用政策和结算节奏；现有证据不能确认公司通过放宽赊销推动增长。账龄结构变化与坏账计提比例是否匹配，需要结合附注判断。",
         "next":"看账龄结构是否向长账龄迁移、坏账计提比例是否下降。"},
        {"stmt":"cf","key":"cash_sales","type":"反向变动","why":"收现与赊销此消彼长",
         "meaning":"销售收现比（收现 ÷ 营业收入）下降，通常与应收账款上升同时出现；这是同一个业务事实的两面，不是两条独立证据。",
         "next":"用收现比与应收增速一起看，判断是规模扩张还是信用放松。"},
        {"stmt":"bs","key":"notes","type":"构成关系","why":"票据与应收账款是替代关系",
         "meaning":"客户用票据付款时，应收账款会减少、应收票据增加。只看应收账款会误判收款改善。",
         "next":"把应收账款、应收票据、应收款项融资三项合起来看增速。"},
    ],
    "inventory": [
        {"stmt":"is","key":"cost","type":"勾稽关系","why":"存货结转形成营业成本",
         "meaning":"存货增速显著高于营业成本增速，通常意味着周转放慢或备货增加；反之可能是需求旺盛、去库存。单看存货余额无法判断，必须与成本增速对照。",
         "next":"看存货周转天数、以及附注中原材料/在产品/库存商品的构成变化。"},
        {"stmt":"cf","key":"ocf","type":"反向变动","why":"存货增加会占用经营现金",
         "meaning":"存货增加在现金流量表补充资料里是减项。存货大幅增加时，即使利润增长，经营现金流也会被拖累。",
         "next":"看补充资料中「存货的减少」这一项的正负。"},
    ],
    "contract_liab": [
        {"stmt":"is","key":"rev","type":"因果候选","why":"预收款在交付后转为收入",
         "meaning":"合同负债增加说明下游先打了款，通常领先于收入确认；但渠道压货、返利政策调整也会造成同样的数字。",
         "next":"看附注中合同负债的账龄，以及上年预收是否已结转收入。"},
        {"stmt":"cf","key":"ocf","type":"同向变动","why":"预收款增加会改善经营现金流",
         "meaning":"合同负债增加是经营现金流的正贡献项，但它来自客户预付，不等于回款质量提升。",
         "next":"在补充资料里确认合同负债对现金流的贡献额。"},
    ],
    "fa": [
        {"stmt":"cfs","key":"s_dep","type":"勾稽关系","why":"固定资产折旧进入成本费用但不消耗现金",
         "meaning":"折旧是非付现费用，会把经营现金流抬高到净利润之上。固定资产规模越大，这个差额越明显。",
         "next":"用折旧摊销 ÷ 净利润衡量利润的「含现量」。"},
        {"stmt":"cf","key":"capex","type":"构成关系","why":"购建支出形成固定资产",
         "meaning":"资本开支是自由现金流的关键扣减项。固定资产增长如果主要靠资本开支推动，短期会压低自由现金流。",
         "next":"用经营现金流 − 资本开支估算自由现金流。"},
    ],
    "goodwill": [
        {"stmt":"is","key":"asset_impair","type":"因果候选","why":"商誉减值直接冲减利润",
         "meaning":"商誉不产生现金流，只在减值测试时被检验。减值一旦发生，会一次性冲减利润，但当年经营现金流不受影响。",
         "next":"看附注中资产组可收回金额与关键假设（折现率、增长率）。"},
    ],
    "st_loan": [
        {"stmt":"is","key":"finance_exp","type":"因果候选","why":"短期借款产生利息费用",
         "meaning":"借款规模上升会推高利息支出；但若利率下行或存款利息抵减，财务费用未必同步上升。",
         "next":"看财务费用明细中的利息支出与平均借款规模。"},
    ],
    "ap": [
        {"stmt":"is","key":"cost","type":"构成关系","why":"应付账款对应采购与成本",
         "meaning":"应付账款增速高于营业成本增速，意味着付款周期在拉长，会改善经营现金流，但不改善盈利。",
         "next":"看应付账款账龄与现金流的「经营性应付项目增加」。"},
        {"stmt":"cf","key":"ocf","type":"同向变动","why":"应付增加会改善经营现金流",
         "meaning":"应付项目增加是经营现金流的正贡献项，本质是占用上游资金。它与回款质量无关。",
         "next":"在补充资料里看应付项目贡献占经营现金流的比例。"},
    ],
    "rev": [
        {"stmt":"is","key":"cost","type":"勾稽关系","why":"收入与成本配比形成毛利",
         "meaning":"收入增速与成本增速的差决定毛利率方向。收入涨、成本涨得更快，毛利率会被压缩。",
         "next":"看分产品收入与成本，判断结构变化。"},
        {"stmt":"cf","key":"cash_sales","type":"同向变动","why":"收入与收现的差就是应收变化",
         "meaning":"收现比低于 100% 说明当期收入没有全部收到现金，缺口沉淀为应收或票据。",
         "next":"把收现比与应收账款增速放在一起看。"},
    ],
    "cost": [
        {"stmt":"is","key":"rev","type":"勾稽关系","why":"成本与收入配比决定毛利率",
         "meaning":"成本增速低于收入增速时毛利率改善；反之则恶化。",
         "next":"看分产品成本与原材料价格走势。"},
    ],
    "np_parent": [
        {"stmt":"is","key":"rev","type":"构成关系","why":"收入是利润的起点",
         "meaning":"利润增速高于收入增速，说明利润率在改善，来源可能是毛利率、费用率或税率，需要拆开看。",
         "next":"依次看毛利率、三项费用率、有效税率。"},
        {"stmt":"cf","key":"ocf","type":"同向变动","why":"利润与现金流的对照",
         "meaning":"经营现金流长期低于净利润，说明利润没有转化为现金；反之可能是回款改善或占用上游资金。",
         "next":"看现金流量表补充资料，拆开差额来源。"},
    ],
    "ocf": [
        {"stmt":"is","key":"net_profit","type":"勾稽关系","why":"经营现金流的起点是净利润",
         "meaning":"净利润与经营现金流的差额，由折旧、减值、应收应付、存货等调节项解释，不是「质量好坏」本身。",
         "next":"逐项核对现金流量表补充资料。"},
        {"stmt":"cfs","key":"s_ap","type":"同向变动","why":"应付项目增加会释放现金",
         "meaning":"应付项目贡献越大，经营现金流的「含金量」越需要打折——这部分是占用上游资金，不是客户多付。",
         "next":"算应付项目占经营现金流的比重。"},
        {"stmt":"cfs","key":"s_dep","type":"同向变动","why":"非付现费用会把现金流抬高",
         "meaning":"折旧摊销越大，经营现金流高于净利润的幅度越大，但这部分现金并不存在。",
         "next":"用折旧摊销 ÷ 净利润衡量这一效应。"},
    ],
    "cash_sales": [
        {"stmt":"is","key":"rev","type":"勾稽关系","why":"收现与收入的比值即收现比",
         "meaning":"收现比低于 100% 说明收入未全部收现，差额与应收、票据的变化对应。",
         "next":"把收现比与应收账款、应收票据的变动一起看。"},
    ],
}

# 边界（按科目）
BOUNDARY = {
    "bs": ["这是资产负债表科目，只能说明「某一时点」的余额，不能说明期间内的发生额与周转。",
           "构成明细来自附注，附注未披露的项目无法判断其性质。"],
    "is": ["这是期间科目，反映一年内的累计发生额，不能与资产负债表时点数直接相除比较。",
           "收入/费用的确认涉及会计判断，表内数字不能验证其真实性。"],
    "cf": ["现金流量表按收付实现制编制，与利润表口径不同，两者差额需要调节表解释。",
           "单年现金流不能说明可持续性。"],
    "cfs": ["补充资料是对净利润的调节，属于会计恒等式的分解，不解释「为什么」。",
            "调整项的符号方向相反（减少为负、增加为正），不能只比绝对值。"],
}

DEFINITION = {
    "cash": "企业库存现金、银行存款和其他货币资金的合计，是流动性最强的资产。",
    "ar": "已确认收入但尚未收到货款的部分，扣除坏账准备后的净额。",
    "notes": "销售中收到的商业承兑汇票与银行承兑汇票，到期前可贴现或背书。",
    "fin_recv": "以公允价值计量且其变动计入其他综合收益的应收票据，通常是拟贴现或背书的票据。",
    "other_recv": "除应收账款、应收票据、预付账款之外的各种应收及暂付款项，如押金质保金、往来款、员工借款。",
    "prepay": "按合同预付给供应商的货款或服务款，交货前属于企业的债权。",
    "inventory": "为销售或生产而持有的原材料、在产品、库存商品等，扣除跌价准备后的净额。",
    "contract_liab": "客户已付款（或已取得无条件收款权）而企业尚未交付商品或服务的部分，即预收款。",
    "fa": "为生产经营持有的有形资产，按成本减累计折旧与减值列示。",
    "cip": "尚未完工的工程支出，完工验收后转入固定资产。",
    "intangible": "没有实物形态的可辨认非货币性资产，如土地使用权、专利权、商标权。",
    "goodwill": "收购对价超过被购买方可辨认净资产公允价值份额的部分，只在并购中产生。",
    "st_loan": "向银行等金融机构借入、期限在一年以内的款项。",
    "ap": "因采购商品或接受劳务而应付给供应商的款项。",
    "rev": "企业在日常经营中销售商品、提供劳务所确认的收入。",
    "cost": "与营业收入配比的营业成本。",
    "selling": "销售商品过程中发生的费用，如职工薪酬、广告费、运输费。",
    "admin": "组织和管理生产经营发生的费用。",
    "rd": "研究开发过程中发生的费用化支出。",
    "np_parent": "归属于母公司股东的净利润，已扣除少数股东损益。",
    "ocf": "经营活动产生的现金流量净额，反映日常经营真正收到与付出的现金之差。",
    "cash_sales": "销售商品、提供劳务实际收到的现金（含增值税），与营业收入的比值即收现比。",
}


def _printed(page, i):
    """印刷页码：页眉「第 X 页 共 N 页」「X / N」，否则页脚单数字，最后退回 PDF 页序。"""
    H = page.rect.height
    top = page.get_text("text", clip=pymupdf.Rect(0, 0, page.rect.width, 70))
    m = re.search(r"第\s*(\d+)\s*页", top) or re.search(r"^\s*(\d{1,3})\s*/\s*\d{1,4}\s*$", top, re.M)
    if m:
        return int(m.group(1))
    bot = page.get_text("text", clip=pymupdf.Rect(0, H - 60, page.rect.width, H))
    m = re.search(r"^\s*(\d{1,3})\s*$", bot, re.M)
    return int(m.group(1)) if m else i + 1


ACC_NAMES = set()
for _a in ACCOUNTS:
    ACC_NAMES.add(re.sub(r"\s+", "", _a["name"]))
    for _s in _a["syn"]:
        ACC_NAMES.add(re.sub(r"\s+", "", _s))


STM = {"bs": "资产负债表", "is": "利润表", "cf": "现金流量表", "cfs": "补充资料", "kpi": "主要会计数据"}


def pct(cur, prev):
    if cur is None or prev in (None, 0):
        return None
    return cur / prev - 1


def fmt_pct(v):
    return "—" if v is None else f"{v * 100:+.2f}%"


def yi(v):
    return "—" if v is None else f"{v / 100000:.2f}"


def cash_bridge(rows_index):
    """期初现金 + 经营 + 投资 + 筹资 + 汇率 = 期末现金，并与货币资金增加额对照。"""
    def g(stmt, k):
        r = rows_index.get((stmt, k))
        return None if not r else r["cur"]

    begin, end = g("cf", "cash_begin"), g("cf", "cash_end")
    ocf, icf, fcf = g("cf", "ocf"), g("cf", "icf"), g("cf", "fcf")
    fx = g("cf", "fx_effect") or 0
    cash_row = rows_index.get(("bs", "cash"))
    if None in (begin, end, ocf, icf, fcf):
        return {"status": "missing",
                "reason": "现金流量表的期初/期末现金或三项净额未解析齐全，无法搭建勾稽桥。"}
    calc_end = begin + ocf + icf + fcf + fx
    diff = end - calc_end
    bs_inc = None if not cash_row else (cash_row["cur"] - cash_row["prev"])
    gap = None if bs_inc is None else end - cash_row["cur"]
    return {
        "status": "ok" if abs(diff) <= max(2, abs(end) * 0.002) else "partial",
        "rows": [
            {"label": "期初现金及现金等价物", "value": begin},
            {"label": "经营活动产生的现金流量净额", "value": ocf},
            {"label": "投资活动产生的现金流量净额", "value": icf},
            {"label": "筹资活动产生的现金流量净额", "value": fcf},
            {"label": "汇率变动影响", "value": fx},
            {"label": "期末现金及现金等价物（计算）", "value": calc_end, "sum": True},
            {"label": "期末现金及现金等价物（报表）", "value": end},
        ],
        "diff": diff,
        "bsCur": None if not cash_row else cash_row["cur"],
        "bsPrev": None if not cash_row else cash_row["prev"],
        "bsInc": bs_inc,
        "gap": gap,
        "note": ("现金及现金等价物与货币资金不是同一个口径：货币资金里可能含受限资金"
                 "（保证金、冻结存款等），因此两者差额通常不为零，差额需要看附注中的受限资金说明。"),
    }


def norm(s):
    return re.sub(r"\s+", "", s or "")


def strip_num(t):
    s = re.sub(r"^[（(]?\s*[一二三四五六七八九十百0-9]+\s*[)）、.．]\s*", "", (t or "").strip())
    return norm(re.sub(r"[:：]\s*$", "", s))


def find_note_head(doc, names, start_page, texts=None):
    """在附注区域找「科目名单独成行」的标题。返回 (页码索引, y, 原文)。
    先用页文本做一次廉价预筛，只对命中页做坐标解析。"""
    for i in range(start_page, doc.page_count):
        raw = (texts[i] if texts is not None else doc[i].get_text())
        lines = [x.strip() for x in raw.splitlines() if x.strip()]
        if not any(strip_num(x) in names for x in lines if len(x) <= 16):
            continue
        for b in doc[i].get_text("dict")["blocks"]:
            if b.get("type") != 0:
                continue
            for l in b["lines"]:
                t = "".join(s["text"] for s in l["spans"]).strip()
                if not t or len(t) > 16:
                    continue
                n = strip_num(t)
                for nm in names:
                    if n == nm:
                        return i, l["bbox"][3] + 3, t
    return None


AUTO_COMP = {"cash", "ar", "inventory", "fa", "cip", "intangible", "goodwill",
             "st_loan", "ap", "notes", "contract_liab", "fin_recv", "dev_exp"}


def _summary_label(lab):
    """合计/小计/余额/净额这类汇总行：不参与「明细求和 ≈ 科目余额」的校验。"""
    s = norm(lab)
    return any(k in s for k in ("合计", "总计", "小计", "余额", "净额")) \
        or s.startswith(("减：", "加：", "其中"))


def _valid_note_rows(rows, expect):
    """附注明细表的三道校验。返回 [] 表示宁可不要，也不输出错表。"""
    if len(rows) < 2:
        return []
    # 账龄表不是二级科目构成（由账龄分析块单独承载）
    if sum(1 for r in rows if _is_aging_label(r["label"])) >= 2:
        return []
    # 如果表里有 ≥2 行本身就是标准科目名，说明抓到的是报表而不是明细
    if sum(1 for r in rows if norm(r["label"]) in ACC_NAMES) >= 2:
        return []
    details = [r for r in rows if r.get("cur") is not None and not _summary_label(r["label"])]
    if not details:
        return []
    if expect:
        tot = sum(r["cur"] for r in details)
        if abs(tot - expect) / max(abs(expect), 1) > 0.05:
            return []
    return rows


def note_table(doc, page_idx, y_from, limit=14, name_hint=None, expect=None):
    """优先用 PyMuPDF 的表格识别；识别不到再退回文本行抽取。"""
    page = doc[page_idx]
    unit = detect_unit(page.get_text())
    try:
        tabs = page.find_tables()
        cands = [t for t in tabs.tables if 0 <= t.bbox[1] - y_from <= 85]
        if cands:
            t = min(cands, key=lambda x: x.bbox[1])
            data = t.extract()
            rows = []
            for i, r in enumerate(data):
                if i == 0:
                    continue
                cells = [(c or "").replace("\n", " ").strip() for c in r]
                rec = _parse_note_row(r)
                lab = re.sub(r"\([a-zA-Z]\)$", "", rec["label"]).strip()
                if not lab or len(lab) > 40:
                    continue
                amts = rec["amts"]
                if not amts:
                    continue
                rows.append({"label": lab,
                             "cur": to_thousand(amts[0], unit) if amts else None,
                             "prev": to_thousand(amts[1], unit) if len(amts) > 1 else None,
                             "bbox": [t.bbox[0], t.bbox[1], t.bbox[2], t.bbox[3]]})
                if len(rows) >= limit:
                    break
            rows = _valid_note_rows(rows, expect)
            if len(rows) >= 2:
                return rows, unit
            return [], unit
    except Exception:
        pass
    ex = EX.extract_page(page, y_from)
    unit = ex["unit"]
    rows = []
    for r in ex["rows"]:
        lab = (r["label"] or "").strip()
        if not lab:
            continue
        # 遇到下一个科目标题就停
        if not any(isinstance(v, str) and v for v in r["vals"]) or len(lab) > 40:
            continue
        vals = [to_thousand(parse_number(v), unit) if v else None for v in r["vals"]]
        if all(v is None for v in vals):
            continue
        rows.append({"label": lab, "cur": vals[0] if vals else None,
                     "prev": vals[1] if len(vals) > 1 else None,
                     "bbox": r["bbox"]})
        if len(rows) >= limit:
            break
    rows = _valid_note_rows(rows, expect)
    return rows, unit


def text_explanations(doc, names, max_pages=70, limit=2, texts=None):
    """在年报前半部分（管理层讨论）找含科目名的解释性句子。"""
    out = []
    pat = re.compile(r"[^。；\n]{6,90}(?:" + "|".join(re.escape(n) for n in names) + r")[^。；\n]{0,90}")
    for i in range(0, min(doc.page_count, max_pages)):
        t = (texts[i] if texts is not None else doc[i].get_text()).replace("\n", "")
        for m in pat.finditer(t):
            s = m.group(0).strip()
            if len(s) < 16:
                continue
            if re.search(r"适用|不适用|√|□|单位[:：]|目\s*录|序号|备注", s):
                continue
            if not re.search(r"增长|增加|减少|下降|上升|变动|主要系|由于|受益|提升", s):
                continue
            # 只保留最后一个句号之后的完整分句，避免截断前文
            if "。" in s:
                s = s.split("。")[-1].strip()
            if len(s) < 16:
                continue
            pp = _printed(doc[i], i)
            out.append({"text": s, "page": i + 1, "printed": pp})
            if len(out) >= limit:
                return out
    return out


# 仅有经过人工核对的公司包开启「自动附注明细」；其他版式一律标未适配，
# 宁可不给明细，也不把三大表误当成附注。
AUTO_COMPANY = {"midea-2023", "haier-2023"}

# ---------------------------------------------------------------- 账龄分析
AGING_BUCKETS = (
    "一年以内", "1年以内", "一到二年", "一至二年", "1-2年", "1－2年", "1~2年", "1至2年",
    "二到三年", "二至三年", "2-3年", "2－3年", "2至3年", "三到五年", "三至五年", "3-5年", "3至5年",
    "五年以上", "5年以上", "三年以上", "3年以上", "二年以上", "2年以上",
    "一年以上", "1年以上",
)
# 长账龄（超过一年）的桶
AGING_LONG = ("一到二年", "一至二年", "1-2年", "1－2年", "1~2年", "1至2年", "二到三年", "二至三年",
              "2-3年", "2－3年", "2至3年", "三到五年", "三至五年", "3-5年", "3至5年",
              "五年以上", "5年以上", "三年以上", "3年以上", "二年以上", "2年以上",
              "一年以上", "1年以上")
_TOTAL_HINT = ("合计", "小计", "余额")
_OVERDUE_RE = re.compile(r"(?:于|截至|本集团)[^。；\n]{0,80}(?:无重大逾期|账龄超过\s*一?\s*年|逾期)[^。；\n]{0,60}")


def _is_aging_label(s):
    t = norm(re.sub(r"[（(].*?[)）]", "", s or ""))
    return any(b in t for b in AGING_BUCKETS)


def _table_numbers(cells):
    """把一行单元格里的数字按出现顺序拆出来，区分百分比与金额。"""
    out = []
    for c in cells[1:]:
        for m in re.finditer(r"[(（]?-?\d[\d,]*(?:\.\d+)?%?[)）]?", c or ""):
            tok = m.group(0)
            out.append((tok.strip("%()（）"), "%" in tok))
    return out


# ---------------------------------------------------------------- 附注表格通用解析
_DATE_RE = re.compile(r"\d{4}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?)?|\d{1,2}\s*月\s*\d{1,2}\s*日")
_UNIT_WORDS = re.compile(r"千元|万元|人民币|元")


def _norm_lab(s):
    return re.sub(r"\s+", "", s or "").strip()


def _is_label_cell(s):
    """单元格是不是文字标签（而不是纯数字）。日期、附注编号、金额单位先剔除。"""
    t = re.sub(r"[（(][a-zA-Z0-9]{1,3}[)）]", "", s or "")
    t = _DATE_RE.sub("", t)
    t = _UNIT_WORDS.sub("", t)
    t = re.sub(r"[【】\[\]()（）]", "", t)
    return bool(re.search(r"[\u4e00-\u9fffA-Za-z]", t))


def _parse_note_row(cells):
    """把附注表一行拆成 label / 金额列表 / 百分比列表（百分比存小数，0.01=1%）。
    标签只取数字之前的单元格，数字之后的文字列（如「计提理由」）不拼进标签。"""
    label_parts, amts, pcts = [], [], []
    seen_num = False
    for c in cells:
        s = (c or "").strip()
        if not s:
            continue
        if _is_label_cell(s):
            if not seen_num:
                lab = _DATE_RE.sub("", s)
                lab = re.sub(r"^[（(]?[a-zA-Z0-9]{1,3}[)）]\s*", "", lab)
                lab = re.sub(r"[（(][a-zA-Z0-9]{1,3}[)）]$", "", lab)
                lab = re.sub(r"【[^】]*】", "", lab)
                label_parts.append(lab.replace("\n", ""))
            continue
        seen_num = True
        s2 = _DATE_RE.sub(" ", s)
        for m in re.finditer(r"[（(]?-?\d[\d,]*(?:\.\d+)?[)）]?%?", s2):
            tok = m.group(0)
            core = tok.strip("%")
            neg = core[:1] in ("(", "（")
            core2 = core.strip("()（）-")
            if not core2:
                continue
            if neg and re.fullmatch(r"\d{1,2}", core2):
                continue   # 附注编号 (1)
            try:
                v = float(core2.replace(",", ""))
            except ValueError:
                continue
            if neg:
                v = -v
            is_pct = tok.endswith("%") or ("," not in core2 and abs(v) <= 100)
            if is_pct:
                pcts.append(v / 100.0)
            else:
                amts.append(v)
    return {"label": _norm_lab("".join(label_parts)), "amts": amts, "pcts": pcts,
            "raw": "".join((c or "").replace("\n", "") for c in cells)}


def _is_total_label(lab):
    """真正的合计行（注意「按组合计提」里含「合计」二字，不能直接子串匹配）。"""
    s = _norm_lab(lab)
    if not s:
        return True
    if s in ("合计", "总计", "小计", "合计数"):
        return True
    return s.startswith(("合计", "总计", "小计"))


def _split_multi(cells):
    """把「一行里塞了多行」的单元格拆成多行（美的附注常见：境内客户/境外客户）。"""
    def parts(s):
        return [x.strip() for x in re.split(r"[\n/]", s or "") if x.strip()]
    p0 = parts(cells[0]) if cells else []
    if len(p0) < 2:
        return [cells]
    num_parts = [parts(c) for c in cells[1:]]
    multi = [len(p) for p in num_parts if len(p) > 1]
    if not multi or any(n != len(p0) for n in multi):
        return [cells]
    out = []
    for i in range(len(p0)):
        row = [p0[i]]
        for p in num_parts:
            if len(p) == len(p0):
                row.append(p[i])
            elif len(p) == 1:
                row.append(p[0])
            else:
                row.append("")
        out.append(row)
    return out


def _text_above(page, y0, span=120):
    out = []
    for b in page.get_text("dict")["blocks"]:
        if b.get("type") != 0:
            continue
        for l in b["lines"]:
            if y0 - span <= l["bbox"][3] <= y0 + 2:
                out.append("".join(x["text"] for x in l["spans"]))
    return "".join(out)


def _period_from(text, default=None):
    """从表头/上下文判断期间：cur / prev / both。"""
    t = re.sub(r"\s+", "", text or "")
    if "期初" in t and "期末" not in t:
        return "prev"
    if "期末" in t and "期初" not in t:
        return "cur"
    has23 = "2023年" in t or "2023年度" in t
    has22 = "2022年" in t or "2022年度" in t
    if has23 and not has22:
        return "cur"
    if has22 and not has23:
        return "prev"
    if has23 and has22:
        return "both"
    return default


def _period_from_range(text):
    """只判断是否指向某一年份（不看期初/期末），用于表内「2023年12月31日」这种分段行。"""
    t = re.sub(r"\s+", "", text or "")
    has23 = "2023年" in t
    has22 = "2022年" in t
    if has23 and not has22:
        return "cur"
    if has22 and not has23:
        return "prev"
    return None


def extract_aging(doc, head_pi, key, pack, expect=None, name=None, head_y=0.0):
    """在科目附注附近找「账龄分析/披露」表，返回两期账龄结构。

    年报常见两种版式：
      ① 每行两个金额（本期、上期），如美的应收账款；
      ② 每行「金额 占比」两组，如美的预付款项。
    占比统一由金额重新计算，不依赖印刷的百分比。
    """
    for pi in range(head_pi, min(head_pi + 4, doc.page_count)):
        page = doc[pi]
        y_limit, stop = _page_scope(page, name, head_y if pi == head_pi else 0.0) \
            if name else (page.rect.height, False)
        y_min = (head_y - 5) if (name and pi == head_pi) else 0.0
        text = page.get_text("text", clip=pymupdf.Rect(0, y_min, page.rect.width, y_limit))
        if "账龄" not in text:
            if stop:
                break
            continue
        # 找「账龄分析如下 / 按账龄披露 / 按账龄列示」这一行的 y
        y_line = 0.0
        text_lines = []
        for b in page.get_text("dict")["blocks"]:
            if b.get("type") != 0:
                continue
            for l in b["lines"]:
                s = "".join(x["text"] for x in l["spans"]).strip()
                if not s:
                    continue
                text_lines.append((l["bbox"][1], l["bbox"][3], l["bbox"][0], s))
                if l["bbox"][1] >= y_min and "账龄" in s and ("分析" in s or "披露" in s or "列示" in s):
                    y_line = l["bbox"][3]
        try:
            tabs = page.find_tables()
        except Exception:
            tabs = []
        chosen = None
        for t in tabs.tables:
            if t.bbox[1] < y_line - 8 or t.bbox[1] > y_limit or t.bbox[1] < y_min:
                continue
            data = t.extract()
            # 标签列在表格边框之外（如格力预付款项）时，用表左侧同高的文字行补标签
            row_labs = []
            for i, r in enumerate(data):
                lab = re.sub(r"\([a-zA-Z]\)$", "", ((r[0] if r else "") or "").replace("\n", " ")).strip()
                if not re.search(r"[\u4e00-\u9fff]", lab) and i < len(t.rows):
                    rb = t.rows[i].bbox
                    parts = [(x, s) for ly0, ly1, x, s in text_lines
                             if x < t.bbox[0] - 1 and rb[1] - 1.5 <= (ly0 + ly1) / 2 <= rb[3] + 1.5]
                    parts.sort()
                    ll = "".join(s for _, s in parts).strip()
                    if ll:
                        lab = ll
                row_labs.append(lab)
            if sum(1 for x in row_labs if _is_aging_label(x)) >= 2:
                chosen = (t, data, row_labs)
                break
        if not chosen:
            if stop:
                break
            continue
        t, data, row_labs = chosen
        unit = detect_unit(page.get_text())
        ncol = max((len(r) for r in data), default=0)
        col_labs = _col_labels(data, ncol)
        pct_cols = {i for i, s in enumerate(col_labs)
                    if any(k in s for k in ("比例", "占比", "%")) and "金额" not in s}

        def row_amts(cells):
            out = []
            for i, c in enumerate(cells):
                if i in pct_cols:
                    continue
                if i == 0 and re.search(r"[\u4e00-\u9fff]", c or ""):
                    continue
                for m in re.finditer(r"[（(]?-?\d[\d,]*(?:\.\d+)?%?[)）]?", c or ""):
                    tok = m.group(0)
                    if "%" in tok:
                        continue
                    core = tok.strip("()（）")
                    if "," not in core and re.fullmatch(r"\d{1,3}(?:\.\d+)?", core) \
                            and abs(float(core)) <= 100:
                        continue   # 表头写「比例（%）」但单元格不带 % 的百分比列
                    v = parse_number(tok)
                    if v is not None:
                        out.append(to_thousand(v, unit))
            return out

        rows, total = [], {"cur": None, "prev": None}
        has_net = False   # 出现「减：坏账准备」后的「合计」是净额，不能覆盖账面余额合计
        for idx, r in enumerate(data[1:], start=1):
            cells = [(c or "").replace("\n", " ").strip() for c in r]
            lab = re.sub(r"\([a-zA-Z]\)$", "", row_labs[idx] if idx < len(row_labs) else "").strip()
            if not lab:
                # 空标签 + 两个数字 = 合计行
                amts = row_amts(cells)
                if len(amts) >= 2 and not has_net:
                    total = {"cur": amts[0], "prev": amts[1]}
                continue
            if not _is_aging_label(lab):
                if "坏账准备" in lab:
                    has_net = True
                    continue
                if any(h in lab for h in _TOTAL_HINT):
                    amts = row_amts(cells)
                    if len(amts) >= 2:
                        if "合计" in lab and has_net:
                            # 减：坏账准备 后的合计是净额，账面余额合计此前已由「小计/余额」给出
                            continue
                        total = {"cur": amts[0], "prev": amts[1]}
                continue
            amts = row_amts(cells)
            if len(amts) < 2:
                continue
            rows.append({"label": lab, "cur": amts[0], "prev": amts[1]})
        if len(rows) < 2:
            continue
        # 合计缺失就用各行之和兜底
        if total["cur"] is None:
            total = {"cur": sum(r["cur"] for r in rows if r["cur"] is not None),
                     "prev": sum(r["prev"] for r in rows if r["prev"] is not None)}
        for r in rows:
            r["curShare"] = (r["cur"] / total["cur"]) if total["cur"] else None
            r["prevShare"] = (r["prev"] / total["prev"]) if total["prev"] else None
        # 逾期/长账龄文字说明
        overdue = ""
        m = _OVERDUE_RE.search(text.replace("\n", ""))
        if m:
            overdue = m.group(0).strip()
        W, H = page.rect.width, page.rect.height
        x0, y0, x1, y1 = t.bbox
        anchor = f"aging:{key}"
        pack["anchors"][anchor] = {
            "page": pi + 1, "printed": _printed(page, pi),
            "rects": [{"x": x0 / W, "y": y0 / H, "w": (x1 - x0) / W, "h": (y1 - y0) / H}],
        }
        pack["pages"].setdefault(str(pi + 1), {
            "pdfPage": pi + 1, "printedPage": _printed(page, pi),
            "image": f"/api/page/{pack['id']}/{pi + 1}.png", "section": "附注 · 账龄分析"})
        return {
            "status": "found", "page": pi + 1, "printed": _printed(page, pi),
            "anchor": anchor, "unit": unit, "rows": rows, "total": total,
            "overdueText": overdue,
        }
    return {"status": "missing", "statusKey": "parse_gap",
            "reason": "原文可能有，系统未识别：附注中没有检索到可识别的账龄分析表，需人工复核"}


def extract_overdue_sentence(doc, head_pi, key, pack):
    """应付账款等只给文字说明（如「账龄超过一年的应付账款为 X 元」）的科目。"""
    for pi in range(head_pi, min(head_pi + 3, doc.page_count)):
        text = doc[pi].get_text().replace("\n", "")
        m = _OVERDUE_RE.search(text)
        if not m:
            continue
        s = m.group(0).strip()
        anchor = f"aging:{key}"
        page = doc[pi]
        pack["anchors"].setdefault(anchor, {
            "page": pi + 1, "printed": _printed(page, pi), "rects": []})
        pack["pages"].setdefault(str(pi + 1), {
            "pdfPage": pi + 1, "printedPage": _printed(page, pi),
            "image": f"/api/page/{pack['id']}/{pi + 1}.png", "section": "附注 · 账龄说明"})
        return {"status": "text", "page": pi + 1, "printed": _printed(page, pi),
                "anchor": anchor, "rows": [], "total": {"cur": None, "prev": None},
                "overdueText": s}
    return {"status": "missing", "statusKey": "parse_gap",
            "reason": "原文可能有，系统未识别：附注中没有检索到账龄或逾期说明，需人工复核"}


def _add_anchor(pack, name, pi, page, bbox=None):
    W, H = page.rect.width, page.rect.height
    rects = []
    if bbox:
        x0, y0, x1, y1 = bbox
        rects = [{"x": x0 / W, "y": y0 / H, "w": (x1 - x0) / W, "h": (y1 - y0) / H}]
    pack["anchors"][name] = {"page": pi + 1, "printed": _printed(page, pi), "rects": rects}
    pack["pages"].setdefault(str(pi + 1), {
        "pdfPage": pi + 1, "printedPage": _printed(page, pi),
        "image": f"/api/page/{pack['id']}/{pi + 1}.png", "section": "附注"})


# ---------------------------------------------------------------- 坏账准备计提结构
PROVISION_KEYS = {"ar", "notes"}


def _prov_item(rec, unit):
    """附注计提表一行 → {label, gross, share, prov, rate, net}（金额千元、比例小数）。"""
    a, p = rec["amts"], rec["pcts"]
    if len(a) < 2:
        return None
    gross = to_thousand(a[0], unit)
    prov = to_thousand(abs(a[1]), unit)
    if len(a) >= 3:
        net = to_thousand(a[2], unit)
        share = p[0] if len(p) >= 2 else None
        rate = p[1] if len(p) >= 2 else (p[0] if p else (prov / gross if gross else None))
    else:
        net = None
        if len(p) >= 2:
            share, rate = p[0], p[1]
        elif len(p) == 1:
            # 只有一个百分比时：100% 是合计行的「占总额比例」，计提比例需反算
            if abs(p[0] - 1.0) < 1e-9:
                share, rate = 1.0, (prov / gross if gross else None)
            else:
                share, rate = None, p[0]
        else:
            share, rate = None, (prov / gross if gross else None)
    lab = re.sub(r"^其中[：:]\s*", "", rec["label"])
    return {"label": lab, "gross": gross, "share": share,
            "prov": prov, "rate": rate, "net": net}


def _extract_aging_rates(doc, head_pi, pack, name=None, head_y=0.0):
    """组合计提按账龄的计提比例阶梯（海尔/格力有；美的按境内外组合披露）。"""
    rates = {"cur": [], "prev": []}
    totals = {"cur": None, "prev": None}
    hit = None
    for pi in range(head_pi, min(head_pi + 8, doc.page_count)):
        page = doc[pi]
        y_limit, stop = _page_scope(page, name, head_y if pi == head_pi else 0.0) if name else (page.rect.height, False)
        unit = detect_unit(page.get_text())
        try:
            tabs = page.find_tables()
        except Exception:
            continue
        for t in tabs.tables:
            if t.bbox[1] > y_limit:
                continue
            rows = t.extract()
            if len(rows) < 2:
                continue
            hdr = _header_text(rows)
            if "账龄" not in hdr or ("计提比例" not in hdr and "信用损失率" not in hdr):
                continue
            state = _period_from(hdr, default="cur")
            if state == "both":
                state = "cur"
            got = []
            for r in rows:
                rec = _parse_note_row(r)
                if len(rec["amts"]) < 2:
                    continue
                lab, a = rec["label"], rec["amts"]
                if _is_aging_label(lab):
                    gross = to_thousand(a[0], unit)
                    prov = to_thousand(abs(a[1]), unit)
                    rate = rec["pcts"][0] if rec["pcts"] else (prov / gross if gross else None)
                    got.append({"label": lab, "gross": gross, "prov": prov, "rate": rate})
                elif "合计" in lab:
                    totals[state] = {"gross": to_thousand(a[0], unit),
                                     "prov": to_thousand(abs(a[1]), unit),
                                     "rate": rec["pcts"][0] if rec["pcts"] else None}
            if len(got) >= 2:
                rates[state] = got
                hit = hit or (pi, t.bbox)
        if stop:
            break
    if not rates["cur"] and not rates["prev"]:
        return None
    return {"rates": rates, "totals": totals, "hit": hit}


def _header_rows(rows):
    """表头行：从第一行起，直到出现第一行带金额的数据行。"""
    out = []
    for r in rows:
        if _parse_note_row(r)["amts"]:
            break
        out.append(r)
    return out


def _header_text(rows):
    return "".join("".join((c or "").split()) for r in _header_rows(rows) for c in r)


def _col_labels(rows, ncol):
    labs = [""] * ncol
    for r in _header_rows(rows):
        for i, c in enumerate(r[:ncol]):
            if c:
                labs[i] += re.sub(r"\s+", "", c)
    return labs


def _movement_rows(rows, unit):
    """坏账/跌价准备变动表：期初 → 本期计提/转回/核销 → 期末。
    优先按表头列位置取数（海尔等表的单元格稀疏，按顺序压缩会错位）；取不到再退回顺序法。"""
    hdr = _header_text(rows)
    ncol = max((len(r) for r in rows), default=0)
    labs = _col_labels(rows, ncol)
    colmap, date_cols = {}, []
    for i, lab in enumerate(labs):
        if not lab:
            continue
        if "期初" in lab:
            colmap.setdefault("open", i)
        elif "期末" in lab:
            colmap.setdefault("close", i)
        elif "计提" in lab:
            colmap.setdefault("charge", i)
        elif "转销" in lab or "核销" in lab:
            colmap.setdefault("writeoff", i)
        elif "转回" in lab:
            colmap.setdefault("reversal", i)
        elif "其他" in lab or "折算" in lab or "汇率" in lab:
            colmap.setdefault("other", i)
        if "12月31日" in lab or re.search(r"20\d{2}年", lab):
            date_cols.append(i)
    if "open" not in colmap and date_cols:
        colmap["open"] = min(date_cols)
    if "close" not in colmap and date_cols:
        colmap["close"] = max(date_cols)
    use_cols = any(colmap.get(k) is not None for k in ("open", "close", "charge"))

    out, total = [], None
    for r in rows:
        rec = _parse_note_row(r)
        a = rec["amts"]
        if len(a) < 3:
            continue
        lab = rec["label"]
        if any(k in lab for k in ("项目", "类别")) or "账面余额" in lab:
            continue
        if use_cols:
            def cv(k):
                i = colmap.get(k)
                return None if i is None else _cell_amt(r, i, unit)
            rev, wo = cv("reversal"), cv("writeoff")
            mv = {"label": lab or "合计", "open": cv("open"), "close": cv("close"),
                  "charge": cv("charge"),
                  "reversal": abs(rev) if rev is not None else None,
                  "writeoff": abs(wo) if wo is not None else None,
                  "other": cv("other")}
        else:
            mv = {"label": lab or "合计", "open": to_thousand(a[0], unit),
                  "close": to_thousand(a[-1], unit),
                  "charge": None, "reversal": None, "writeoff": None, "other": None}
            if "其他增加" in hdr:
                if len(a) >= 6:
                    mv.update(charge=to_thousand(a[1], unit), other=to_thousand(a[2], unit),
                              reversal=to_thousand(a[3], unit), writeoff=to_thousand(a[4], unit))
                elif len(a) == 5:
                    mv.update(charge=to_thousand(a[1], unit), reversal=to_thousand(a[2], unit),
                              writeoff=to_thousand(a[3], unit))
                else:
                    mv.update(charge=to_thousand(a[1], unit))
            elif "折算" in hdr:
                if len(a) >= 5:
                    mv.update(charge=to_thousand(a[1], unit), writeoff=to_thousand(abs(a[2]), unit),
                              other=to_thousand(a[3], unit))
                else:
                    mv.update(charge=to_thousand(a[1], unit))
            elif "转回" in hdr and "转销" in hdr:
                if len(a) >= 5:
                    mv.update(charge=to_thousand(a[1], unit), reversal=to_thousand(a[2], unit),
                              writeoff=to_thousand(a[3], unit))
                else:
                    mv.update(charge=to_thousand(a[1], unit))
            else:
                if len(a) >= 5:
                    mv.update(charge=to_thousand(a[1], unit), reversal=to_thousand(a[2], unit),
                              writeoff=to_thousand(a[3], unit))
                elif len(a) == 4:
                    mv.update(charge=to_thousand(a[1], unit), writeoff=to_thousand(a[2], unit))
                else:
                    mv.update(charge=to_thousand(a[1], unit))
        if "合计" in lab or not lab:
            total = mv
        else:
            out.append(mv)
    return out, total


def _extract_movement(doc, head_pi, key, pack, name=None, head_y=0.0):
    """坏账准备变动：优先找变动表，找不到再读文字披露（美的应收账款）。"""
    for pi in range(head_pi, min(head_pi + 8, doc.page_count)):
        page = doc[pi]
        y_limit, stop = _page_scope(page, name, head_y if pi == head_pi else 0.0) if name else (page.rect.height, False)
        unit = detect_unit(page.get_text())
        try:
            tabs = page.find_tables()
        except Exception:
            continue
        for t in tabs.tables:
            if t.bbox[1] > y_limit:
                continue
            rows = t.extract()
            if len(rows) < 2:
                continue
            hdr = _header_text(rows)
            if "期初" not in hdr or "计提" not in hdr or "期末" not in hdr:
                continue
            if not any(k in hdr for k in ("转回", "转销", "核销")) or "账龄" in hdr:
                continue
            mrows, total = _movement_rows(rows, unit)
            if total is None and len(mrows) == 1:
                total = mrows[0]
            if not mrows and not total:
                continue
            anchor = f"move:{key}"
            _add_anchor(pack, anchor, pi, page, t.bbox)
            return {"rows": mrows, "total": total, "page": pi + 1,
                    "printed": _printed(page, pi), "anchor": anchor}
        if stop:
            break
    for pi in range(head_pi, min(head_pi + 6, doc.page_count)):
        page = doc[pi]
        y_limit, stop = _page_scope(page, name, head_y if pi == head_pi else 0.0) if name else (page.rect.height, False)
        clip = pymupdf.Rect(0, 0, page.rect.width, y_limit)
        t = re.sub(r"\s+", "", page.get_text("text", clip=clip))
        m1 = re.search(r"计提的坏账准备金额为([\d,]+)元[（(]2022年度[：:]([\d,]+)元", t)
        m2 = re.search(r"转回的坏账准备金额为([\d,]+)元[（(]2022年度[：:]([\d,]+)元", t)
        m3 = re.search(r"核销的坏账准备金额为([\d,]+)元[（(]2022年度[：:]([\d,]+)元", t)
        if not (m1 or m2 or m3):
            if stop:
                break
            continue
        def g(m, i):
            return float(m.group(i).replace(",", "")) / 1000.0 if m else None
        anchor = f"move:{key}"
        _add_anchor(pack, anchor, pi, page)
        return {"rows": [], "page": pi + 1, "printed": _printed(page, pi), "anchor": anchor,
                "total": {"label": "坏账准备", "open": None, "close": None,
                          "charge": g(m1, 1), "reversal": g(m2, 1), "writeoff": g(m3, 1), "other": None},
                "prev": {"charge": g(m1, 2), "reversal": g(m2, 2), "writeoff": g(m3, 2)}}
    return None


def extract_provision(doc, head_pi, key, pack, expect_net=None, name=None, head_y=0.0):
    """附注「按坏账计提方法分类」表：单项 vs 组合、两期余额/占比/计提比例。

    兼容三种版式：
      ① 一张表列单项/组合/合计（海尔、格力）；
      ② 单项、组合各一张明细表，各自带合计行（美的应收账款）；
      ③ 表内分两期段（2023 年 / 2022 年）（美的应收票据）。
    """
    data = {p: {"total": None, "single": None, "combo": None, "details": []} for p in ("cur", "prev")}
    hit = None
    for pi in range(head_pi, min(head_pi + 7, doc.page_count)):
        page = doc[pi]
        y_limit, stop = _page_scope(page, name, head_y if pi == head_pi else 0.0) if name else (page.rect.height, False)
        unit = detect_unit(page.get_text())
        try:
            tabs = page.find_tables()
        except Exception:
            continue
        for t in tabs.tables:
            if t.bbox[1] > y_limit:
                continue
            rows = t.extract()
            if len(rows) < 2:
                continue
            ctx = _text_above(page, t.bbox[1])
            header_raw = _header_text(rows)
            full = "".join("".join((c or "").split()) for r in rows for c in r)
            joined = ctx + full
            if not (("单项" in joined or "组合" in joined)
                    and ("坏账" in joined or "计提" in joined or "信用损失" in joined)):
                continue
            # 账龄计提比例表与准备变动表另有专用解析，不能混进分类表
            if "账龄" in header_raw or "本期变动" in header_raw or "核销" in header_raw \
                    or ("期初" in header_raw and "期末" in header_raw):
                continue
            if "前五名" in full or "家客户" in full or "家单位" in full:
                continue
            kind_hint = "single" if "单项" in ctx else ("combo" if "组合" in ctx else None)
            state = _period_from(ctx + header_raw)
            if state == "both":
                state = None
            for r in rows:
                raw = "".join((c or "").replace("\n", "").replace(" ", "") for c in r)
                if "续表" in raw:
                    continue
                rec0 = _parse_note_row(r)
                yr = _period_from_range(raw)
                if not rec0["amts"]:
                    if yr:
                        state = yr
                    continue
                for sub in _split_multi(r):
                    rec = _parse_note_row(sub)
                    item = _prov_item(rec, unit)
                    if item is None:
                        continue
                    lab = rec["label"]
                    if "前五名" in lab or "家客户" in lab or "家单位" in lab:
                        continue
                    if any(k in lab for k in ("项目", "类别", "账面余额")):
                        continue
                    per = state
                    if per is None:
                        cur = data["cur"]
                        per = "cur" if (cur["total"] is None and cur["single"] is None
                                        and cur["combo"] is None and not cur["details"]) else "prev"
                    if _is_total_label(lab):
                        if kind_hint in ("single", "combo"):
                            if data[per][kind_hint] is None:
                                data[per][kind_hint] = item
                        else:
                            data[per]["total"] = item
                    elif "单项" in lab:
                        data[per]["single"] = item
                    elif ("低风险" in lab or "账龄组合" in lab or "业务组合" in lab
                          or "客户" in lab or lab.startswith("其中")):
                        parent = "combo" if ("组合" in lab or "业务" in lab or kind_hint == "combo") else "single"
                        if not any(x["label"] == lab and x.get("parent") == parent
                                   for x in data[per]["details"]):
                            data[per]["details"].append({**item, "parent": parent})
                    elif "组合" in lab:
                        data[per]["combo"] = item
            hit = hit or (pi, t.bbox)
        if stop:
            break

    for per in ("cur", "prev"):
        d = data[per]
        for kind in ("single", "combo"):
            if d[kind] is None:
                sub = [x for x in d["details"] if x["parent"] == kind]
                if sub:
                    gross = sum(x["gross"] for x in sub)
                    prov = sum(x["prov"] for x in sub)
                    d[kind] = {"label": "单项计提" if kind == "single" else "按组合计提",
                               "gross": gross, "prov": prov, "net": gross - prov,
                               "rate": (prov / gross if gross else None), "share": None}
        tot, s, c = d["total"], d["single"], d["combo"]
        if s and (not s.get("label") or "单项" not in s["label"]):
            s["label"] = "按单项计提"
        if c and (not c.get("label") or "组合" not in c["label"]):
            c["label"] = "按组合计提"
        if tot is not None and (not tot.get("label") or "合计" not in tot["label"]):
            tot["label"] = "合计"
        if tot is None and (s or c):
            gross = (s["gross"] if s else 0) + (c["gross"] if c else 0)
            prov = (s["prov"] if s else 0) + (c["prov"] if c else 0)
            tot = {"label": "合计", "gross": gross, "prov": prov, "net": gross - prov,
                   "rate": (prov / gross if gross else None), "share": 1.0}
        if tot is not None:
            if tot.get("net") is None:
                tot["net"] = tot["gross"] - tot["prov"]
            if tot.get("rate") is None and tot["gross"]:
                tot["rate"] = tot["prov"] / tot["gross"]
            if tot.get("share") is None:
                tot["share"] = 1.0
            if s and s.get("share") is None and tot["gross"]:
                s["share"] = s["gross"] / tot["gross"]
            if c and c.get("share") is None and tot["gross"]:
                c["share"] = c["gross"] / tot["gross"]
            for x in d["details"]:
                if x.get("share") is None and tot["gross"]:
                    x["share"] = x["gross"] / tot["gross"]
            d["total"] = tot

    if data["cur"]["total"] is None and data["prev"]["total"] is None:
        return None

    ar = _extract_aging_rates(doc, head_pi, pack, name, head_y)
    mv = _extract_movement(doc, head_pi, key, pack, name, head_y)
    for per in ("cur", "prev"):
        data[per]["agingRates"] = (ar["rates"].get(per, []) if ar else [])
        data[per]["agingTotal"] = (ar["totals"].get(per) if ar else None)
        data[per]["movement"] = None
    if mv and mv.get("total"):
        m = dict(mv["total"])
        if data["cur"]["total"]:
            m["close"] = m.get("close") or data["cur"]["total"]["prov"]
            m["open"] = m.get("open") or (data["prev"]["total"]["prov"] if data["prev"]["total"] else None)
        data["cur"]["movement"] = m
    if mv and mv.get("prev"):
        p = dict(mv["prev"])
        if data["prev"]["total"]:
            p["close"] = p.get("close") or data["prev"]["total"]["prov"]
        data["prev"]["movement"] = p

    out = {"status": "found", "cur": data["cur"], "prev": data["prev"]}
    if hit:
        anchor = f"prov:{key}"
        _add_anchor(pack, anchor, hit[0], doc[hit[0]], hit[1])
        out.update({"page": hit[0] + 1, "printed": _printed(doc[hit[0]], hit[0]),
                    "anchor": anchor, "unit": detect_unit(doc[hit[0]].get_text())})
    if mv:
        out["moveAnchor"] = mv["anchor"]
        out["movePage"] = mv["page"]
        out["movePrinted"] = mv["printed"]
    if ar and ar["hit"]:
        ra = f"provage:{key}"
        _add_anchor(pack, ra, ar["hit"][0], doc[ar["hit"][0]], ar["hit"][1])
        out["rateAnchor"] = ra
        out["ratePage"] = ar["hit"][0] + 1
        out["ratePrinted"] = _printed(doc[ar["hit"][0]], ar["hit"][0])
    return out


# ---------------------------------------------------------------- 应收票据质量
def _cell_amt(cells, idx, unit):
    if idx is None or idx >= len(cells):
        return None
    rec = _parse_note_row([cells[idx]])
    if not rec["amts"]:
        return None
    return to_thousand(rec["amts"][0], unit)


def _endorse_cols(rows):
    tc = uc = None
    for r in rows[:3]:
        cells = [(c or "").replace("\n", "") for c in r]
        for i, c in enumerate(cells):
            if "未终止确认" in c:
                uc = i
            elif "终止确认" in c and tc is None:
                tc = i
    return tc, uc


def extract_notes_quality(doc, head_pi, key, pack, expect_net=None, name=None, head_y=0.0):
    """应收票据质量：银行/商业承兑构成、坏账准备、质押、已背书或贴现未到期。"""
    types = []
    gross, prov, net = ({"cur": None, "prev": None} for _ in range(3))
    hit = None
    unit_seen = "千元"
    endorsed = pledged = movement = None
    for pi in range(head_pi, min(head_pi + 5, doc.page_count)):
        page = doc[pi]
        y_limit, stop = _page_scope(page, name, head_y if pi == head_pi else 0.0) if name else (page.rect.height, False)
        text = page.get_text("text", clip=pymupdf.Rect(0, 0, page.rect.width, y_limit))
        unit = detect_unit(text)
        if pledged is None:
            m = re.search(r"质押的应收票据为\s*([\d,]+(?:\.\d+)?)\s*元[（(]期初金额\s*([\d,]+(?:\.\d+)?)\s*元", text)
            if m:
                anchor = f"pledge:{key}"
                _add_anchor(pack, anchor, pi, page)
                pledged = {"cur": to_thousand(float(m.group(1).replace(",", "")), unit),
                           "prev": to_thousand(float(m.group(2).replace(",", "")), unit),
                           "page": pi + 1, "printed": _printed(page, pi), "text": m.group(0),
                           "anchor": anchor}
            elif re.search(r"已质押的应收票据\s*\n?\s*无", text):
                anchor = f"pledge:{key}"
                _add_anchor(pack, anchor, pi, page)
                pledged = {"cur": 0.0, "prev": 0.0, "none": True, "page": pi + 1,
                           "printed": _printed(page, pi), "text": "附注：期末已质押的应收票据 无",
                           "anchor": anchor}
        try:
            tabs = page.find_tables()
        except Exception:
            continue
        for t in tabs.tables:
            if t.bbox[1] > y_limit:
                continue
            rows = t.extract()
            if len(rows) < 2:
                continue
            full = "".join("".join((c or "").split()) for r in rows for c in r)
            if "终止确认" in full and ("承兑" in full or "商业" in full):
                tc, uc = _endorse_cols(rows)
                e_rows, e_total = [], {"terminated": None, "unterm": None}
                for r in rows:
                    cells = [(c or "").replace("\n", " ").strip() for c in r]
                    rec = _parse_note_row(r)
                    lab = rec["label"]
                    if any(k in lab for k in ("项目", "种类", "类别")) or "期末" in lab:
                        continue
                    terminated = _cell_amt(cells, tc, unit)
                    unterm = _cell_amt(cells, uc, unit)
                    if terminated is None and unterm is None:
                        continue
                    if not lab or "合计" in lab:
                        e_total = {"terminated": terminated, "unterm": unterm}
                        continue
                    if "承兑" in lab:
                        e_rows.append({"label": lab, "terminated": terminated, "unterm": unterm})
                if e_rows:
                    anchor = f"endorse:{key}"
                    _add_anchor(pack, anchor, pi, page, t.bbox)
                    endorsed = {"rows": e_rows, "total": e_total, "page": pi + 1,
                                "printed": _printed(page, pi), "anchor": anchor}
                continue
            if ("银行承兑" in full or "商业承兑" in full) and "终止确认" not in full:
                if hit is None:
                    for r in rows:
                        rec = _parse_note_row(r)
                        a = rec["amts"]
                        if not a:
                            continue
                        lab = rec["label"]
                        cur_v = to_thousand(a[0], unit)
                        prev_v = to_thousand(a[1], unit) if len(a) >= 2 else None
                        if not lab:
                            net["cur"], net["prev"] = cur_v, prev_v
                        elif "银行承兑" in lab or "商业承兑" in lab:
                            types.append({"label": lab, "cur": cur_v, "prev": prev_v})
                        elif "坏账准备" in lab:
                            prov["cur"], prov["prev"] = abs(cur_v), abs(prev_v) if prev_v is not None else None
                        elif "净额" in lab:
                            net["cur"], net["prev"] = cur_v, prev_v
                        elif "余额" in lab:
                            gross["cur"], gross["prev"] = cur_v, prev_v
                        elif "合计" in lab and gross["cur"] is None:
                            gross["cur"], gross["prev"] = cur_v, prev_v
                    if types:
                        hit = (pi, t.bbox)
                        unit_seen = unit
            if movement is None and "本期计提" in full and "期初" in full and "转回" in full \
                    and "终止确认" not in full:
                mrows, mtotal = _movement_rows(rows, unit)
                if mtotal is None and len(mrows) == 1:
                    mtotal = mrows[0]
                if mtotal:
                    anchor = f"notesmove:{key}"
                    _add_anchor(pack, anchor, pi, page, t.bbox)
                    movement = {"rows": mrows, "total": mtotal, "page": pi + 1,
                                "printed": _printed(page, pi), "anchor": anchor}
        if stop:
            break
    if not types and gross["cur"] is None:
        return None
    if gross["cur"] is None:
        vals = [x["cur"] for x in types if x.get("cur") is not None]
        pvals = [x["prev"] for x in types if x.get("prev") is not None]
        gross["cur"] = sum(vals) if vals else None
        gross["prev"] = sum(pvals) if pvals else None
    if prov["cur"] is None:
        prov = {"cur": 0.0, "prev": 0.0}
    if net["cur"] is None and gross["cur"] is not None:
        net = {"cur": gross["cur"] - prov["cur"],
               "prev": (gross["prev"] - prov["prev"]) if gross["prev"] is not None else None}
    anchor = None
    if hit:
        anchor = f"notes:{key}"
        _add_anchor(pack, anchor, hit[0], doc[hit[0]], hit[1])
    return {"status": "found", "page": hit[0] + 1 if hit else None,
            "printed": _printed(doc[hit[0]], hit[0]) if hit else None,
            "anchor": anchor, "unit": unit_seen, "types": types,
            "gross": gross, "provision": prov, "net": net,
            "pledged": pledged, "endorsed": endorsed, "movement": movement}


# ---------------------------------------------------------------- 存货跌价准备
def extract_inventory_detail(doc, note_start, pack, expect_net=None):
    """存货分类（账面余额/跌价准备/账面价值 × 两期）与跌价准备变动表。

    表格识别对 6 列存货表可能压列，这里统一按单元格文本解析并逐行判定期间；
    科目附注标题可能先命中会计政策页，真正的表在几十页之后，因此在整个附注区检索。
    """
    for pi in range(note_start, min(note_start + 90, doc.page_count)):
        page = doc[pi]
        text = page.get_text()
        if not any(k in text for k in ("存货分类", "存货明细", "存货情况", "存货跌价准备")):
            continue
        unit = detect_unit(text)
        try:
            tabs = page.find_tables()
        except Exception:
            continue
        classes, order = {}, []
        total = {"cur": None, "prev": None}
        cls_bbox = cls_pi = None
        mv_rows, mv_total, mv_bbox, mv_pi = [], None, None, None
        for t in tabs.tables:
            rows = t.extract()
            if len(rows) < 2:
                continue
            hdr = _header_text(rows)
            full = "".join("".join((c or "").split()) for r in rows for c in r)
            if ("账面价值" in full and ("跌价" in full or "减值" in full)
                    and "计提" not in hdr):
                state = _period_from(hdr, default="cur")
                if state == "both":
                    state = "cur"
                for r in rows:
                    raw = "".join((c or "").replace("\n", "").replace(" ", "") for c in r)
                    if "续表" in raw:
                        state = "prev" if state == "cur" else state
                        continue
                    rec = _parse_note_row(r)
                    lab = rec["label"]
                    if any(k in lab for k in ("项目", "账面余额", "账面价值", "跌价准备", "减值准备")):
                        continue
                    # 逐单元格取金额：美的每期一个单元格（内含 2~3 个数），海尔/格力每列一个数
                    cell_amts = []
                    for c in r[1:]:
                        cr = _parse_note_row([c])
                        if cr["amts"]:
                            cell_amts.append(cr["amts"])
                    def trip(a):
                        if len(a) >= 3:
                            return (a[0], abs(a[1]), a[2])
                        if len(a) == 2:
                            return (a[0], 0.0, a[1])
                        return None
                    if any(len(x) >= 2 for x in cell_amts):
                        pv = {}
                        if len(cell_amts) >= 1 and trip(cell_amts[0]):
                            pv["cur"] = trip(cell_amts[0])
                        if len(cell_amts) >= 2 and trip(cell_amts[1]):
                            pv["prev"] = trip(cell_amts[1])
                    else:
                        all_a = [v for x in cell_amts for v in x]
                        if len(all_a) >= 3:
                            pv = {state: (all_a[0], abs(all_a[1]), all_a[2])}
                        elif len(all_a) == 2:
                            pv = {state: (all_a[0], 0.0, all_a[1])}
                        else:
                            ps = _period_from(raw)
                            if ps in ("cur", "prev"):
                                state = ps
                            continue
                    if not pv:
                        continue
                    if not lab or "合计" in lab or "总计" in lab:
                        for p, v in pv.items():
                            total[p] = v
                        continue
                    if lab not in classes:
                        classes[lab] = {"label": lab, "cur": None, "prev": None}
                        order.append(lab)
                    for p, v in pv.items():
                        classes[lab][p] = v
                if cls_bbox is None:
                    cls_bbox, cls_pi = t.bbox, pi
            elif (("计提" in hdr and any(k in hdr for k in ("转回", "转销", "核销"))
                   and ("期初" in hdr or "12月31日" in hdr)
                   and ("期末" in hdr or "12月31日" in hdr))
                  and mv_total is None):
                mrows, mtotal = _movement_rows(rows, unit)
                if mtotal is None and len(mrows) == 1:
                    mtotal = mrows[0]
                if mtotal or mrows:
                    mv_rows, mv_total = mrows, mtotal
                    mv_bbox, mv_pi = t.bbox, pi
        if len(order) < 2 or not total["cur"]:
            continue
        net_tot = to_thousand(total["cur"][2], unit)
        if expect_net and net_tot and abs(net_tot - expect_net) / max(abs(expect_net), 1) > 0.05:
            continue
        def fmt(v):
            if not v:
                return None
            gross, prov, net = v
            return {"gross": to_thousand(gross, unit), "prov": to_thousand(prov, unit),
                    "net": to_thousand(net, unit), "rate": (prov / gross if gross else None)}
        cls_list = []
        for lab in order:
            c = classes[lab]
            cur_v, prev_v = fmt(c.get("cur")), fmt(c.get("prev"))
            if not cur_v and not prev_v:
                continue
            cls_list.append({"label": lab, "cur": cur_v, "prev": prev_v})
        if not cls_list:
            continue
        tot = {}
        for p in ("cur", "prev"):
            v = total.get(p)
            if v:
                tot[p] = fmt(v)
        comp_rows = [{"label": x["label"],
                      "cur": x["cur"]["net"] if x["cur"] else None,
                      "prev": x["prev"]["net"] if x["prev"] else None} for x in cls_list]
        anchor = "inventory:impair"
        if cls_bbox:
            _add_anchor(pack, anchor, cls_pi, doc[cls_pi], cls_bbox)
        out = {"status": "found", "classes": cls_list, "total": tot,
               "movement": ({"rows": mv_rows, "total": mv_total,
                             "page": mv_pi + 1, "printed": _printed(doc[mv_pi], mv_pi)}
                            if (mv_rows or mv_total) else None),
               "compRows": comp_rows, "anchor": anchor,
               "page": cls_pi + 1, "printed": _printed(doc[cls_pi], cls_pi), "unit": unit}
        if mv_bbox and mv_pi is not None:
            _add_anchor(pack, "inventory:move", mv_pi, doc[mv_pi], mv_bbox)
            out["moveAnchor"] = "inventory:move"
            out["movePage"] = mv_pi + 1
            out["movePrinted"] = _printed(doc[mv_pi], mv_pi)
        return out
    return None


def _note_floor(doc, note_start):
    """附注区起点：跳过母公司报表，从「合并财务报表项目附注/注释」开始。"""
    for i in range(note_start, min(note_start + 80, doc.page_count)):
        t = doc[i].get_text()
        if ("财务报表项目附注" in t or "财务报表项目注释" in t) and "合并" in t:
            return i
    return note_start


def _page_scope(page, name, skip_y=0.0):
    """本页若出现下一个科目的一级标题，返回 (y_limit, stop)：只处理该行以上的表。
    标题可能被拆成「(4)」与「应收账款」两段，先按 y 合并同一行再判断。"""
    H = page.rect.height
    lines = []
    for b in page.get_text("dict")["blocks"]:
        if b.get("type") != 0:
            continue
        for l in b["lines"]:
            t = "".join(x["text"] for x in l["spans"]).strip()
            if t:
                lines.append((l["bbox"][1], l["bbox"][0], t))
    lines.sort()
    rows = []
    for y, x, t in lines:
        if rows and abs(y - rows[-1][0]) <= 3.5:
            rows[-1][1].append((x, t))
        else:
            rows.append([y, [(x, t)]])
    for y, parts in rows:
        if y < skip_y:
            continue
        txt = "".join(t for _, t in sorted(parts)).strip()
        if "续" in txt:
            continue
        # 一级标题必须带编号分隔符（「4、 应收票据」「(3) 应收票据」），
        # 全角括号「（2）」是子标题，不能当成下一个科目
        m = re.match(r"^(?:\(\s*\d{1,3}\s*\)|\d{1,3}\s*[、.．)）])\s*([\u4e00-\u9fffA-Za-z]{2,14})$", txt)
        if m:
            nm = m.group(1).strip()
        elif txt in ACC_NAMES and txt != name and len(txt) >= 3:
            nm = txt
        else:
            continue
        if nm == name:
            continue
        if name and name in nm:
            continue
        if nm in ACC_NAMES:
            return y, True
        if any(k in nm for k in ("分析", "说明", "情况", "列示", "披露", "政策", "会计",
                                 "重要", "报表", "附注", "项目", "明细", "分类", "方法",
                                 "构成", "变动", "计提", "坏账", "账龄", "跌价", "减值",
                                 "核销", "质押", "背书", "贴现")):
            continue
        if len(nm) <= 12:
            return y, True
    return H, False


def build_drilldowns(doc, pack, note_start):
    """对核心科目做 best-effort 下钻。"""
    note_start = _note_floor(doc, note_start)
    rows_index = {}
    for stmt, d in pack["statements"].items():
        for r in d["rows"]:
            rows_index[(stmt, r["key"])] = r

    texts = [doc[i].get_text() for i in range(doc.page_count)]
    out = {}
    for stmt, key, name in CORE:
        r = rows_index.get((stmt, key))
        if not r:
            continue
        syn = [name]
        if key == "np_parent":
            syn = ["归属于母公司股东的净利润", "归属于母公司所有者的净利润", "净利润"]
        head = find_note_head(doc, syn, note_start, texts)
        comp = {"status": "missing", "statusKey": "parse_gap",
                "reason": ("损益/现金流科目按性质汇总列示，系统未做自动构成拆分，需人工复核"
                           if key not in AUTO_COMP else
                           "原文可能有，系统未识别：该 PDF 的附注版式尚未自动适配（或未检索到明细），需人工复核")}
        anchor = None
        if head:
            pi, y, raw = head
            trows, unit = note_table(doc, pi, y, name_hint=syn, expect=r["cur"])
            tpi = pi
            # 科目标题落在页尾时，明细表在下一页开头（如格力「合同负债」）
            if not trows and y > doc[pi].rect.height * 0.68 and pi + 1 < doc.page_count:
                trows2, unit2 = note_table(doc, pi + 1, 0.0, name_hint=syn, expect=r["cur"])
                if trows2:
                    trows, unit, tpi = trows2, unit2, pi + 1
            if trows:
                page = doc[tpi]
                W, H = page.rect.width, page.rect.height
                x0 = min(t["bbox"][0] for t in trows)
                y0 = min(t["bbox"][1] for t in trows)
                x1 = max(t["bbox"][2] for t in trows)
                y1 = max(t["bbox"][3] for t in trows)
                anchor = f"note:{key}"
                pack["anchors"][anchor] = {
                    "page": tpi + 1, "printed": _printed(page, tpi),
                    "rects": [{"x": x0 / W, "y": y0 / H, "w": (x1 - x0) / W, "h": (y1 - y0) / H}],
                }
                comp = {"status": "found", "title": raw, "page": tpi + 1,
                        "printed": _printed(page, tpi), "unit": unit,
                        "anchor": anchor,
                        "rows": [{"label": t["label"], "cur": t["cur"], "prev": t["prev"]} for t in trows]}
                pack["pages"].setdefault(str(tpi + 1), {
                    "pdfPage": tpi + 1, "printedPage": _printed(page, tpi),
                    "image": f"/api/page/{pack['id']}/{tpi + 1}.png", "section": f"附注 · {name}"})

        # 存货分类与跌价准备：单独按账面余额/跌价准备/账面价值三列解析
        impairment = None
        if key == "inventory":
            inv = extract_inventory_detail(doc, note_start, pack, r["cur"])
            if inv:
                impairment = inv
                comp_rows = inv.pop("compRows", [])
                inv_anchor = inv.get("anchor") or f"note:{key}"
                anchor = inv_anchor
                comp = {"status": "found", "title": "存货分类（账面价值）",
                        "page": inv["page"], "printed": inv["printed"],
                        "unit": inv["unit"], "anchor": inv_anchor, "rows": comp_rows}
                pack["pages"].setdefault(str(inv["page"]), {
                    "pdfPage": inv["page"], "printedPage": inv["printed"],
                    "image": f"/api/page/{pack['id']}/{inv['page']}.png",
                    "section": "附注 · 存货分类与跌价准备"})

        # 账龄分析：应收类/预付类有完整账龄表；应付类只有一句长账龄文字说明
        aging = {"status": "missing", "statusKey": "parse_gap",
                 "reason": "原文可能有，系统未识别：附注中没有检索到可识别的账龄分析，需人工复核"}
        if head:
            gross_expect = None
            if comp.get("status") == "found" and comp.get("rows"):
                pos = [x for x in comp["rows"] if x.get("cur") and x["cur"] > 0]
                if pos:
                    gross_expect = {"cur": pos[0]["cur"], "prev": pos[0]["prev"]}
            if not gross_expect:
                gross_expect = {"cur": r["cur"], "prev": r["prev"]}
            if key in AGING_KEYS:
                aging = extract_aging(doc, head[0], key, pack, gross_expect, name, head[1])
            elif key in OVERDUE_KEYS:
                aging = extract_overdue_sentence(doc, head[0], key, pack)
            # 海尔式版式：通用构成把账龄表误抓成构成（本期金额为空），
            # 账龄块已覆盖该信息，直接废弃不可靠的构成
            if aging.get("status") == "found" and comp.get("status") == "found" \
                    and any(x.get("cur") is None for x in comp.get("rows", [])):
                comp = {"status": "missing", "statusKey": "undisclosed",
                        "reason": "附注以账龄表披露、未单列二级科目构成（见下方「账龄分析」）；"
                                  "账龄总额为坏账准备前的账面余额，与报表净额之差即坏账准备"}

        # 坏账准备计提结构（单项 vs 组合、按账龄计提比例、变动）
        provision = None
        if key in PROVISION_KEYS and head:
            provision = extract_provision(doc, head[0], key, pack, r["cur"], name, head[1])
        if comp["status"] != "found" and (aging.get("status") == "found" or provision):
            if key in AGING_KEYS:
                comp = {"status": "missing", "statusKey": "undisclosed",
                        "reason": ("附注以账龄与坏账计提方法披露，未单列二级科目构成；见下方「账龄分析」与「坏账准备计提结构」"
                                   if key == "ar" else
                                   "附注以账龄披露，未单列二级科目构成；见下方「账龄分析」")}
            else:
                comp = {"status": "missing", "statusKey": "undisclosed",
                        "reason": "附注按计提方法披露，未单列二级科目构成；见下方「坏账准备计提结构」"}

        # 应收票据质量：承兑人结构、质押、已背书或贴现未到期
        notes_q = None
        if key == "notes" and head:
            notes_q = extract_notes_quality(doc, head[0], key, pack, r["cur"], name, head[1])

        related = []
        base_chg = pct(r["cur"], r["prev"])
        for rel in RELATED.get(key, []):
            rr = rows_index.get((rel["stmt"], rel["key"]))
            if not rr:
                continue
            ch = pct(rr["cur"], rr["prev"])
            # 影响方向：两个指标同比的符号是否一致
            dirn = "同向"
            if base_chg is not None and ch is not None:
                dirn = "同向" if (base_chg >= 0) == (ch >= 0) else "反向"
            impact = f'{rr["name"]} {fmt_pct(ch)}　vs　本项 {fmt_pct(base_chg)} → {dirn}'
            related.append({
                "label": rr["name"], "stmt": rel["stmt"], "key": rel["key"],
                "cur": rr["cur"], "prev": rr["prev"], "chg": ch,
                "relationType": rel["type"],
                "impact": impact, "dir": dirn,
                "note": rel["why"], "meaning": rel["meaning"], "next": rel["next"],
                "evidence": f'合并{STM.get(rel["stmt"], "")} · 第 {rr.get("printed") or rr.get("page")} 页',
                "anchor": rr["anchor"],
            })

        biz = []
        for e in text_explanations(doc, syn, texts=texts):
            biz.append({"source": "年报正文", "text": e["text"], "page": e["page"], "printed": e["printed"]})
        if not biz:
            biz.append({"source": "none", "statusKey": "not_searched",
                        "text": "尚未搜索到：已检索的正文与附注中未找到针对该科目的明确解释（不代表公司未披露）。"})

        out[f"{stmt}.{key}"] = {
            "key": key, "stmt": stmt, "name": name,
            "definition": DEFINITION.get(key, ""),
            "composition": comp,
            "aging": aging,
            "provision": provision,
            "notesQuality": notes_q,
            "impairment": impairment,
            "related": related[:4],
            "business": biz,
            "cashFlowBridge": cash_bridge(rows_index) if key in ("cash", "ocf") else None,
            "boundary": BOUNDARY.get(stmt, []) + [
                f"本页明细来自附注表格的自动抽取（{comp.get('status') == 'found' and '已定位' or '原文可能有、系统未识别'}），"
                "科目名映射存在误配可能，请对照右侧原文核对。"],
            "confidence": round(min(0.99, (r.get("conf") or 0.8) * (0.96 if comp["status"] == "found" else 0.82)), 2),
        }
    return out
