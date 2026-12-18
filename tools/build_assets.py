#!/usr/bin/env python3
"""从巨潮资讯下载的美的集团 2023 年年度报告 PDF 中提取页面截图与原文锚点。

锚点粒度：表-行-列。spec = (anchor_id, 起始串, 结束串或 None, 是否整行)
  - 结束串为 None 且 row=False -> 只框住该单元格所在文本行
  - row=True                    -> 框住同一表格行的所有单元格（含年份列）
  - 结束串不为 None             -> 框住从起始行到结束行的整段

用法: python3 tools/build_assets.py
输出: assets/pdf-pages/pNNN.png, data/anchors.json
"""
import json
import os
import re

import pymupdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PDF = os.path.join(ROOT, "data", "raw", "midea-2023-annual.pdf")
OUT_IMG = os.path.join(ROOT, "assets", "pdf-pages")
OUT_JSON = os.path.join(ROOT, "data", "anchors.json")

DPI = 165

ANCHORS = {
    # —— 经营讨论 ——
    51: [
        ("a-rev-total", "372,037,280", None, True),
        ("a-rev-yoy", "8.18%", None, True),
    ],
    52: [
        ("a-gross-margin-hvac", "25.57%", None, True),
    ],
    55: [
        ("a-rd-invest", "14,583,311", None, True),
        ("a-rd-ratio", "3.92%", None, True),
        ("a-rd-cap-none", "研发投入资本化率大幅变动的原因及其合理性说明", "不适用", False),
        ("a-ocf-summary", "57,902,611", None, True),
    ],
    56: [
        ("a-ar", "32,884,739", None, True),
        ("a-contract-liab", "41,765,475", None, True),
        ("a-ocf-diff-reason", "主要系经营性应付项", "的增加所致", False),
    ],
    # —— 审计报告 ——
    153: [
        ("a-audit-opinion", "标准的无保留意见", None, True),
        ("a-kam-list", "暖通空调及消费电器收入确认", "商誉减值测试", False),
    ],
    155: [
        ("a-kam-goodwill", "22,364,486", None, False),
        ("a-kam-no-impair", "因此无需对商誉计提减值准备", None, False),
        ("a-kam-conclusion", "根据已执行的审计程序", "审计证据所支持", False),
    ],
    # —— 四张主表 ——
    159: [
        ("a-bs-notes-recv", "5,521,960", None, True),
        ("a-bs-ar", "32,884,739", None, True),
        ("a-bs-fin-assets", "13,330,008", None, True),
        ("a-bs-intangible", "18,457,736", None, True),
        ("a-bs-goodwill", "30,858,237", None, True),
        ("a-bs-total-assets", "486,038,184", None, True),
    ],
    160: [
        ("a-bs-ap", "72,530,465", None, True),
        ("a-bs-contract-liab", "41,765,475", None, True),
        ("a-bs-total-liab", "311,738,535", None, True),
        ("a-bs-equity-parent", "162,878,825", None, True),
        ("a-bs-total-equity", "174,299,649", None, True),
    ],
    161: [
        ("a-is-total-rev", "373,709,804", None, True),
        ("a-is-interest", "1,671,908", None, True),
        ("a-is-fee", "手续费及佣金收入", None, True),
        ("a-is-revenue", "372,037,280", None, True),
        ("a-is-rd", "14,583,311", None, True),
        ("a-is-total-profit", "40,277,163", None, True),
        ("a-is-net-profit", "33,745,352", None, True),
        ("a-is-minority", "25,417", None, True),
        ("a-is-parent-np", "33,719,935", None, True),
    ],
    163: [
        ("a-cf-cash-sales", "356,076,005", None, True),
        ("a-cf-ocf", "57,902,611", None, True),
    ],
    # —— 附注 ——
    186: [
        ("a-policy-dev-exp", "在资产负债表上列示为开发支出", "转为无形", False),
    ],
    211: [
        ("a-ar-gross", "34,367,460", None, True),
        ("a-ar-baddebt", "1,482,721", None, True),
        ("a-ar-aging-1y", "32,609,034", None, True),
        ("a-ar-no-overdue", "本集团无重大逾期应收账款", None, False),
    ],
    229: [
        ("a-gw-kuka", "22,364,486", None, True),
        ("a-gw-total-gross", "31,391,066", None, True),
        ("a-gw-impair", "532,829", None, True),
        ("a-gw-net", "30,858,237", None, True),
        ("a-gw-assumption", "管理层根据历史经验及对市场发展的预测", "税前折现率(主要为10.73%-14.92%)", False),
        ("a-gw-no-impair", "认为商誉无需进一步计提减值准备", None, False),
    ],
    232: [
        ("a-gw-impair-move", "商誉减值准备", "532,829", False),
    ],
    234: [
        ("a-contract-liab-note", "41,765,475", None, True),
        ("a-contract-liab-90", "包括在2022 年12 月31 日账面价值中的90%以上合同负债", "入营业收入", False),
    ],
    254: [
        ("a-recon-np", "33,745,352", None, True),
        ("a-recon-impair", "439,777", None, True),
        ("a-recon-credit", "198,624", None, True),
        ("a-recon-dep", "7,348,921", None, True),
        ("a-recon-disposal", "60,868", None, True),
        ("a-recon-fv", "226,492", None, True),
        ("a-recon-finance", "(3,134,637)", None, True),
        ("a-recon-invest", "(463,561)", None, True),
        ("a-recon-dta", "(1,865,724)", None, True),
        ("a-recon-dtl", "(65,601)", None, True),
        ("a-recon-inventory", "206,064", None, True),
        ("a-recon-ar", "(9,747,941)", None, True),
        ("a-recon-ap", "29,692,141", None, True),
        ("a-recon-share", "1,261,836", None, True),
        ("a-recon-net", "57,902,611", None, True),
    ],
}

