"""由公司包自动生成板块二的三条阅读任务。

原则：只组织已解析出来的数据；需要的科目缺失时，整条任务标记为「证据不足」，
并列出缺哪几项，绝不补数字、不写引文。
"""

def F(pack, stmt, key):
    for r in pack["statements"].get(stmt, {}).get("rows", []):
        if r["key"] == key:
            return r
    return None


def v(pack, stmt, key, field="cur"):
    r = F(pack, stmt, key)
    return None if r is None else r.get(field)


def fig_id(stmt, key, field):
    return f"{stmt}.{key}.{field}"


def yi(x):
    return None if x is None else round(x / 100000, 2)


def pct(a, b):
    if a is None or b is None or b == 0:
        return None
    return a / b - 1


def build_figures(pack):
    figs = {}
    for stmt, d in pack["statements"].items():
        for r in d["rows"]:
            for field, label in (("cur", "本期"), ("prev", "上期")):
                if r.get(field) is None:
                    continue
                figs[fig_id(stmt, r["key"], field)] = {
                    "label": r["name"] + "（" + label + "）",
                    "value": r[field],
                    "unit": "千元",
                    "period": pack.get("periods", {}).get(field, label),
                    "scope": r.get("scope", "合并"),
                    "table": {"bs": "合并资产负债表", "is": "合并利润表", "cf": "合并现金流量表",
                              "cfs": "现金流量表补充资料", "kpi": "主要会计数据"}.get(stmt, stmt),
                    "anchor": r["anchor"],
                    "conf": r.get("conf"),
                }
    return figs


def need(pack, specs):
    """检查所需科目是否齐全，返回缺失清单。"""
    missing = []
    for stmt, key, name in specs:
        if v(pack, stmt, key) is None:
            missing.append(name)
    return missing


def mk_check(cid, title, formula, expr, vars_, stored, kind="percent", note="", reported=None):
    return {"id": cid, "title": title, "formula": formula, "expr": expr, "vars": vars_,
            "kind": kind, "stored": stored, "note": note, "reported": reported}


def blocked(cid, title, formula, inputs, note):
    return {"id": cid, "title": title, "formula": formula, "expr": "0", "vars": {},
            "kind": "blocked", "stored": None,
            "blockedInputs": [{"label": x, "status": "未解析 / 未披露"} for x in inputs],
            "note": note}


def base_task(pack, tid, order, question, sub, trigger, why, scope):
    return {"id": tid, "order": order, "question": question, "sub": sub, "trigger": trigger,
            "why": why, "scope": scope, "facts": [], "caliber": [], "checks": [],
            "layers": {"fact": [], "explained": [], "hypothesis": [], "causality": ""},
            "nextSteps": [], "output": {"confirmed": [], "explained": [], "unknown": []},
            "available": True, "missing": [], "generated": True}


def page_link(pack, stmt, key, prefix):
    r = F(pack, stmt, key)
    if not r:
        return None
    return {"text": f"{prefix}：{r['name']}（第 {r['printed'] or r['page']} 页）",
            "anchor": r["anchor"], "reason": f"PDF {r['page']} / 印刷 {r['printed']}"}