SECTIONS = {
    10: "第二节 公司简介和主要财务指标 · 六、主要会计数据和财务指标",
    12: "第二节 公司简介和主要财务指标 · 九、非经常性损益项目及金额",
    51: "第四节 经营情况讨论与分析 · 二、主营业务分析 · 营业收入构成",
    52: "第四节 经营情况讨论与分析 · 分产品毛利率",
    55: "第四节 经营情况讨论与分析 · 研发投入 / 五、现金流",
    56: "第四节 经营情况讨论与分析 · 六、资产及负债状况分析",
    153: "第十节 财务报告 · 一、审计报告 · 审计意见与关键审计事项汇总",
    155: "第十节 财务报告 · 审计报告 · 三、关键审计事项（二）商誉减值测试",
    159: "第十节 财务报告 · 合并及公司资产负债表（资产）",
    160: "第十节 财务报告 · 合并及公司资产负债表（负债和股东权益）",
    161: "第十节 财务报告 · 合并及公司利润表",
    163: "第十节 财务报告 · 合并及公司现金流量表",
    186: "附注 二、主要会计政策 (17)(g) 研究与开发",
    211: "附注 四、合并财务报表项目附注 (4) 应收账款",
    212: "附注 四、合并财务报表项目附注 (4)(b) 应收账款坏账准备",
    229: "附注 四、合并财务报表项目附注 (21) 商誉",
    232: "附注 四、合并财务报表项目附注 (25) 资产减值及损失准备",
    234: "附注 四、合并财务报表项目附注 (30) 应付账款 / (31) 合同负债",
    245: "附注 四、合并财务报表项目附注 (48)(a) 主营业务收入与成本（分产品）",
    247: "附注 四、合并财务报表项目附注 (51) 销售费用 / (52) 管理费用",
    254: "附注 四、合并财务报表项目附注 (63)(h) 现金流量表补充资料",
}

# —— 阅读任务版新增锚点（证据层扩展）——
_MORE = {
    10: [
        ("a-kpi-rev", "372,037,280", None, True),
        ("a-kpi-np-parent", "33,719,935", None, True),
        ("a-kpi-np-deduct", "32,974,908", None, True),
        ("a-kpi-ocf", "57,902,611", None, True),
        ("a-kpi-eps", "4.93", None, True),
        ("a-kpi-roe", "22.23%", None, True),
        ("a-kpi-assets", "486,038,184", None, True),
        ("a-kpi-equity", "162,878,825", None, True),
    ],
    12: [
        ("a-nonrecur-total", "745,027", None, True),
        ("a-nonrecur-other", "1,345,521", None, True),
    ],
    161: [
        ("a-is-cost", "273,481,373", None, True),
        ("a-is-tax-surcharge", "1,816,502", None, True),
        ("a-is-selling", "34,880,875", None, True),
        ("a-is-admin", "13,476,908", None, True),
        ("a-is-finance", "3,261,656", None, True),
        ("a-is-other-income", "2,082,382", None, True),
        ("a-is-invest-income", "463,561", None, True),
        ("a-is-fv", "226,492", None, True),
        ("a-is-credit", "198,624", None, True),
        ("a-is-asset-impair", "439,777", None, True),
        ("a-is-disposal", "60,868", None, True),
        ("a-is-op-profit", "40,317,441", None, True),
        ("a-is-nonop-income", "453,397", None, True),
        ("a-is-nonop-expense", "493,675", None, True),
        ("a-is-income-tax", "6,531,811", None, True),
    ],
    163: [
        ("a-cf-buy-goods", "216,446,770", None, True),
    ],
    212: [
        ("a-ar-baddebt-single", "656,920", None, True),
        ("a-ar-baddebt-combined", "33,086,115", None, True),
    ],
    234: [
        ("a-ap-note", "72,530,465", None, True),
    ],
    245: [
        ("a-rev-segment", "161,110,843", None, True),
    ],
    247: [
        ("a-selling-note", "销售费用", None, True),
        ("a-admin-note", "管理费用", None, True),
    ],
}
for _p, _items in _MORE.items():
    ANCHORS.setdefault(_p, []).extend(_items)