def build_tasks(pack):
    tasks = []
    company = pack["company"]["name"]
    year = pack.get("periods", {}).get("cur_year", "")
    prev_year = pack.get("periods", {}).get("prev_year", "")

    # ---------------- 任务一：利润增长来自哪里 ----------------
    t1 = base_task(pack, "T1", "01", "利润增长来自哪里？", "先把「利润」这个词拆开",
                   f"有人说：{company}利润增长了，说明经营状况改善。",
                   "同一句「利润增长」至少有三种口径：归母净利润、净利润、利润总额。"
                   "先把口径和增长率算清楚，再看增长来自毛利还是别的地方。",
                   f"合并口径 · {year} 年度与 {prev_year} 年度 · 人民币千元")
    spec1 = [("is", "rev", "营业收入"), ("is", "cost", "营业成本"),
             ("is", "selling", "销售费用"), ("is", "admin", "管理费用"), ("is", "rd", "研发费用")]
    t1["missing"] = need(pack, spec1)
    npm_key = "np_parent" if v(pack, "is", "np_parent") is not None else (
        "net_profit" if v(pack, "is", "net_profit") is not None else None)
    if npm_key is None:
        t1["missing"].append("净利润")
    t1["npKey"] = npm_key
    if t1["missing"]:
        t1["available"] = False
        return_early = True
    else:
        rev, cost = v(pack, "is", "rev"), v(pack, "is", "cost")
        rev0, cost0 = v(pack, "is", "rev", "prev"), v(pack, "is", "cost", "prev")
        npp, npp0 = v(pack, "is", npm_key), v(pack, "is", npm_key, "prev")
        for fid, label in (("rev", "营业收入"), ("cost", "营业成本"), (npm_key, "归母净利润" if npm_key == "np_parent" else "净利润"),
                           ("selling", "销售费用"), ("admin", "管理费用"), ("rd", "研发费用")):
            if v(pack, "is", fid) is not None:
                t1["facts"].append({"id": "F", "label": label,
                                    "fig": fig_id("is", fid, "cur"), "prev": fig_id("is", fid, "prev")})
        t1["caliber"] = [
            {"status": "ok", "text": "数据来自合并利润表，本期与上期同为合并口径、同一单位（已归一到人民币千元）。"},
            {"status": "warn", "text": "「归母净利润」与「净利润」口径不同，差额是少数股东损益，不能混用。"},
        ]
        if v(pack, "kpi", "kpi_np_deduct") is not None:
            t1["caliber"].append({"status": "ok", "text": "扣非净利润已从「主要会计数据」表中解析，可与归母净利润对照。"})
            t1["facts"].insert(3, {"id": "F", "label": "扣非归母净利润",
                                   "fig": fig_id("kpi", "kpi_np_deduct", "cur"),
                                   "prev": fig_id("kpi", "kpi_np_deduct", "prev")})
        else:
            t1["caliber"].append({"status": "warn",
                                  "text": "「扣除非经常性损益的净利润」不在三张表内，本次未解析到，相关判断只能看归母净利润。"})
        g1 = (rev - cost) if None not in (rev, cost) else None
        g0 = (rev0 - cost0) if None not in (rev0, cost0) else None
        f3 = sum(x for x in [v(pack, "is", "selling"), v(pack, "is", "admin"), v(pack, "is", "rd")] if x)
        f3_0 = sum(x for x in [v(pack, "is", "selling", "prev"), v(pack, "is", "admin", "prev"),
                               v(pack, "is", "rd", "prev")] if x)
        tp, tp0 = v(pack, "is", "total_profit"), v(pack, "is", "total_profit", "prev")
        t1["checks"].append(mk_check("T1-C1", "归母净利润增速" if npm_key == "np_parent" else "净利润增速", "（本期 − 上期）÷ 上期", "a / b - 1",
                                     {"a": fig_id("is", npm_key, "cur"),
                                      "b": fig_id("is", npm_key, "prev")}, pct(npp, npp0)))
        if g1 is not None and g0:
            t1["checks"].append(mk_check("T1-C2", "毛利额（本期）", "营业收入 − 营业成本",
                                         "rev - cost", {"rev": fig_id("is", "rev", "cur"),
                                                        "cost": fig_id("is", "cost", "cur")},
                                         g1, "amount", f"上期毛利 {yi(g0)} 亿元。"))
            t1["checks"].append(mk_check("T1-C3", "毛利率变动", "本期毛利率 − 上期毛利率",
                                         "(r1 - c1) / r1 - (r0 - c0) / r0",
                                         {"r1": fig_id("is", "rev", "cur"), "c1": fig_id("is", "cost", "cur"),
                                          "r0": fig_id("is", "rev", "prev"), "c0": fig_id("is", "cost", "prev")},
                                         (g1 / rev) - (g0 / rev0), "percentPoint",
                                         "毛利率是利润增速高于收入增速的关键。"))
        if f3 and f3_0:
            t1["checks"].append(mk_check("T1-C4", "三项费用增速（销售+管理+研发）",
                                         "（本期 − 上期）÷ 上期", "(s1 + a1 + d1) / (s0 + a0 + d0) - 1",
                                         {"s1": fig_id("is", "selling", "cur"), "a1": fig_id("is", "admin", "cur"),
                                          "d1": fig_id("is", "rd", "cur"), "s0": fig_id("is", "selling", "prev"),
                                          "a0": fig_id("is", "admin", "prev"), "d0": fig_id("is", "rd", "prev")},
                                         f3 / f3_0 - 1, "percent", "费用增速与收入增速的对比，决定利润弹性。"))
        if g1 is not None and g0 and f3 and f3_0 and tp and tp0 and (tp - tp0) != 0:
            share = ((g1 - g0) - (f3 - f3_0)) / (tp - tp0)
            t1["checks"].append(mk_check("T1-C5", "毛利增量 − 费用增量 占利润总额增量的比重",
                                         "（毛利增量 − 三项费用增量）÷ 利润总额增量",
                                         "((r1 - c1) - (r0 - c0) - ((s1 + a1 + d1) - (s0 + a0 + d0))) / (t1 - t0)",
                                         {"r1": fig_id("is", "rev", "cur"), "c1": fig_id("is", "cost", "cur"),
                                          "r0": fig_id("is", "rev", "prev"), "c0": fig_id("is", "cost", "prev"),
                                          "s1": fig_id("is", "selling", "cur"), "a1": fig_id("is", "admin", "cur"),
                                          "d1": fig_id("is", "rd", "cur"), "s0": fig_id("is", "selling", "prev"),
                                          "a0": fig_id("is", "admin", "prev"), "d0": fig_id("is", "rd", "prev"),
                                          "t1": fig_id("is", "total_profit", "cur"),
                                          "t0": fig_id("is", "total_profit", "prev")},
                                         share, "percent",
                                         "这一步回答「利润增量从哪来」：毛利贡献多少，费用吃掉多少。"))
        t1["layers"]["fact"] = [
            f"营业收入 {yi(rev)} 亿元，同比 {pct(rev, rev0):+.2%}；营业成本 {yi(cost)} 亿元。",
            f"{'归母净利润' if npm_key == 'np_parent' else '净利润'} {yi(npp)} 亿元，同比 {pct(npp, npp0):+.2%}。",
            f"毛利率 {(g1 / rev * 100):.2f}%，上年 {(g0 / rev0 * 100):.2f}%，变动 {((g1 / rev) - (g0 / rev0)) * 100:+.2f} 个百分点。",
        ]
        t1["layers"]["explained"] = [{
            "text": "未检索业务解释：本次只自动解析标准三表，年报「管理层讨论」中的文字说明尚未做原文检索，"
                    "因此不对毛利率变动给出来源性解释。",
            "anchor": None, "quote": None, "status": "undisclosed"}]
        t1["layers"]["hypothesis"] = [
            "「毛利率提升来自产品结构升级」——三张表不含分产品收入成本，无法验证。",
            "「费用增长快于收入说明在加大投入」——三张表看不出费用投向，无法验证。",
        ]
        t1["layers"]["causality"] = ("毛利变动与利润变动可以相加对上，这是加总层面的分解，不是因果证明。"
                                     "毛利率为什么变，需要分产品数据和年报解释，本次未解析。")
        ns = [page_link(pack, "is", "rev", "看营业收入的原行"),
              page_link(pack, "is", "cost", "看营业成本的原行"),
              page_link(pack, "is", npm_key, "看归母净利润的原行" if npm_key == "np_parent" else "看净利润的原行"),
              page_link(pack, "kpi", "kpi_np_deduct", "看扣非净利润（主要会计数据）")]
        t1["nextSteps"] = [x for x in ns if x]
        t1["output"] = {
            "confirmed": [f"营业收入 {yi(rev)} 亿元，同比 {pct(rev, rev0):+.2%}；{'归母净利润' if npm_key == 'np_parent' else '净利润'} {yi(npp)} 亿元，同比 {pct(npp, npp0):+.2%}。",
                          f"毛利率 {(g1 / rev * 100):.2f}%，变动 {((g1 / rev) - (g0 / rev0)) * 100:+.2f} 个百分点。"],
            "explained": ["本次未对年报文字做检索，因此没有可引用的公司解释。"],
            "unknown": ["毛利率变动的原因（产品结构 / 原材料 / 价格）——三张表无法拆分。",
                        "费用增速快于收入的原因——年报解释未纳入本次解析范围。"],
        }
    tasks.append(t1)

    # ---------------- 任务二：利润与经营现金流 ----------------
    t2 = base_task(pack, "T2", "02", "利润和经营现金流为什么不同步？", "同向增长，增速可能差很多",
                   "有人说：经营现金流增长得比利润快，说明回款质量大幅提升。",
                   "经营现金流把净利润逐项调节过来。差额来自折旧、应收、应付、存货——"
                   "看懂这张调节表，才知道现金流增长是「收得多」还是「付得少」。",
                   f"合并口径 · {year} 年度与 {prev_year} 年度 · 人民币千元")
    spec2 = [("is", "net_profit", "净利润"), ("cf", "ocf", "经营活动现金流净额"),
             ("cfs", "s_ap", "经营性应付项目的增加"), ("cfs", "s_ar", "经营性应收项目的减少"),
             ("cfs", "s_dep", "折旧与摊销")]
    t2["missing"] = need(pack, spec2)
    if t2["missing"]:
        t2["available"] = False
        t2["reason"] = ("现金流量表补充资料在本年报中没有解析齐全（缺 " + "、".join(t2["missing"]) +
                        "），无法拆解「利润与现金流为何不同步」。这条任务在这里停住，不生成结论。")
    else:
        npf, npf0 = v(pack, "is", "net_profit"), v(pack, "is", "net_profit", "prev")
        ocf, ocf0 = v(pack, "cf", "ocf"), v(pack, "cf", "ocf", "prev")
        for fid, label in (("np", "净利润"), ("ocf", "经营活动现金流量净额")):
            pass
        t2["facts"] = [
            {"id": "F", "label": "净利润", "fig": fig_id("is", "net_profit", "cur"),
             "prev": fig_id("is", "net_profit", "prev")},
            {"id": "F", "label": "经营活动现金流量净额", "fig": fig_id("cf", "ocf", "cur"),
             "prev": fig_id("cf", "ocf", "prev")},
            {"id": "F", "label": "折旧与摊销（补充资料）", "fig": fig_id("cfs", "s_dep", "cur"),
             "prev": fig_id("cfs", "s_dep", "prev")},
            {"id": "F", "label": "经营性应收项目的减少", "fig": fig_id("cfs", "s_ar", "cur"),
             "prev": fig_id("cfs", "s_ar", "prev")},
            {"id": "F", "label": "经营性应付项目的增加", "fig": fig_id("cfs", "s_ap", "cur"),
             "prev": fig_id("cfs", "s_ap", "prev")},
        ]
        t2["caliber"] = [
            {"status": "ok", "text": "净利润与经营现金流同为合并口径、同一会计期间。"},
            {"status": "warn", "text": "补充资料里的调整项符号方向相反（减少为负、增加为正），已按原表符号入账，不能只比绝对值。"},
        ]
        t2["checks"] = [
            mk_check("T2-C1", "净利润增速", "（本期 − 上期）÷ 上期", "a / b - 1",
                     {"a": fig_id("is", "net_profit", "cur"), "b": fig_id("is", "net_profit", "prev")},
                     pct(npf, npf0)),
            mk_check("T2-C2", "经营现金流增速", "（本期 − 上期）÷ 上期", "a / b - 1",
                     {"a": fig_id("cf", "ocf", "cur"), "b": fig_id("cf", "ocf", "prev")}, pct(ocf, ocf0)),
            mk_check("T2-C3", "两个增速的差", "现金流增速 − 净利润增速",
                     "o1 / o0 - n1 / n0",
                     {"o1": fig_id("cf", "ocf", "cur"), "o0": fig_id("cf", "ocf", "prev"),
                      "n1": fig_id("is", "net_profit", "cur"), "n0": fig_id("is", "net_profit", "prev")},
                     (ocf / ocf0) - (npf / npf0), "percentPoint", "差额必须在调节表里找到来源。"),
            mk_check("T2-C4", "经营现金流 / 净利润", "经营活动现金流量净额 ÷ 净利润",
                     "o / n", {"o": fig_id("cf", "ocf", "cur"), "n": fig_id("is", "net_profit", "cur")},
                     ocf / npf, "times", "大于 1 说明当期利润基本收到了现金。"),
        ]
        ap, ar = v(pack, "cfs", "s_ap"), v(pack, "cfs", "s_ar")
        if ap is not None:
            t2["checks"].append(mk_check("T2-C5", "经营性应付项目对现金流的贡献", "经营性应付项目的增加 ÷ 经营现金流净额",
                                         "ap / ocf", {"ap": fig_id("cfs", "s_ap", "cur"),
                                                      "ocf": fig_id("cf", "ocf", "cur")},
                                         ap / ocf, "percent", "这部分现金来自「晚付/多欠供应商的钱」，不是回款。"))
        if ar is not None:
            t2["checks"].append(mk_check("T2-C6", "经营性应收项目对现金流的拖累", "经营性应收项目的减少 ÷ 经营现金流净额",
                                         "ar / ocf", {"ar": fig_id("cfs", "s_ar", "cur"),
                                                      "ocf": fig_id("cf", "ocf", "cur")},
                                         ar / ocf, "percent", "负数表示应收净增加、占用现金。"))
        dep = v(pack, "cfs", "s_dep")
        if dep:
            t2["checks"].append(mk_check("T2-C7", "折旧摊销 / 净利润", "折旧与摊销 ÷ 净利润",
                                         "d / n", {"d": fig_id("cfs", "s_dep", "cur"),
                                                   "n": fig_id("is", "net_profit", "cur")},
                                         dep / npf, "percent", "不涉及现金的费用，会把经营现金流抬高。"))
        t2["layers"]["fact"] = [
            f"净利润 {yi(npf)} 亿元，同比 {pct(npf, npf0):+.2%}；经营活动现金流量净额 {yi(ocf)} 亿元，同比 {pct(ocf, ocf0):+.2%}。",
            f"两者增速相差 {((ocf / ocf0) - (npf / npf0)) * 100:+.2f} 个百分点。",
            f"经营性应付项目的增加 {yi(ap)} 亿元；经营性应收项目的减少 {yi(ar)} 亿元；折旧与摊销 {yi(dep)} 亿元。",
        ]
        t2["layers"]["explained"] = [{
            "text": "现金流量表补充资料本身披露了 14 项调节关系，可逐项加总复算到主表——这是年报原文，不是推断。",
            "anchor": F(pack, "cfs", "s_ocf")["anchor"] if F(pack, "cfs", "s_ocf") else None,
            "quote": None, "status": "disclosed"}]
        t2["layers"]["hypothesis"] = [
            "「现金流增长说明回款变好」——要看经营性应收项目是正是负；若应收仍在净增加，这个推断不成立。",
            "「应付项目增加是规模扩张的自然结果」——三张表看不出账期政策，无法确认。",
        ]
        t2["layers"]["causality"] = ("调节表把净利润和经营现金流的差额逐项拆开了，这是会计恒等式的分解；"
                                     "但「为什么应付会多」属于经营决策，表里没有答案。")
        t2["nextSteps"] = [x for x in [
            page_link(pack, "cfs", "s_ap", "看经营性应付项目的原行"),
            page_link(pack, "cfs", "s_ar", "看经营性应收项目的原行"),
            page_link(pack, "cf", "ocf", "看主表经营现金流净额"),
            page_link(pack, "is", "net_profit", "看净利润原行")] if x]
        t2["output"] = {
            "confirmed": [f"净利润 {yi(npf)} 亿元、{pct(npf, npf0):+.2%}；经营现金流 {yi(ocf)} 亿元、{pct(ocf, ocf0):+.2%}。",
                          f"经营现金流中，经营性应付项目贡献 {yi(ap)} 亿元，经营性应收项目 {yi(ar)} 亿元。"],
            "explained": ["补充资料的调节关系是年报原文，可逐项复算。"],
            "unknown": ["应付项目增加的成因（账期 / 规模 / 结算方式）——年报未在表内披露。",
                        "现金流改善的可持续性——单年数据无法判断。"],
        }
    tasks.append(t2)

    # ---------------- 任务三：应收账款 ----------------
    t3 = base_task(pack, "T3", "03", "应收账款增长意味着什么？", "增速快，不等于质量差",
                   "有人说：应收账款增长比收入快，说明收入是靠赊销堆出来的。",
                   "应收账款要看四件事：增速、占比、账龄、坏账。三张表只给前两件，"
                   "账龄和坏账在附注里——没解析到的部分，这里如实标出来。",
                   f"合并口径 · 期末与期初 · 人民币千元")
    spec3 = [("bs", "ar", "应收账款"), ("is", "rev", "营业收入")]
    t3["missing"] = need(pack, spec3)
    if t3["missing"]:
        t3["available"] = False
        t3["reason"] = "缺 " + "、".join(t3["missing"]) + "，无法建立应收账款与收入的对照。"
    else:
        ar, ar0 = v(pack, "bs", "ar"), v(pack, "bs", "ar", "prev")
        rev, rev0 = v(pack, "is", "rev"), v(pack, "is", "rev", "prev")
        t3["facts"] = [
            {"id": "F", "label": "应收账款", "fig": fig_id("bs", "ar", "cur"), "prev": fig_id("bs", "ar", "prev")},
            {"id": "F", "label": "营业收入", "fig": fig_id("is", "rev", "cur"), "prev": fig_id("is", "rev", "prev")},
        ]
        if v(pack, "bs", "notes") is not None:
            t3["facts"].append({"id": "F", "label": "应收票据", "fig": fig_id("bs", "notes", "cur"),
                                "prev": fig_id("bs", "notes", "prev")})
        if v(pack, "bs", "fin_recv") is not None:
            t3["facts"].append({"id": "F", "label": "应收款项融资", "fig": fig_id("bs", "fin_recv", "cur"),
                                "prev": fig_id("bs", "fin_recv", "prev")})
        if v(pack, "bs", "contract_liab") is not None:
            t3["facts"].append({"id": "F", "label": "合同负债", "fig": fig_id("bs", "contract_liab", "cur"),
                                "prev": fig_id("bs", "contract_liab", "prev")})
        t3["caliber"] = [
            {"status": "ok", "text": "应收账款与营业收入同为合并口径；一个是时点数，一个是期间数，比率偏粗糙但可比。"},
            {"status": "warn", "text": "只看「应收账款」会高估变化：应收票据与应收款项融资的增减方向可能相反。"},
            {"status": "warn", "text": "账龄结构与坏账准备在附注里，本次解析只覆盖三张表，因此无法判断质量是否恶化。"},
        ]
        t3["checks"] = [
            mk_check("T3-C1", "应收账款增速", "（期末 − 期初）÷ 期初", "a / b - 1",
                     {"a": fig_id("bs", "ar", "cur"), "b": fig_id("bs", "ar", "prev")}, pct(ar, ar0)),
            mk_check("T3-C2", "营业收入增速", "（本期 − 上期）÷ 上期", "a / b - 1",
                     {"a": fig_id("is", "rev", "cur"), "b": fig_id("is", "rev", "prev")}, pct(rev, rev0)),
            mk_check("T3-C3", "应收账款 / 营业收入（本期）", "应收账款 ÷ 营业收入", "ar / rev",
                     {"ar": fig_id("bs", "ar", "cur"), "rev": fig_id("is", "rev", "cur")}, ar / rev, "percent"),
            mk_check("T3-C4", "应收 / 收入 的变动", "本期比率 − 上期比率", "a1 / r1 - a0 / r0",
                     {"a1": fig_id("bs", "ar", "cur"), "r1": fig_id("is", "rev", "cur"),
                      "a0": fig_id("bs", "ar", "prev"), "r0": fig_id("is", "rev", "prev")},
                     (ar / rev) - (ar0 / rev0), "percentPoint"),
        ]
        n, f2 = v(pack, "bs", "notes"), v(pack, "bs", "fin_recv")
        if n is not None and f2 is not None:
            n0, f20 = v(pack, "bs", "notes", "prev"), v(pack, "bs", "fin_recv", "prev")
            if None not in (n0, f20):
                t3["checks"].append(mk_check("T3-C5", "应收三项合计增速",
                                             "（票据 + 应收 + 应收款项融资）的同比变动",
                                             "(a1 + n1 + f1) / (a0 + n0 + f0) - 1",
                                             {"a1": fig_id("bs", "ar", "cur"), "n1": fig_id("bs", "notes", "cur"),
                                              "f1": fig_id("bs", "fin_recv", "cur"), "a0": fig_id("bs", "ar", "prev"),
                                              "n0": fig_id("bs", "notes", "prev"), "f0": fig_id("bs", "fin_recv", "prev")},
                                             (ar + n + f2) / (ar0 + n0 + f20) - 1, "percent",
                                             "口径一换，结论强度就变了。"))
        t3["checks"].append(blocked("T3-C6", "应收账款账龄（1 年以内占比）",
                                    "1 年以内应收账款 ÷ 应收账款余额",
                                    ["应收账款账龄表（附注）", "坏账准备计提比例（附注）"],
                                    "本条只能给出「余额在增长」这个事实，账龄与坏账未解析，无法判断质量是否恶化。"))
        t3["layers"]["fact"] = [
            f"应收账款 {yi(ar)} 亿元，同比 {pct(ar, ar0):+.2%}；营业收入 {yi(rev)} 亿元，同比 {pct(rev, rev0):+.2%}。",
            f"应收账款 / 营业收入 {(ar / rev * 100):.2f}%，上年 {(ar0 / rev0 * 100):.2f}%，变动 {((ar / rev) - (ar0 / rev0)) * 100:+.2f} 个百分点。",
        ]
        t3["layers"]["explained"] = [{
            "text": "年报是否解释了应收账款增长的原因，需要读附注与「资产构成重大变动」表；本次未做文字检索，"
                    "因此不作解释性引用。",
            "anchor": F(pack, "bs", "ar")["anchor"] if F(pack, "bs", "ar") else None,
            "quote": None, "status": "undisclosed"}]
        t3["layers"]["hypothesis"] = [
            "「应收增速高于收入，说明靠赊销堆收入」——方向一致，但缺账龄与坏账证据，不能成立也不能排除。",
            "「增长来自并购并表或季节性」——三张表看不出，无法验证。",
        ]
        t3["layers"]["causality"] = ("应收账款增长与收入增长同时出现，可能同源于业务扩张。"
                                     "把「同时」读成「因为」，就跳过了账龄、坏账这两道检查——而它们本次没解析到。")
        t3["nextSteps"] = [x for x in [
            page_link(pack, "bs", "ar", "看应收账款的原行"),
            page_link(pack, "bs", "notes", "看应收票据的原行"),
            page_link(pack, "bs", "fin_recv", "看应收款项融资的原行"),
            page_link(pack, "bs", "contract_liab", "看合同负债的原行")] if x]
        t3["output"] = {
            "confirmed": [f"应收账款 {yi(ar)} 亿元、{pct(ar, ar0):+.2%}，营业收入 {yi(rev)} 亿元、{pct(rev, rev0):+.2%}。",
                          f"应收 / 收入比 {(ar / rev * 100):.2f}%，变动 {((ar / rev) - (ar0 / rev0)) * 100:+.2f} 个百分点。"],
            "explained": ["应收账款增长的原因，年报是否解释需读附注；本次未检索，不作引用。"],
            "unknown": ["账龄是否拉长、坏账计提是否变化——附注未解析。",
                        "因此既不能说「收入靠赊销」，也不能排除。"],
        }
    tasks.append(t3)
    return tasks