def lines_of(page):
    out = []
    for b in page.get_text("dict")["blocks"]:
        if b.get("type") != 0:
            continue
        for l in b["lines"]:
            txt = "".join(s["text"] for s in l["spans"])
            if txt.strip():
                out.append({"text": txt, "bbox": l["bbox"]})
    return out


def norm_text(s):
    return re.sub(r"\s+", "", s)


def same_row(lines, i, tol=3.5):
    """收集与第 i 行垂直中心相近的所有文本行（同一表格行）。"""
    cy = (lines[i]["bbox"][1] + lines[i]["bbox"][3]) / 2
    out = []
    for l in lines:
        ly = (l["bbox"][1] + l["bbox"][3]) / 2
        if abs(ly - cy) <= tol:
            out.append(l["bbox"])
    return out


def find(page, start, end, row):
    ls = lines_of(page)
    ns = [norm_text(l["text"]) for l in ls]
    s = norm_text(start)
    idx = [i for i, t in enumerate(ns) if s in t]
    if not idx:
        return None
    i0 = idx[0]
    if end is None:
        return same_row(ls, i0) if row else [ls[i0]["bbox"]]
    e = norm_text(end)
    for j in range(i0, min(i0 + 16, len(ls))):
        if e in ns[j] or ns[j] in e:
            return [ls[k]["bbox"] for k in range(i0, j + 1)]
    return [ls[k]["bbox"] for k in range(i0, min(i0 + 4, len(ls)))]


def merge(rects):
    """把同一行/相邻行的多个矩形合并为一个包围盒，高亮更像一处标记而非碎块。"""
    if len(rects) < 2:
        return rects
    return [(min(b[0] for b in rects), min(b[1] for b in rects),
             max(b[2] for b in rects), max(b[3] for b in rects))]


def main():
    os.makedirs(OUT_IMG, exist_ok=True)
    doc = pymupdf.open(PDF)
    result = {"pages": {}, "anchors": {}, "missing": []}

    for pno in sorted(ANCHORS):
        page = doc[pno - 1]
        r = page.rect
        img_name = f"p{pno:03d}.png"
        out = os.path.join(OUT_IMG, img_name)
        if not os.path.exists(out):
            page.get_pixmap(dpi=DPI).save(out)

        printed = None
        for l in lines_of(page)[:4]:
            m = re.fullmatch(r"\s*(\d{1,3})\s*", l["text"])
            if m:
                printed = m.group(1)
                break
        result["pages"][str(pno)] = {
            "pdfPage": pno,
            "printedPage": printed or str(pno),
            "image": f"assets/pdf-pages/{img_name}",
            "section": SECTIONS.get(pno, ""),
            "landscape": r.width > r.height,
            "w": round(r.width, 1),
            "h": round(r.height, 1),
        }

        for aid, start, end, row in ANCHORS[pno]:
            rects = find(page, start, end, row)
            if not rects:
                result["missing"].append(aid)
                print("MISS", pno, aid, start)
                continue
            result["anchors"][aid] = {
                "id": aid,
                "pdfPage": pno,
                "rects": [
                    {
                        "x": round(b[0] / r.width, 5),
                        "y": round(b[1] / r.height, 5),
                        "w": round((b[2] - b[0]) / r.width, 5),
                        "h": round((b[3] - b[1]) / r.height, 5),
                    }
                    for b in merge(rects)
                ],
            }
            print("OK  ", pno, aid)

    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print("\npages:", len(result["pages"]), " anchors:", len(result["anchors"]),
          " missing:", result["missing"])


if __name__ == "__main__":
    main()
