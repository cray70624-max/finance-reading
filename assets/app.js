/* ============================================================
   财报证据阅读器 2.1
   解析台（上传 → 标准三表）+ 阅读任务（四步证据链）
   ============================================================ */
(function () {
  "use strict";

  const S = {
    view: "parse",
    mode: "",
    approx: false,
    boundaryApprox: false,
    cards: [],
    read: { taskId: null, step: 1, initChoice: null, finalChoice: null },
    claimResult: null,
    samples: [],
    uploaded: 0,
    uploadLimit: 5,
    pack: null,
    stmt: "bs",
    pdf: { anchor: null, page: null, width: null },
    detail: null,
    detailCtx: null,
    rtab: "detail",
    verify: { choice: null, visited: {}, submitted: false, showModel: false },
    job: null,
    cmp: { ids: [], packs: {}, mode: "cur" }
  };

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const nf = new Intl.NumberFormat("en-US");
  /* 审计报表排法：千分位、负数加括号、零不显示符号 */
  const fmtQian = (v) => {
    const n = Math.round(v);
    const s = nf.format(Math.abs(n));
    return n < 0 ? "(" + s + ")" : s;
  };
  const fmtYi = (v) => {
    const x = v / 100000;
    const s = Math.abs(x).toFixed(2);
    return x < 0 && Math.abs(x) >= 0.005 ? "(" + s + ")" : s;
  };

  const figs = () => (S.pack && S.pack.figures) || {};
  const anchors = () => (S.pack && S.pack.anchors) || {};

  function anchorPage(aid) { const a = anchors()[aid]; return a ? a.page : null; }
  function printedOf(aid) { const a = anchors()[aid]; return a ? (a.printed || a.page) : ""; }
  function pageInfo(pno) { return S.pack && S.pack.pages ? S.pack.pages[String(pno)] : null; }

  function fmtCalc(v, kind) {
    if (v == null || !isFinite(v)) return "—";
    switch (kind) {
      case "percent": return (v * 100).toFixed(2) + "%";
      case "percentPoint": return (v >= 0 ? "+" : "") + (v * 100).toFixed(2) + " 个百分点";
      case "times": return v.toFixed(2) + " 倍";
      case "amount": return fmtQian(v) + " 千元";
      case "count": return v + " 个";
      default: return String(v);
    }
  }
  function fmtShort(v, kind) {
    if (v == null || !isFinite(v)) return "—";
    switch (kind) {
      case "percent": return (v * 100).toFixed(2) + "%";
      case "percentPoint": return (v >= 0 ? "+" : "") + (v * 100).toFixed(2) + "pp";
      case "times": return v.toFixed(2) + "×";
      case "amount": return fmtYi(v) + " 亿";
      case "count": return v + " 个";
      default: return String(v);
    }
  }
  function fmtFigure(f) {
    if (!f) return "—";
    if (f.unit === "%") return f.value.toFixed(2) + "%";
    if (f.unit === "元/股") return f.value.toFixed(2);
    return fmtQian(f.value);
  }

  /* ============================================================ 指标注册表
     纪律：每个指标绑定一个明确字段，不做静默替换。
     「营业收入」与「营业总收入」是两个字段；「归母净利润」与「净利润」是两个字段。
     缺字段时返回 null，并在页面上写明缺什么；用户点指标可看到「怎么算」与「取了哪一行」。 */
  const METRIC_DEFS = {
    "is.rev": { label: "营业收入", field: "合并利润表「营业收入」行", note: "不含利息收入与手续费及佣金收入；与「营业总收入」不是同一个数" },
    "is.rev_total": { label: "营业总收入", field: "合并利润表「营业总收入」行", note: "= 营业收入 + 利息收入 + 手续费及佣金收入" },
    "is.np_parent": { label: "归母净利润", field: "合并利润表「归属于母公司股东的净利润」行", note: "扣除少数股东损益后的净利润" },
    "is.net_profit": { label: "净利润", field: "合并利润表「净利润」行", note: "合并口径，含少数股东损益；不能当作归母净利润" },
    "is.total_profit": { label: "利润总额", field: "合并利润表「利润总额」行" },
    "is.op_profit": { label: "营业利润", field: "合并利润表「营业利润」行" },
    "is.cost": { label: "营业成本", field: "合并利润表「营业成本」行" },
    "is.selling": { label: "销售费用", field: "合并利润表「销售费用」行" },
    "is.admin": { label: "管理费用", field: "合并利润表「管理费用」行" },
    "is.rd": { label: "研发费用", field: "合并利润表「研发费用」行" },
    "is.minority_pl": { label: "少数股东损益", field: "合并利润表「少数股东损益」行" },
    "bs.ar": { label: "应收账款", field: "合并资产负债表「应收账款」行" },
    "bs.notes": { label: "应收票据", field: "合并资产负债表「应收票据」行" },
    "bs.fin_recv": { label: "应收款项融资", field: "合并资产负债表「应收款项融资」行" },
    "bs.inventory": { label: "存货", field: "合并资产负债表「存货」行" },
    "bs.ap": { label: "应付账款", field: "合并资产负债表「应付账款」行" },
    "bs.assets_total": { label: "资产总计", field: "合并资产负债表「资产总计」行" },
    "bs.liab_total": { label: "负债合计", field: "合并资产负债表「负债合计」行" },
    "bs.equity_parent": { label: "归母股东权益", field: "合并资产负债表「归属于母公司股东权益合计」行" },
    "bs.equity_total": { label: "股东权益合计", field: "合并资产负债表「股东权益合计」行" },
    "bs.contract_liab": { label: "合同负债", field: "合并资产负债表「合同负债」行" },
    "cf.ocf": { label: "经营活动现金流量净额", field: "合并现金流量表「经营活动产生的现金流量净额」行" },
    "cf.cash_sales": { label: "销售商品、提供劳务收到的现金", field: "合并现金流量表对应行" },
    "cf.capex": { label: "购建长期资产支付的现金", field: "合并现金流量表对应行" }
  };
  function mdef(id) { return METRIC_DEFS[id] || { label: id, field: id }; }
  function mrow(pack, id) { const p = id.split("."); return srow(pack, p[0], p[1]); }
  function mval(pack, id, ph) {
    const r = mrow(pack, id);
    if (!r) return null;
    const v = r[ph || "cur"];
    return (v == null || !isFinite(v)) ? null : v;
  }
  function mgrowth(pack, id) {
    const c = mval(pack, id), p = mval(pack, id, "prev");
    return (c == null || p == null || p === 0) ? null : c / p - 1;
  }
  function metricChip(pack, id, extra) {
    const r = mrow(pack, id), d = mdef(id);
    const c = mval(pack, id), p = mval(pack, id, "prev");
    const g = mgrowth(pack, id);
    const txt = c == null
      ? d.label + "：未解析到"
      : d.label + " " + fmtQian(c) + (g == null ? "" : "（同比 " + (g >= 0 ? "+" : "(") + (Math.abs(g) * 100).toFixed(2) + (g >= 0 ? "%" : "%)") + "）");
    return '<button class="m-chip' + (c == null ? " miss" : "") + '" data-metric="' + esc(id) + '" title="点看怎么算、取了哪一行">'
      + esc(txt) + (extra ? "<em>" + esc(extra) + "</em>" : "") + "</button>";
  }
  function metricRowHTML(pack, id) {
    const d = mdef(id), r = mrow(pack, id);
    const c = mval(pack, id), p = mval(pack, id, "prev");
    let h = '<div class="mx-field"><div class="mx-ft"><b>' + esc(d.label) + "</b>"
      + '<span>' + esc(STATEMENT_NAME[id.split(".")[0]] || "") + "</span></div>";
    if (!r) {
      h += '<div class="mx-miss">本报告未解析到这一行；不会用其他字段静默替代。</div></div>';
      return h;
    }
    h += '<table class="mx-tbl"><tbody>'
      + "<tr><td>原文行名</td><td>" + esc(r.name) + (r.raw && r.raw !== r.name ? "（" + esc(r.raw) + "）" : "") + "</td></tr>"
      + "<tr><td>本期</td><td class=\"num\">" + (c == null ? "—" : fmtQian(c) + " 千元") + "</td></tr>"
      + "<tr><td>上期</td><td class=\"num\">" + (p == null ? "—" : fmtQian(p) + " 千元") + "</td></tr>"
      + "<tr><td>页码</td><td>PDF 第 " + esc(r.page) + " 页 / 印刷第 " + esc(r.printed || r.page) + " 页</td></tr>"
      + "</tbody></table>";
    if (r.anchor) h += '<button class="btn tiny" data-anchor="' + esc(r.anchor) + '">看原文这一行</button>';
    if (c == null || p == null) h += '<div class="mx-warn">本期或上期缺数字，涉及该字段的比率与增速无法计算。</div>';
    if (d.note) h += '<div class="mx-note">口径：' + esc(d.note) + "</div>";
    return h + "</div>";
  }
  function metricExplainHTML(pack, id, formula, id2) {
    let h = '<div class="mx">';
    if (formula) h += '<div class="mx-k">怎么算</div><div class="mx-f">' + esc(formula) + "</div>";
    h += '<div class="mx-k">取了哪一行</div>' + metricRowHTML(pack, id);
    if (id2) h += metricRowHTML(pack, id2);
    h += "</div>";
    return h;
  }
  function openMetric(id, formula, id2) {
    const pack = viewPack() || S.pack;
    if (!pack) return;
    $("#metricTitle").textContent = mdef(id).label + " · 怎么算、取了哪一行";
    $("#metricBody").innerHTML = metricExplainHTML(pack, id, formula, id2);
    $("#metricModal").classList.add("on");
  }

  /* ============================================================ 外壳 */
  function renderShell() {
    $$(".vs").forEach(function (b) { b.classList.toggle("active", b.getAttribute("data-view") === S.view); });
    const landing = S.view === "parse" && !S.pack;
    document.body.classList.toggle("landing", landing);
    document.body.classList.toggle("view-finance", S.view === "finance");
    const p = S.pack;
    const multi = S.view === "parse" && S.cmp.ids.length >= 2 ? cmpPacks() : [];
    $("#reportPill").innerHTML = multi.length >= 2
      ? "<b>" + multi.map(function (x) { return esc(cmpName(x)); }).join(" · ") + "</b>"
        + '<span class="pill-sep">·</span><span>并排三表</span>'
      : p
        ? "<b>" + esc(p.company.short || p.company.name) + "</b><span class=\"pill-sep\">·</span><span>"
          + esc(p.report.title) + "</span><span class=\"pill-sep\">·</span><span class=\"pill-code\">"
          + esc(p.company.code || "—") + "</span>"
        : "<span style=\"color:var(--ink-4)\">尚未选择公司包</span>";
    $("#taskbar").style.display = S.view === "parse" ? "" : "none";
  }

  /* ============================================================ 左栏 */
  function renderLeft() {
    return renderLeftParse();
  }

  function renderLeftParse() {
    const n = S.cmp.ids.length;
    let h = '<div class="rail-head"><span class="rail-kicker">公司包 · 可多选</span>'
      + '<span class="rail-count">已选 ' + n + " / 5</span></div>"
      + '<div class="pack-list">';
    S.samples.forEach(function (s) {
      const on = S.cmp.ids.indexOf(s.id) >= 0;
      const primary = S.pack && S.pack.id === s.id;
      const up = s.source === "upload";
      const note = String(s.note || "").replace(/\s*·\s*\d+\s*列.*$/, "").replace(/\s*·\s*报表跨.*$/, "");
      h += '<div class="pcard-wrap">'
        + '<button class="pcard cmp-pick' + (on ? " picked" : "") + (primary && on ? " primary" : "")
        + (up ? " uploaded" : "") + '" data-pack="' + esc(s.id) + '">'
        + '<div class="pcard-top"><span class="pcheck">' + (on ? "✓" : "") + "</span>"
        + '<span class="pcard-name">' + esc(s.short) + "</span></div>"
        + '<div class="pcard-code">' + esc(s.code) + '</div>'
        + '<div class="pcard-note">' + esc(note) + '</div>'
        + '<div class="pcard-foot"><span>' + (s.ready ? s.rows + " 行" : "未解析") + "</span>"
        + "</div></button>"
        + '<button class="pdel" data-delpack="' + esc(s.id) + '" title="删除「' + esc(s.short) + '」公司包">✕</button>'
        + '</div>';
    });
    h += '</div>';
    const loaded = Math.min(S.samples.length, S.uploadLimit);
    h += '<button class="up-cta" id="btnUpload"><span class="up-cta-t">＋ 上传一份年报</span>'
      + '<span class="up-cta-s">现场解析 · 文本型 PDF · 已上传 ' + loaded + "/" + S.uploadLimit + '</span></button>';

    $("#leftRail").innerHTML = h;
  }

  /* ============================================================ 任务条 */
  function renderTabs() {
    if (S.view !== "parse" || !S.pack) { $("#taskTabs").innerHTML = ""; return; }
    const n = S.cmp.ids.length;
    let h = '<button class="tab active" data-mode="">'
      + '<span class="tab-no">▤</span><span>' + (n >= 2 ? "并排三表" : "标准三表") + "</span></button>";
    $("#taskTabs").innerHTML = h;
    $("#taskbarHint").textContent = n >= 2
      ? "已选 " + n + " 家 · 同一科目行，每家一列"
      : "已选 " + n + " 家 · 再选一家即并排对比";
  }

  /* ============================================================ 中栏：财务数据分析 */
  function srow(pack, stmt, key) {
    const s = pack.statements && pack.statements[stmt];
    if (!s) return null;
    return s.rows.find(function (r) { return r.key === key; }) || null;
  }
  function sv(pack, stmt, key, ph) {
    const r = srow(pack, stmt, key);
    return r && r[ph || "cur"] != null ? r[ph || "cur"] : null;
  }
  function firstOf(pack, stmt, keys, ph) {
    for (let i = 0; i < keys.length; i++) {
      const v = sv(pack, stmt, keys[i], ph);
      if (v != null) return v;
    }
    return null;
  }
  const pct = (x) => (x == null || !isFinite(x) ? "—" : (x * 100).toFixed(2) + "%");
  const pp = (x) => (x == null || !isFinite(x) ? "—"
    : x < 0 ? "(" + (Math.abs(x) * 100).toFixed(2) + "pp)" : "+" + (x * 100).toFixed(2) + "pp");

  /* 杜邦分解：营业收入（is.rev）与归母净利润（is.np_parent）/ 期末归母权益（bs.equity_parent）成对取数。
     缺归母字段时只在明确标注「替代口径」的前提下回退，绝不继续挂「归母」标签。 */
  function dupont(pack) {
    const g = function (ph) {
      const rev = mval(pack, "is.rev", ph);
      const npp = mval(pack, "is.np_parent", ph);
      const npt = mval(pack, "is.net_profit", ph);
      const ast = mval(pack, "bs.assets_total", ph);
      const eqp = mval(pack, "bs.equity_parent", ph);
      const eqt = mval(pack, "bs.equity_total", ph);
      const missing = [];
      let np = npp, npKey = "is.np_parent", npLabel = "归母净利润";
      if (np == null && npt != null) {
        np = npt; npKey = "is.net_profit"; npLabel = "净利润";
      }
      let eq = eqp, eqKey = "bs.equity_parent", eqLabel = "期末归母权益";
      if (eq == null && eqt != null) {
        eq = eqt; eqKey = "bs.equity_total"; eqLabel = "期末股东权益合计";
      }
      if (rev == null) missing.push("营业收入");
      if (np == null) missing.push("归母净利润/净利润");
      if (ast == null) missing.push("资产总计");
      if (eq == null) missing.push("归母权益/股东权益合计");
      if (missing.length) return { missing: true, missingFields: missing, ph: ph, rev: rev, np: np, ast: ast, eq: eq };
      const substituted = npKey !== "is.np_parent" || eqKey !== "bs.equity_parent";
      const notes = [];
      if (npKey !== "is.np_parent") notes.push("缺归母净利润：以合并净利润替代（非归母口径）");
      if (eqKey !== "bs.equity_parent") notes.push("缺归母权益：以股东权益合计替代（非归母口径）");
      return {
        rev: rev, np: np, npKey: npKey, npLabel: npLabel, ast: ast,
        eq: eq, eqKey: eqKey, eqLabel: eqLabel,
        roe: np / eq, m: np / rev, t: rev / ast, l: ast / eq, ph: ph,
        substituted: substituted, notes: notes,
        caliber: substituted ? "mixed" : "parent",
        roeLabel: substituted
          ? "期末权益口径 ROE（" + npLabel + " / " + eqLabel + "，非归母替代口径）"
          : "期末权益口径 ROE（归母净利润 / 期末归母权益）"
      };
    };
    return { cur: g("cur"), prev: g("prev") };
  }
  function dupontMissingText(d) {
    return "缺 " + ((d && d.missingFields) || []).join("、") + "，无法做杜邦分解；不会用其他字段静默替代。";
  }

  /* ============================================================ 桑基图 */
  const SK_FILL = { src: "#1d1d1f", cost: "#b0b0b5", tax: "#8e8e93", profit: "#0071e3",
                    sub: "#c7c7cc", other: "#d2d2d7" };

  function skRibbon(x0, y0, x1, y1, t) {
    const mx = (x0 + x1) / 2;
    const n = function (v) { return v.toFixed(1); };
    return "M" + x0 + " " + n(y0) + " C" + mx + " " + n(y0) + " " + mx + " " + n(y1) + " " + x1 + " " + n(y1)
      + " L" + x1 + " " + n(y1 + t) + " C" + mx + " " + n(y1 + t) + " " + mx + " " + n(y0 + t) + " " + x0 + " " + n(y0 + t) + " Z";
  }

  /* nodes: [{id,label,v,cls,col}]，links: [{from,to,v,cls,op}] */
  function sankeySVG(nodes, links, opt) {
    opt = opt || {};
    const W = 880, H = opt.h || 300;
    const padT = 16, padB = 12, NW = 7, gap = 9, minH = 2;
    const byCol = {};
    nodes.forEach(function (n) { (byCol[n.col] = byCol[n.col] || []).push(n); });
    const cols = Object.keys(byCol).map(Number).sort(function (a, b) { return a - b; });
    const maxNodes = Math.max.apply(null, cols.map(function (c) { return byCol[c].length; }));
    const totals = {};
    cols.forEach(function (c) {
      totals[c] = byCol[c].reduce(function (s, n) { return s + n.v; }, 0);
    });
    const maxTotal = Math.max.apply(null, cols.map(function (c) { return totals[c]; })) || 1;
    const even = !!opt.evenLast;
    const scale = (H - padT - padB - gap * (maxNodes - 1)) / maxTotal;
    const base = opt.base || maxTotal;
    const X0 = 104, X1 = W - 176;
    const pos = {};
    cols.forEach(function (c, ci) {
      const x = cols.length === 1 ? X0 : X0 + ci * (X1 - X0) / (cols.length - 1);
      const last = ci === cols.length - 1;
      /* 最后一列改成等距槽位：条带厚度仍按金额，位置固定以保证标签可读 */
      if (even && last) {
        const slot = (H - padT - padB) / byCol[c].length;
        byCol[c].forEach(function (n, i) {
          n.h = Math.max(minH, n.v * scale);
          n.x = x; n.y = padT + slot * i + (slot - n.h) / 2; n.w = NW;
          n.ly = padT + slot * i + slot / 2 + 4;
          pos[n.id] = n;
        });
        return;
      }
      let y = padT;
      byCol[c].forEach(function (n) {
        n.h = Math.max(minH, n.v * scale);
        n.x = x; n.y = y; n.w = NW;
        y += n.h + gap;
        pos[n.id] = n;
      });
    });
    /* 右侧标签防重叠：同列内按顺序下推 */
    const labelX = X1 + 14;
    cols.forEach(function (c) {
      if (c === 0) return;
      const list = byCol[c].slice().sort(function (a, b) { return a.y - b.y; });
      if (list[0] && list[0].ly != null) return;
      let prev = -1e9;
      list.forEach(function (n) {
        let ly = n.y + Math.min(n.h, 26) / 2 + 4;
        if (ly < prev + 26) ly = prev + 26;
        n.ly = ly;
        prev = ly;
      });
      const over = list[list.length - 1];
      if (over && over.ly > H - 14) {
        const shift = over.ly - (H - 14);
        list.forEach(function (n) { n.ly -= shift; });
      }
    });
    let paths = "", marks = "";
    const outOff = {}, inOff = {};
    links.forEach(function (l) {
      const a = pos[l.from], b = pos[l.to];
      if (!a || !b || !(l.v > 0)) return;
      const t = Math.max(0.8, l.v * scale);
      const y0 = a.y + (outOff[l.from] || 0);
      const y1 = b.y + (inOff[l.to] || 0);
      outOff[l.from] = (outOff[l.from] || 0) + t;
      inOff[l.to] = (inOff[l.to] || 0) + t;
      paths += '<path d="' + skRibbon(a.x + a.w, y0, b.x, y1, t) + '" fill="' + (SK_FILL[l.cls] || "#b0b0b5")
        + '" opacity="' + (l.op || 0.2) + '"/>';
    });
    cols.forEach(function (c) {
      byCol[c].forEach(function (n) {
        marks += '<g><title>' + esc(n.label + " " + fmtQian(n.v)) + "</title>"
          + '<rect x="' + n.x + '" y="' + n.y.toFixed(1) + '" width="' + n.w + '" height="' + n.h.toFixed(1)
          + '" rx="2" fill="' + (SK_FILL[n.cls] || "#8e8e93") + '"/></g>';
        let tx, ty, anchor;
        if (c === 0) {
          tx = n.x - 8; ty = n.y + 12; anchor = "end";
        } else {
          /* 每列标签紧跟自己的节点，最后一列放到图外 */
          tx = c === cols[cols.length - 1] ? labelX : n.x + n.w + 8;
          ty = n.ly; anchor = "start";
          const cy = n.y + n.h / 2;
          if (Math.abs(ty - 4 - cy) > 8) {
            marks += '<line x1="' + (n.x + n.w + 1) + '" y1="' + cy.toFixed(1) + '" x2="' + (tx - 5)
              + '" y2="' + (ty - 4).toFixed(1) + '" stroke="#d2d2d7" stroke-width="1"/>';
          }
        }
        marks += '<text class="sk-t" x="' + tx + '" y="' + ty.toFixed(1) + '" text-anchor="' + anchor + '">' + esc(n.label) + '</text>'
          + '<text class="sk-v" x="' + tx + '" y="' + (ty + 11).toFixed(1) + '" text-anchor="' + anchor + '">'
          + fmtQian(n.v) + '<tspan class="sk-p">　' + (n.v / base * 100).toFixed(1) + "%</tspan></text>";
      });
    });
    return '<svg class="sk" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="xMidYMid meet" role="img">'
      + paths + marks + "</svg>";
  }

  /* 收支拆解：收入（+其他收益）→ 成本费用 / 税金 / 净利 */
  function dupontChart(p) {
    const rev = mval(p, "is.rev_total");
    const op = sv(p, "is", "op_profit");
    const tp = sv(p, "is", "total_profit");
    const np = sv(p, "is", "net_profit");
    const npp = sv(p, "is", "np_parent");
    if (!rev || rev <= 0 || op == null || op <= 0) return "";
    const nodes = [{ id: "rev", label: "营业总收入", v: rev, cls: "src", col: 0 }];
    const links = [];
    let prev = nodes[0], col = 1;
    [["营业利润", op, "成本与费用", "cost"],
     ["利润总额", tp, "营业外净额", "sub"],
     ["净利润", np, "所得税费用", "tax"],
     ["归母净利润", npp, "少数股东损益", "sub"]].forEach(function (st) {
      const val = st[1];
      /* 少数股东亏损会让归母净利润大于净利润，漏斗不再收窄，这一段直接跳过 */
      if (val == null || val <= 0 || val > prev.v + 1) return;
      const id = prev.id + "_n";
      const cls = st[0] === "归母净利润" ? "profit" : "src";
      const delta = prev.v - val;
      const n = { id: id, label: st[0], v: val, cls: cls, col: col };
      nodes.push(n);
      if (delta > prev.v * 0.004) {
        nodes.push({ id: prev.id + "_s", label: st[2], v: delta, cls: st[3], col: col });
        links.push({ from: prev.id, to: prev.id + "_s", v: delta, cls: st[3], op: 0.16 });
      }
      links.push({ from: prev.id, to: id, v: Math.min(prev.v, val), cls: cls, op: 0.3 });
      prev = n; col++;
    });
    return sankeySVG(nodes, links, { h: 268, base: rev });
  }

  /* 周转效率：统一一套缺数据规则。
     本期（2023）平均余额 =（2022 年末 + 2023 年末）/ 2 —— 两期都在本年报里，可计算。
     上期（2022）平均余额需要 2021 年末余额 —— 本年报未披露，标准模式下拒绝计算；
     近似模式用上期末单点替代，但必须单独标记，不能与标准结果混在一起。 */
  const TURN_CFG = {
    ar: { balKey: "ar", balName: "应收账款", flowId: "is.rev", flowName: "营业收入",
          labelTurn: "应收账款周转率", labelDays: "应收账款周转天数" },
    inventory: { balKey: "inventory", balName: "存货", flowId: "is.cost", flowName: "营业成本",
                 labelTurn: "存货周转率", labelDays: "存货周转天数" },
    ap: { balKey: "ap", balName: "应付账款", flowId: "is.cost", flowName: "营业成本",
          labelTurn: "应付账款周转率", labelDays: "应付账款周转天数" }
  };
  function turnoverData(pack, key, opts) {
    opts = opts || {};
    const cfg = TURN_CFG[key];
    if (!cfg || !pack) return null;
    const flowRow = mrow(pack, cfg.flowId);
    const balRow = mrow(pack, "bs." + cfg.balKey);
    const fc = flowRow && flowRow.cur != null ? Math.abs(flowRow.cur) : null;
    const fp = flowRow && flowRow.prev != null ? Math.abs(flowRow.prev) : null;
    const bc = balRow && balRow.cur != null ? Math.abs(balRow.cur) : null;
    const bp = balRow && balRow.prev != null ? Math.abs(balRow.prev) : null;
    let cur = null, curReason = "";
    if (fc != null && bc != null && bp != null && (bc + bp) > 0) {
      const avg = (bc + bp) / 2;
      const turn = fc / avg;
      cur = { turn: turn, days: 365 / turn, avg: avg, approx: false };
    } else {
      const lack = [];
      if (fc == null) lack.push("本期" + cfg.flowName);
      if (bc == null) lack.push("本期末" + cfg.balName);
      if (bp == null) lack.push("上期末" + cfg.balName);
      curReason = "缺 " + lack.join("、") + "，无法计算本期周转";
    }
    const prevYear = (pack.periods && pack.periods.prev_year) ? pack.periods.prev_year : "";
    const prevPrevYear = prevYear ? String(+prevYear - 1) : "上上";
    let prev = null, prevReason = "";
    if (fp == null || bp == null) {
      prevReason = "缺上期" + cfg.flowName + "或" + cfg.balName + "余额，上期周转不计算";
    } else if (!opts.approx) {
      prevReason = "缺 " + prevPrevYear + " 年末" + cfg.balName + "余额（本年报只列两期），标准模式不计算上期";
    } else {
      const turn = bp ? fp / bp : null;
      if (turn) prev = { turn: turn, days: 365 / turn, avg: bp, approx: true };
      else prevReason = "上期末" + cfg.balName + "余额为 0，无法计算";
    }
    return {
      key: key, cfg: cfg, flowRow: flowRow, balRow: balRow, flowName: cfg.flowName, balName: cfg.balName,
      cur: cur, prev: prev, curReason: curReason, prevReason: prevReason, approxMode: !!opts.approx,
      flowChg: (fc != null && fp != null && fp !== 0) ? fc / fp - 1 : null,
      balChg: (bc != null && bp != null && bp !== 0) ? bc / bp - 1 : null,
      /* 兼容旧字段 */
      bal: balRow, avg: cur ? cur.avg : null, turn: cur ? cur.turn : null, days: cur ? cur.days : null
    };
  }

  /* 财务比率：单家与并排用同一套公式；每个比率绑定明确字段，缺字段返回 null 并说明原因 */
  function finRatios(pack, ph, opts) {
    opts = opts || {};
    const A = function (v) { return v == null || !isFinite(v) ? null : Math.abs(v); };
    const dv = function (a, b) { return (a == null || b == null || b === 0) ? null : a / b; };
    const rev = mval(pack, "is.rev", ph);
    const revTotal = mval(pack, "is.rev_total", ph);
    const cost = A(mval(pack, "is.cost", ph));
    const op = mval(pack, "is.op_profit", ph);
    const np = mval(pack, "is.net_profit", ph);
    const npp = mval(pack, "is.np_parent", ph);
    const tp = mval(pack, "is.total_profit", ph);
    const sell = A(mval(pack, "is.selling", ph)), admin = A(mval(pack, "is.admin", ph));
    const rd = A(mval(pack, "is.rd", ph));
    const ast = mval(pack, "bs.assets_total", ph), lia = mval(pack, "bs.liab_total", ph);
    const eqp = mval(pack, "bs.equity_parent", ph), eqt = mval(pack, "bs.equity_total", ph);
    const ca = mval(pack, "bs.cur_a_total", ph), cl = mval(pack, "bs.cur_l_total", ph);
    const inv = mval(pack, "bs.inventory", ph), cash = mval(pack, "bs.cash", ph);
    const debt = ["bs.st_loan", "bs.lt_loan", "bs.bonds", "bs.lease_liab", "bs.noncur_1y_l"].reduce(function (a, id) {
      const v = mval(pack, id, ph);
      return v == null ? a : a + v;
    }, 0);
    const exp = (sell == null || admin == null || rd == null) ? null : (sell + admin + rd);
    const roe = (npp != null && eqp != null) ? npp / eqp : null;
    const lackRoe = [];
    if (npp == null) lackRoe.push("归母净利润");
    if (eqp == null) lackRoe.push("期末归母权益");
    const roeReason = roe != null ? "" : "缺" + lackRoe.join("、") + "，不计算归母口径 ROE";
    const roeMixed = (roe == null && np != null && eqt != null) ? np / eqt : null;
    const pickT = function (t) {
      if (!t) return { turn: null, days: null, approx: false, reason: "" };
      if (ph === "cur") return { turn: t.cur ? t.cur.turn : null, days: t.cur ? t.cur.days : null, approx: false, reason: t.curReason };
      if (t.prev) return { turn: t.prev.turn, days: t.prev.days, approx: true, reason: "" };
      return { turn: null, days: null, approx: false, reason: t.prevReason };
    };
    const arT = pickT(turnoverData(pack, "ar", { approx: !!opts.approx }));
    const invT = pickT(turnoverData(pack, "inventory", { approx: !!opts.approx }));
    const apT = pickT(turnoverData(pack, "ap", { approx: !!opts.approx }));
    return {
      rev: rev, revTotal: revTotal, np: np, npp: npp, eq: eqp, eqp: eqp, eqt: eqt, ast: ast,
      ocf: mval(pack, "cf.ocf", ph),
      gm: (rev != null && cost != null) ? (rev - cost) / rev : null,
      om: dv(op, rev), nm: dv(np, rev), nmParent: dv(npp, rev),
      roe: roe, roeReason: roeReason, roeMixed: roeMixed, roa: dv(np, ast),
      expR: dv(exp, rev), taxR: (tp && np != null) ? (tp - np) / tp : null,
      lev: dv(lia, ast), cr: dv(ca, cl),
      qr: (ca != null && inv != null && cl) ? (ca - inv) / cl : null,
      cashR: dv(cash, cl),
      ndEq: (eqp && (debt || cash != null)) ? (debt - (cash || 0)) / eqp : null,
      debtA: dv(debt, ast),
      arTurn: arT.turn, arDays: arT.days, arApprox: arT.approx, arTurnReason: arT.reason,
      invTurn: invT.turn, invDays: invT.days, invApprox: invT.approx, invTurnReason: invT.reason,
      apTurn: apT.turn, apDays: apT.days, apApprox: apT.approx, apTurnReason: apT.reason
    };
  }

  function renderFinance() {
    const picked = cmpPacks();
    if (picked.length >= 2) { renderFinanceCompare(picked); return; }
    if (!S.pack) {
      $("#center").innerHTML = '<div class="hero"><div class="hero-kicker">财务数据分析</div>'
        + '<h1 class="hero-t">先选一份年报。</h1>'
        + '<p class="hero-p">左侧点任意公司包，这里会用它的三表数据算杜邦分解、盈利能力、偿债能力、发展能力与现金流结构。</p></div>';
      return;
    }
    const p = S.pack, is = p.statements.is || { rows: [] };
    if (!is.rows.length) {
      $("#center").innerHTML = '<div class="hero"><div class="hero-kicker">财务数据分析</div>'
        + '<h1 class="hero-t">这份年报没有解析出利润表。</h1>'
        + '<p class="hero-p">杜邦分析、盈利能力与发展能力都依赖利润表；没有利润表时只剩偿债能力可看，这里不硬算。</p></div>';
      return;
    }
    const approx = !!S.approx;
    const d = dupont(p);
    let h = '<div class="task-head fin-head">'
      + '<div class="th-meta"><span class="th-no">财务数据分析</span>'
      + '<span class="th-sub">' + esc(p.company.short || p.company.name) + " · " + esc(p.report.title) + "</span></div>"
      + '<h1 class="th-q">' + esc(p.company.name) + "</h1>"
      + '<div class="th-why">全部由这份年报的三表数字直接计算，每张表都写明「怎么算」；每个指标绑定明确字段，缺字段显示「—」，不做静默替换。</div>'
      + '<div class="th-scope">◈ ' + (p.periods ? p.periods.cur + " / " + p.periods.prev : "本期 / 上期")
      + "　·　合并口径　·　人民币千元</div></div>";

    /* 口径条：本页用到的核心字段，点任一指标看「怎么算 / 取了哪一行」 */
    h += '<div class="fin-cal"><span class="fin-cal-t">本页取数字段</span>'
      + metricChip(p, "is.rev") + metricChip(p, "is.rev_total")
      + metricChip(p, "is.np_parent") + metricChip(p, "is.net_profit")
      + metricChip(p, "bs.equity_parent")
      + '<em>点指标看「怎么算」与「取了哪一行」；缺字段的指标显示「—」，不会用其他字段静默替代。</em></div>';

    /* ---------- 杜邦分析 ---------- */
    h += '<section class="fin-card"><div class="fin-h"><h2>杜邦分析</h2>'
      + '<span>期末权益口径 ROE = 净利率 × 总资产周转率 × 权益乘数</span></div>';
    if (!d.cur || d.cur.missing) {
      h += '<div class="dt-miss">' + esc(dupontMissingText(d.cur || d.prev || {})) + "</div>";
    } else {
      const c = d.cur, q = (d.prev && !d.prev.missing) ? d.prev : null;
      const eff = q ? [
        (c.m - q.m) * q.t * q.l,
        c.m * (c.t - q.t) * q.l,
        c.m * c.t * (c.l - q.l)
      ] : null;
      const facts = [
        ["净利率（" + c.npLabel + " / 营业收入）", pct(c.m), q ? pct(q.m) : "—",
         q ? pp(c.m - q.m) : "—", eff ? pp(eff[0]) : "—",
         c.npLabel + " ÷ 营业收入（利润表「营业收入」行）", c.npKey, "is.rev"],
        ["总资产周转率", c.t.toFixed(2) + "×", q ? q.t.toFixed(2) + "×" : "—",
         q ? (c.t - q.t).toFixed(2) + "×" : "—", eff ? pp(eff[1]) : "—",
         "营业收入（利润表「营业收入」行） ÷ 期末总资产", "is.rev", "bs.assets_total"],
        ["权益乘数", c.l.toFixed(2) + "×", q ? q.l.toFixed(2) + "×" : "—",
         q ? (c.l - q.l).toFixed(2) + "×" : "—", eff ? pp(eff[2]) : "—",
         "期末总资产 ÷ " + c.eqLabel, "bs.assets_total", c.eqKey]
      ];
      h += '<div class="dup-hero"><div class="dup-k">' + esc(c.roeLabel) + '</div>'
        + '<div class="dup-v">' + pct(c.roe) + "</div>"
        + '<div class="dup-sub">上期 ' + (q ? pct(q.roe) : "—")
        + (q ? "　" + pp(c.roe - q.roe) : "") + "</div>"
        + (c.notes.length ? '<div class="dup-warn">' + c.notes.map(esc).join("；") + "</div>" : "")
        + '</div>'
        + '<div class="dup-facts">' + facts.map(function (f) {
            return '<div class="dup-fact"><div class="df-k">' + esc(f[0]) + "</div>"
              + '<div class="df-v">' + f[1] + "</div>"
              + '<div class="df-s">上期 ' + f[2] + "　" + f[3] + "</div>"
              + '<div class="df-i">对 ROE 影响 ' + f[4] + "</div>"
              + '<button class="df-f m-link" data-metric="' + esc(f[6]) + '" data-metric2="' + esc(f[7])
              + '" data-formula="' + esc(f[5]) + '">' + esc(f[5]) + "</button></div>";
          }).join("") + "</div>";

      const sk = dupontChart(p);
      if (sk) {
        h += '<div class="fin-sub">利润是怎么一层层剩下的</div><div class="sk-wrap">' + sk + "</div>";
      }
      h += '<div class="fin-note">带宽度＝金额，从营业总收入到归母净利润逐层扣减（缺归母净利润时不画最后一段）；'
        + "最右一段的宽度就是净利率。ROE 是比率，不按面积缩放，比率见上方三张因子卡。"
        + "ROE 为期末权益口径：分子分母同口径成对取数；年报只给两期，取不到平均权益，与加权平均 ROE 会有差异。</div>";
    }
    h += "</section>";

    /* ---------- 盈利能力 / 偿债能力 / 发展能力 ---------- */
    const c1 = finRatios(p, "cur", { approx: approx }), c0 = finRatios(p, "prev", { approx: approx });
    const rate = function (v) { return v == null ? "—" : pct(v); };
    const times = function (v) { return v == null ? "—" : v.toFixed(2) + "×"; };
    const dpp = function (a, b) { return (a == null || b == null) ? "—" : pp(a - b); };
    const dx = function (a, b) { return (a == null || b == null) ? "—" : (a - b >= 0 ? "+" : "") + (a - b).toFixed(2) + "×"; };
    const rowHtml = function (label, a, b, fmt, dlt, formula, mid, mid2, bNote, bApprox) {
      const name = mid
        ? '<button class="m-link m-name" data-metric="' + esc(mid) + '"'
          + (mid2 ? ' data-metric2="' + esc(mid2) + '"' : '')
          + ' data-formula="' + esc(formula) + '"><b>' + esc(label) + "</b></button>"
        : "<b>" + esc(label) + "</b>";
      const bCell = b == null
        ? '<span class="nil">—</span>' + (bNote ? '<em class="cell-note">' + esc(bNote) + "</em>" : "")
        : fmt(b) + (bApprox ? '<em class="cell-note">近似</em>' : "");
      return '<tr><td class="fin-name">' + name + "</td>"
        + '<td class="n">' + fmt(a) + "</td>"
        + '<td class="n muted">' + bCell + "</td>"
        + '<td class="n">' + dlt(a, b) + "</td>"
        + '<td class="f">' + esc(formula) + "</td></tr>";
    };
    const finCard = function (title, sub, rows, note) {
      return '<section class="fin-card"><div class="fin-h"><h2>' + title + "</h2><span>" + sub + "</span></div>"
        + '<table class="fin-tbl ratio-tbl"><thead><tr><th>指标</th><th class="n">本期</th><th class="n">上期</th>'
        + '<th class="n">变动</th><th class="f">怎么算</th></tr></thead><tbody>' + rows.join("") + "</tbody></table>"
        + '<div class="fin-note">' + note + "</div></section>";
    };

    const roeNote = (c1.roe == null ? "本期 ROE 未计算：" + c1.roeReason + "。"
      + (c1.roeMixed != null ? "（合并口径参考：净利润 / 期末股东权益合计 = " + pct(c1.roeMixed) + "，非归母口径，不替代归母 ROE。）" : "")
      : "") + (c0.roe == null && c0.roeReason ? "上期 ROE 未计算：" + c0.roeReason + "。" : "");
    h += finCard("盈利能力分析", "收入、成本、费用如何落到利润率与回报率",
      [rowHtml("毛利率", c1.gm, c0.gm, rate, dpp, "（营业收入 − 营业成本）/ 营业收入", "is.rev", "is.cost"),
       rowHtml("营业利润率", c1.om, c0.om, rate, dpp, "营业利润 / 营业收入", "is.op_profit", "is.rev"),
       rowHtml("净利率（合并口径）", c1.nm, c0.nm, rate, dpp, "净利润 / 营业收入", "is.net_profit", "is.rev"),
       rowHtml("ROE（期末权益口径）", c1.roe, c0.roe, rate, dpp, "归母净利润 / 期末归母权益", "is.np_parent", "bs.equity_parent"),
       rowHtml("ROA", c1.roa, c0.roa, rate, dpp, "净利润 / 期末总资产", "is.net_profit", "bs.assets_total"),
       rowHtml("三项费用率", c1.expR, c0.expR, rate, dpp, "（销售 + 管理 + 研发费用）/ 营业收入", "is.selling", "is.rev"),
       rowHtml("有效税率", c1.taxR, c0.taxR, rate, dpp, "（利润总额 − 净利润）/ 利润总额", "is.total_profit", "is.net_profit")],
      "毛利率与净利率的分母都是营业收入（利润表「营业收入」行，不是营业总收入）；净利率与 ROA 用合并净利润；"
      + "ROE 用归母净利润 / 期末归母权益，两者成对检查，缺任一字段就不计算归母口径 ROE。"
      + roeNote
      + "费用率只含销售、管理、研发三项：财务费用常为净收益（利息收入大于支出），并入会低估费用率，"
      + "且部分年报以负数填列费用，这里统一取绝对值后再相加。有效税率用利润总额与净利润的差额反推，"
      + "不直接取所得税费用，避免费用正负号口径不同导致符号出错。");

    h += finCard("偿债能力分析", "短期与长期偿债压力，看的是结构而不是规模",
      [rowHtml("资产负债率", c1.lev, c0.lev, rate, dpp, "负债合计 / 资产总计", "bs.liab_total", "bs.assets_total"),
       rowHtml("流动比率", c1.cr, c0.cr, times, dx, "流动资产 / 流动负债", "bs.cur_a_total", "bs.cur_l_total"),
       rowHtml("速动比率", c1.qr, c0.qr, times, dx, "（流动资产 − 存货）/ 流动负债", "bs.inventory", "bs.cur_l_total"),
       rowHtml("现金比率", c1.cashR, c0.cashR, times, dx, "货币资金 / 流动负债", "bs.cash", "bs.cur_l_total"),
       rowHtml("净负债 / 归母权益", c1.ndEq, c0.ndEq, rate, dpp, "（有息负债 − 货币资金）/ 期末归母权益", "bs.equity_parent", "bs.st_loan"),
       rowHtml("有息负债 / 总资产", c1.debtA, c0.debtA, rate, dpp, "有息负债 / 期末总资产", "bs.st_loan", "bs.assets_total")],
      "全部用期末余额计算：年报只给两期，取不到平均余额，与用平均数算的比率会有偏差。"
      + "有息负债 = 短期借款 + 长期借款 + 应付债券 + 租赁负债 + 一年内到期的非流动负债；"
      + "净负债为负表示账上现金多于有息负债；归母权益缺失时该比率显示「—」。");

    const days = function (v) { return v == null ? "—" : v.toFixed(1) + " 天"; };
    const ddays = function (a, b) {
      if (a == null || b == null) return "—";
      const d = a - b;
      return (d >= 0 ? "+" : "(") + Math.abs(d).toFixed(1) + (d >= 0 ? " 天" : " 天)");
    };
    /* 标准模式下「缺上上年末余额」已在卡片顶部与脚注统一说明，单元格内不再重复长句 */
    const cellTurnNote = function (reason) {
      return (reason && reason.indexOf("本年报只列两期") < 0) ? reason : "";
    };
    const prevYr = (p.periods && p.periods.prev_year) ? String(p.periods.prev_year) : "上期";
    const prevPrevYr = (p.periods && p.periods.prev_year) ? String(+p.periods.prev_year - 1) : "上上";
    const turnRows = [
      rowHtml("应收账款周转率", c1.arTurn, c0.arTurn, times, dx, "营业收入（利润表「营业收入」行）/ 平均应收账款", "bs.ar", "is.rev", cellTurnNote(c0.arTurnReason), c0.arApprox),
      rowHtml("应收账款周转天数", c1.arDays, c0.arDays, days, ddays, "365 / 应收账款周转率", "bs.ar", "is.rev", cellTurnNote(c0.arTurnReason), c0.arApprox),
      rowHtml("存货周转率", c1.invTurn, c0.invTurn, times, dx, "营业成本 / 平均存货", "bs.inventory", "is.cost", cellTurnNote(c0.invTurnReason), c0.invApprox),
      rowHtml("存货周转天数", c1.invDays, c0.invDays, days, ddays, "365 / 存货周转率", "bs.inventory", "is.cost", cellTurnNote(c0.invTurnReason), c0.invApprox),
      rowHtml("应付账款周转率", c1.apTurn, c0.apTurn, times, dx, "营业成本 / 平均应付账款", "bs.ap", "is.cost", cellTurnNote(c0.apTurnReason), c0.apApprox),
      rowHtml("应付账款周转天数", c1.apDays, c0.apDays, days, ddays, "365 / 应付账款周转率", "bs.ap", "is.cost", cellTurnNote(c0.apTurnReason), c0.apApprox)
    ];
    h += '<section class="fin-card"><div class="fin-h"><h2>营运能力分析</h2>'
      + '<span>' + (approx ? "近似模式 · 上期用期末单点替代" : "标准模式 · 缺上期数据不计算") + "</span></div>"
      + '<div class="approx-bar"><button class="btn tiny approx-toggle' + (approx ? " on" : "") + '" data-approx="1">'
      + (approx ? "切回标准模式" : "开启近似模式（上期用期末单点，单独标注）") + "</button>"
      + '<div class="approx-tx"><b>平均余额 =（上期末 + 本期末）÷ 2</b><span>'
      + (approx
        ? "上期周转用 " + esc(prevYr) + " 年末单点余额替代平均余额，结果单独标注「近似」，不与标准结果混用。"
        : "本报告只列两期，上期缺 " + esc(prevPrevYr) + " 年末余额；标准模式下上期留空「—」，不判断「改善／恶化」。")
      + "</span></div></div>"
      + '<table class="fin-tbl ratio-tbl"><thead><tr><th>指标</th><th class="n">本期</th><th class="n">上期</th>'
      + '<th class="n">变动</th><th class="f">怎么算</th></tr></thead><tbody>' + turnRows.join("") + "</tbody></table>"
      + '<div class="fin-note">'
      + " 应收/应付用净额口径，存货用账面价值口径。周转天数变化需要结合收入增速、收现比与账龄判断，单看天数不能确认信用政策变化。</div></section>";

    const growRow = function (label, a, b, formula, mid) {
      const g = (a == null || b == null || b === 0) ? null : a / b - 1;
      const name = mid
        ? '<button class="m-link m-name" data-metric="' + esc(mid) + '" data-formula="' + esc(formula) + '"><b>' + esc(label) + "</b></button>"
        : "<b>" + esc(label) + "</b>";
      return "<tr><td class=\"fin-name\">" + name + "</td>"
        + '<td class="n">' + (a == null ? "—" : fmtQian(a)) + "</td>"
        + '<td class="n muted">' + (b == null ? "—" : fmtQian(b)) + "</td>"
        + '<td class="n">' + (g == null ? "—" : pct(g)) + "</td>"
        + '<td class="f">' + esc(formula) + "</td></tr>";
    };
    h += '<section class="fin-card"><div class="fin-h"><h2>发展能力分析</h2>'
      + "<span>两期报表能算的只有同比，看不出三年趋势</span></div>"
      + '<table class="fin-tbl ratio-tbl"><thead><tr><th>项目</th><th class="n">本期（千元）</th>'
      + '<th class="n">上期（千元）</th><th class="n">增速</th><th class="f">怎么算</th></tr></thead><tbody>'
      + growRow("营业收入", c1.rev, c0.rev, "本期 / 上期 − 1", "is.rev")
      + growRow("归母净利润", c1.npp, c0.npp, "本期 / 上期 − 1", "is.np_parent")
      + growRow("净利润", c1.np, c0.np, "本期 / 上期 − 1", "is.net_profit")
      + growRow("总资产", c1.ast, c0.ast, "期末 / 上期末 − 1", "bs.assets_total")
      + growRow("归母权益", c1.eq, c0.eq, "期末 / 上期末 − 1", "bs.equity_parent")
      + growRow("经营现金流净额", c1.ocf, c0.ocf, "本期 / 上期 − 1", "cf.ocf")
      + "</tbody></table>"
      + '<div class="fin-note">只有本期与上期两个观测值，算不出三年复合增速，也不做趋势外推。'
      + "增速为负时用括号表示。归母净利润与净利润是两个字段，缺哪个字段对应行就显示「—」，不互相替代。"
      + "利润增速高于收入增速只说明利润率或税率在变化，具体来自哪一项要回到「盈利能力分析」逐项对照。</div></section>";

    /* ---------- 现金流结构 ---------- */
    const ocf = sv(p, "cf", "ocf"), icf = sv(p, "cf", "icf"), fcf = sv(p, "cf", "fcf");
    const capex = sv(p, "cf", "capex"), netInc = sv(p, "cf", "cash_net_inc");
    const npf = mval(p, "is.net_profit");
    h += '<section class="fin-card"><div class="fin-h"><h2>现金流结构</h2>'
      + '<span>经营 / 投资 / 筹资 三块净额，加自由现金流与净现比</span></div>';
    if (ocf == null && icf == null && fcf == null) {
      h += '<div class="dt-miss">这份年报没有解析出现金流量表。</div>';
    } else {
      const free = (ocf != null && capex != null) ? ocf - Math.abs(capex) : null;
      const ratio = (ocf != null && npf) ? ocf / npf : null;
      const items = [
        ["经营活动净额", ocf, "主营真正收进来的现金"],
        ["投资活动净额", icf, "买卖资产与理财的净流向"],
        ["筹资活动净额", fcf, "借钱、还钱、分红、回购"],
        ["资本开支", capex, "购建固定资产、无形资产等支付的现金"],
        ["自由现金流", free, "经营净额 − 资本开支"],
        ["现金净增加", netInc, "三项净额加汇率影响"]
      ];
      h += '<div class="cf-grid">' + items.map(function (it) {
        const v = it[1];
        return '<div class="cf-cell"><div class="cf-k">' + esc(it[0]) + "</div>"
          + '<div class="cf-v">' + (v == null ? "—" : fmtQian(v)) + "</div>"
          + '<div class="cf-s">' + esc(it[2]) + "</div></div>";
      }).join("") + "</div>"
        + '<div class="cf-ratio"><b>净现比（经营净额 / 净利润）</b>'
        + (ratio == null ? "—" : ratio.toFixed(2) + "×")
        + '<span>' + (ratio == null ? "缺经营现金流或净利润"
          : ratio >= 1 ? "经营现金流覆盖合并净利润"
          : ratio > 0 ? "经营现金流低于合并净利润，需看应收与存货占用了多少"
          : "经营现金流为负，利润没有转化为现金") + "</span></div>"
        + '<div class="fin-note">自由现金流 = 经营活动净额 − 购建长期资产支付的现金，未扣利息与税，与投行的 FCFF 口径不同。'
        + "净现比用合并净利润（含少数股东损益）作分母，不用归母净利润；需要归母口径时请自行对照，不能混用。</div>";
    }
    h += "</section>";

    $("#center").innerHTML = h;
  }

  /* ============================================================ 财务数据分析 · 并排 */
  function renderFinanceCompare(packs) {
    const cal = cmpCaliber(packs);
    const comparable = cal.every(function (c) { return c.ok; });
    const two = packs.length === 2;
    const names = packs.map(cmpName);
    const approx = !!S.approx;
    const D = packs.map(dupont);
    const R = packs.map(function (p) {
      return { cur: finRatios(p, "cur", { approx: approx }), prev: finRatios(p, "prev", { approx: approx }) };
    });
    const rate = function (v) { return v == null || !isFinite(v) ? "—" : pct(v); };
    const times = function (v) { return v == null || !isFinite(v) ? "—" : v.toFixed(2) + "×"; };
    const amt = function (v) { return v == null || !isFinite(v) ? "—" : fmtQian(v); };
    const damt = function (a, b) {
      if (a == null || b == null) return "—";
      if (a * b < 0) return "符号不同";
      return fmtQian(a - b);
    };
    const yi = function (v) { return v == null || !isFinite(v) ? "—" : fmtYi(v); };
    const dpp = function (a, b) { return (a == null || b == null) ? "—" : pp(a - b); };
    const dtimes = function (a, b) {
      return (a == null || b == null) ? "—"
        : (a - b >= 0 ? "+" : "(") + Math.abs(a - b).toFixed(2) + (a - b >= 0 ? "×" : "×)");
    };
    const sg = function (v) {
      return v == null || !isFinite(v) ? "—"
        : (v >= 0 ? "+" : "(") + (Math.abs(v) * 100).toFixed(2) + (v >= 0 ? "%" : "%)");
    };
    const growth = function (a, b) { return (a == null || b == null || b === 0) ? null : a / b - 1; };

    const head = function (first, last) {
      return "<thead><tr><th>" + first + "</th>"
        + packs.map(function (p, i) {
            return '<th class="n"><span class="cmp-no">' + (i + 1) + "</span>" + esc(names[i]) + "</th>";
          }).join("")
        + (two ? '<th class="n fin-vs">vs ①−②</th>' : "")
        + '<th class="f">' + last + "</th></tr></thead>";
    };
    const cmpRow = function (label, vals, subs, fmt, dfmt, formula, mid) {
      const name = mid
        ? '<button class="m-link m-name" data-metric="' + esc(mid) + '" data-formula="' + esc(formula) + '"><b>' + esc(label) + "</b></button>"
        : "<b>" + esc(label) + "</b>";
      return '<tr><td class="fin-name">' + name + "</td>"
        + vals.map(function (v, i) {
            return '<td class="n">' + fmt(v) + (subs && subs[i] ? "<em>" + subs[i] + "</em>" : "") + "</td>";
          }).join("")
        + (two ? '<td class="n fin-vs">'
          + (vals[0] == null || vals[1] == null ? "—" : dfmt(vals[0], vals[1])) + "</td>" : "")
        + '<td class="f">' + esc(formula) + "</td></tr>";
    };
    const note = function (t) { return '<div class="fin-note">' + t + "</div>"; };

    let h = '<div class="task-head fin-head">'
      + '<div class="th-meta"><span class="th-no">财务数据分析 · 并排</span>'
      + '<span class="th-sub">' + packs.length + " 份公司包 · 同一套公式复算</span></div>"
      + '<h1 class="th-q">' + names.map(esc).join("　·　") + "</h1>"
      + '<div class="th-why">杜邦、盈利、偿债、发展、现金流都用同一套公式与同一单位计算；'
      + "每个指标绑定明确字段，缺字段显示「—」，不做静默替换。点指标名看「怎么算」与「取了哪一行」。"
      + (two ? "末列 vs 给出 ①−② 的差，不排名、不评级。"
        : "三家以上只并排列值，不出两两差，不排名、不评级。") + "</div>"
      + '<div class="cmp-chips">' + cal.map(function (c) {
          return '<span class="cmp-chip ' + (c.ok ? "ok" : "bad") + '">' + esc(c.key) + " · "
            + (c.ok ? esc(c.values[0]) : "不一致") + "</span>";
        }).join("") + "</div></div>";

    if (!comparable) {
      h += '<div class="cmp-banner"><b>不可比 / 需统一口径</b>'
        + cal.filter(function (c) { return !c.ok; }).map(function (c) {
            return "<span>" + esc(c.key) + "：" + esc(c.values.join(" / ")) + "</span>";
          }).join("") + "</div>";
    }

    /* 口径条：并排页核心字段，点任一指标看「怎么算 / 取了哪一行」 */
    h += '<div class="fin-cal"><span class="fin-cal-t">口径约定</span>'
      + '<em>营业收入取「营业收入」行（不含利息收入与手续费及佣金收入）；归母净利润取「归属于母公司股东的净利润」行；'
      + "ROE 为期末权益口径（归母净利润 / 期末归母权益），分子分母成对取数；缺字段显示「—」，不静默替换。</em></div>";

    /* 差异速览：只给两家，多选时不做两两差 */
    if (two && comparable && D[0] && D[1] && D[0].cur && D[1].cur) {
      const n0 = esc(names[0]), n1 = esc(names[1]);
      const lines = [];
      const add = function (label, a, b, f, df) {
        if (a == null || b == null) return;
        lines.push(label + "：" + n0 + " " + f(a) + "，" + n1 + " " + f(b) + "，差 " + df(a, b) + "。");
      };
      add("ROE（期末权益口径）", D[0].cur.roe, D[1].cur.roe, rate, dpp);
      add("净利率（合并口径）", R[0].cur.nm, R[1].cur.nm, rate, dpp);
      add("资产负债率", R[0].cur.lev, R[1].cur.lev, rate, dpp);
      add("营业收入增速", growth(R[0].cur.rev, R[0].prev.rev), growth(R[1].cur.rev, R[1].prev.rev), sg, dpp);
      if (lines.length) {
        h += '<section class="fin-card"><div class="fin-h"><h2>差异速览</h2><span>先看四个差</span></div>'
          + '<div class="cmpd-lead">' + lines.map(function (t) { return "<p>" + t + "</p>"; }).join("") + "</div>"
          + note("差值都为 ①减②：比率与增速给百分点（pp），倍数给 ×；负值用括号。"
            + "ROE 为期末权益口径，若某家缺归母字段而以合并口径替代，会在下方单独标注。") + "</section>";
      }
    }

    /* 杜邦：ROE 与三因子放在同一张表里，列宽天然对齐 */
    h += '<section class="fin-card"><div class="fin-h"><h2>杜邦分析</h2>'
      + "<span>期末权益口径 ROE = 净利率 × 总资产周转率 × 权益乘数</span></div>"
      + '<div class="fin-scroll"><table class="fin-tbl fin-cmp-tbl ratio-tbl">' + head("因子", "怎么算") + "<tbody>";
    h += '<tr class="dup-row"><td class="fin-name"><button class="m-link m-name" data-metric="is.np_parent" data-metric2="bs.equity_parent" data-formula="归母净利润 ÷ 期末归母权益"><b>ROE（期末权益口径）</b></button><em>杜邦拆解结果</em></td>';
    h += packs.map(function (p, i) {
      const d = D[i];
      if (!d || !d.cur || d.cur.missing) {
        return '<td class="n"><span class="dup-big">—</span><em>' + esc(dupontMissingText(d && (d.cur || d.prev) || {})) + "</em></td>";
      }
      const sub = d.cur.substituted ? "替代口径：" + esc(d.cur.notes.join("；")) : "上期 " + (d.prev && !d.prev.missing ? pct(d.prev.roe) : "—");
      return '<td class="n"><span class="dup-big">' + pct(d.cur.roe) + "</span>"
        + "<em>" + sub + "</em></td>";
    }).join("");
    h += (two ? '<td class="n fin-vs">'
      + (D[0] && D[0].cur && !D[0].cur.missing && D[1] && D[1].cur && !D[1].cur.missing ? dpp(D[0].cur.roe, D[1].cur.roe) : "—") + "</td>" : "")
      + '<td class="f">归母净利润 ÷ 期末归母权益</td></tr>';
    h += cmpRow("净利率（归母）", D.map(function (d) { return d.cur && !d.cur.missing ? d.cur.m : null; }),
          D.map(function (d) { return d.prev && !d.prev.missing ? "上期 " + rate(d.prev.m) : "上期 —"; }),
          rate, dpp, "归母净利润 ÷ 营业收入（利润表「营业收入」行）", "is.rev")
      + cmpRow("总资产周转率", D.map(function (d) { return d.cur && !d.cur.missing ? d.cur.t : null; }),
          D.map(function (d) { return d.prev && !d.prev.missing ? "上期 " + times(d.prev.t) : "上期 —"; }),
          times, dtimes, "营业收入 ÷ 期末总资产", "bs.assets_total")
      + cmpRow("权益乘数", D.map(function (d) { return d.cur && !d.cur.missing ? d.cur.l : null; }),
          D.map(function (d) { return d.prev && !d.prev.missing ? "上期 " + times(d.prev.l) : "上期 —"; }),
          times, dtimes, "期末总资产 ÷ 期末归母权益", "bs.equity_parent")
      + "</tbody></table></div>"
      + note("ROE 用期末归母权益；年报只给两期，取不到平均余额，与券商常用的平均余额口径会有差异。"
        + "归母净利润与归母权益成对检查：任一项缺失时不计算归母口径 ROE，若用合并口径替代会在数值下方标注「非归母口径」。"
        + (two ? "上期为各家自己的上年数，vs 只比较本期两家之差。"
          : "上期为各家自己的上年数；三家以上只并排列值。"));

    const charts = packs.map(function (p, i) { return { n: names[i], s: dupontChart(p) }; })
      .filter(function (x) { return x.s; });
    if (charts.length) {
      h += '<details class="fin-wf"><summary>看各家的利润瀑布 · ' + charts.length + " 张</summary>"
        + charts.map(function (c) {
            return '<div class="fin-wf-item"><div class="fin-sub">' + esc(c.n) + '</div>'
              + '<div class="sk-wrap">' + c.s + "</div></div>";
          }).join("") + "</details>";
    }
    h += "</section>";

    /* 盈利 / 偿债 */
    const PROFIT = [
      ["毛利率", "gm", "rate", "（营业收入 − 营业成本）÷ 营业收入", "is.rev"],
      ["营业利润率", "om", "rate", "营业利润 ÷ 营业收入", "is.op_profit"],
      ["净利率（合并口径）", "nm", "rate", "净利润 ÷ 营业收入", "is.net_profit"],
      ["ROE（期末权益口径）", "roe", "rate", "归母净利润 ÷ 期末归母权益", "is.np_parent"],
      ["ROA", "roa", "rate", "净利润 ÷ 期末总资产", "is.net_profit"],
      ["三项费用率", "expR", "rate", "（销售 + 管理 + 研发费用）÷ 营业收入", "is.selling"],
      ["有效税率", "taxR", "rate", "（利润总额 − 净利润）÷ 利润总额", "is.total_profit"]
    ];
    const SOLV = [
      ["资产负债率", "lev", "rate", "负债合计 ÷ 资产总计", "bs.liab_total"],
      ["流动比率", "cr", "times", "流动资产 ÷ 流动负债", "bs.cur_a_total"],
      ["速动比率", "qr", "times", "（流动资产 − 存货）÷ 流动负债", "bs.inventory"],
      ["现金比率", "cashR", "times", "货币资金 ÷ 流动负债", "bs.cash"],
      ["净负债 / 归母权益", "ndEq", "rate", "（有息负债 − 货币资金）÷ 期末归母权益", "bs.equity_parent"],
      ["有息负债 / 总资产", "debtA", "rate", "有息负债 ÷ 期末总资产", "bs.st_loan"]
    ];
    const ratioCard = function (title, sub, defs, tail) {
      return '<section class="fin-card"><div class="fin-h"><h2>' + title + "</h2><span>" + sub + "</span></div>"
        + '<div class="fin-scroll"><table class="fin-tbl fin-cmp-tbl ratio-tbl">' + head("指标", "怎么算") + "<tbody>"
        + defs.map(function (x) {
            const f = x[2] === "rate" ? rate : times;
            const df = x[2] === "rate" ? dpp : dtimes;
            const subs = R.map(function (r) {
              const pv = r.prev[x[1]];
              if (pv != null) return "上期 " + f(pv);
              if (x[1] === "roe" && r.prev.roeReason) return "上期 —（" + esc(r.prev.roeReason) + "）";
              return "上期 —";
            });
            return cmpRow(x[0], R.map(function (r) { return r.cur[x[1]]; }), subs, f, df, x[3], x[4]);
          }).join("")
        + "</tbody></table></div>" + note(tail) + "</section>";
    };
    h += ratioCard("盈利能力分析", "同一公式 · 本期与上期并排", PROFIT,
      "毛利率与净利率的分母都是营业收入（利润表「营业收入」行，不是营业总收入）；净利率（合并口径）、ROA 用合并净利润；"
      + "ROE 用归母净利润 ÷ 期末归母权益，分子分母成对检查，缺任一字段就不计算归母口径 ROE。"
      + "费用率只含销售、管理、研发三项，成本与费用取绝对值后再算，避免各家正负号约定不同。");
    h += ratioCard("偿债能力分析", "短期与长期偿债压力，看结构而不是规模", SOLV,
      "全部用期末余额计算，取不到平均余额；有息负债 = 短期借款 + 长期借款 + 应付债券 + 租赁负债 + 一年内到期的非流动负债。"
      + "净负债为负表示账上现金多于有息负债；归母权益缺失时该比率显示「—」。" + (two ? "差值为 ①减②。" : ""));

    /* 营运能力：周转率用 ×，周转天数用「天」，缺上期数据不计算，近似模式单独标注 */
    const dayFmt = function (v) { return v == null ? "—" : v.toFixed(1) + " 天"; };
    const dDays = function (a, b) {
      if (a == null || b == null) return "—";
      const d = a - b;
      return (d >= 0 ? "+" : "(") + Math.abs(d).toFixed(1) + (d >= 0 ? " 天" : " 天)");
    };
    const OPER = [
      ["应收账款周转率", "arTurn", "ar", "times", "营业收入 ÷ 平均应收账款", "bs.ar"],
      ["应收账款周转天数", "arDays", "ar", "days", "365 ÷ 应收账款周转率", "bs.ar"],
      ["存货周转率", "invTurn", "inv", "times", "营业成本 ÷ 平均存货", "bs.inventory"],
      ["存货周转天数", "invDays", "inv", "days", "365 ÷ 存货周转率", "bs.inventory"],
      ["应付账款周转率", "apTurn", "ap", "times", "营业成本 ÷ 平均应付账款", "bs.ap"],
      ["应付账款周转天数", "apDays", "ap", "days", "365 ÷ 应付账款周转率", "bs.ap"]
    ];
    const pk0 = packs[0] || {};
    const prevYr = (pk0.periods && pk0.periods.prev_year) ? String(pk0.periods.prev_year) : "上期";
    const prevPrevYr = (pk0.periods && pk0.periods.prev_year) ? String(+pk0.periods.prev_year - 1) : "上上";
    const opSub = function (r, key, grp, fmt) {
      const pv = r.prev[key];
      if (pv != null) return "上期 " + fmt(pv) + (r.prev[grp + "Approx"] ? " · 近似" : "");
      const rs = r.prev[grp + "TurnReason"] || "";
      if (!rs || rs.indexOf("本年报只列两期") >= 0) return "上期 —";
      return "上期 —（" + esc(rs) + "）";
    };
    h += '<section class="fin-card"><div class="fin-h"><h2>营运能力分析</h2>'
      + '<span>' + (approx ? "近似模式 · 上期用期末单点替代" : "标准模式 · 缺上期数据不计算") + "</span></div>"
      + '<div class="approx-bar"><button class="btn tiny approx-toggle' + (approx ? " on" : "") + '" data-approx="1">'
      + (approx ? "切回标准模式" : "开启近似模式（上期用期末单点，单独标注）") + "</button>"
      + '<div class="approx-tx"><b>平均余额 =（上期末 + 本期末）÷ 2</b><span>'
      + (approx
        ? "上期周转用 " + esc(prevYr) + " 年末单点余额替代平均余额，结果单独标注「近似」，不与标准结果混用。"
        : "本报告只列两期，上期缺 " + esc(prevPrevYr) + " 年末余额；标准模式下上期留空「—」，不判断「改善／恶化」。")
      + "</span></div></div>"
      + '<div class="fin-scroll"><table class="fin-tbl fin-cmp-tbl ratio-tbl">' + head("指标", "怎么算") + "<tbody>"
      + OPER.map(function (x) {
          const isDay = x[3] === "days";
          const f = isDay ? dayFmt : times;
          const df = isDay ? dDays : dtimes;
          const subs = R.map(function (r) { return opSub(r, x[1], x[2], f); });
          return cmpRow(x[0], R.map(function (r) { return r.cur[x[1]]; }), subs, f, df, x[4], x[5]);
        }).join("")
      + "</tbody></table></div>"
      + note("应收/应付用净额口径，存货用账面价值口径；天数越短周转越快，差值为 ①减②，天数差给「天」、倍数差给 ×。"
        + "周转天数变化需要结合收入增速、收现比与账龄判断，单看天数不能确认信用政策变化。") + "</section>";

    /* 发展能力 */
    const GROW = [
      ["营业收入", "rev", "is.rev"], ["归母净利润", "npp", "is.np_parent"], ["净利润", "np", "is.net_profit"],
      ["总资产", "ast", "bs.assets_total"], ["归母权益", "eq", "bs.equity_parent"], ["经营现金流净额", "ocf", "cf.ocf"]
    ];
    h += '<section class="fin-card"><div class="fin-h"><h2>发展能力分析</h2>'
      + "<span>主值是同比，下方小字是本期金额</span></div>"
      + '<div class="fin-scroll"><table class="fin-tbl fin-cmp-tbl ratio-tbl">' + head("项目", "怎么算") + "<tbody>"
      + GROW.map(function (x) {
          const vals = R.map(function (r) { return growth(r.cur[x[1]], r.prev[x[1]]); });
          const subs = R.map(function (r) { return "本期 " + yi(r.cur[x[1]]) + " 亿"; });
          return cmpRow(x[0], vals, subs, sg, dpp, "本期 ÷ 上期 − 1", x[2]);
        }).join("")
      + "</tbody></table></div>"
      + note("只有本期与上期两个观测值，算不出三年复合增速；增速为负用括号。"
        + "归母净利润与净利润是两个字段，缺哪个字段对应行就显示「—」，不互相替代。"
        + "差值为增速差（pp），不把规模大小混进增长比较。") + "</section>";

    /* 现金流结构 */
    const CF = [
      ["经营活动净额", "ocf", "经营活动现金流入 − 流出"],
      ["投资活动净额", "icf", "投资活动现金流入 − 流出"],
      ["筹资活动净额", "fcf", "筹资活动现金流入 − 流出"],
      ["资本开支", "capex", "购建固定资产、无形资产等支付的现金"],
      ["现金净增加", "cash_net_inc", "三项净额加汇率影响"]
    ];
    const cfv = function (p, key, ph) { return sv(p, "cf", key, ph); };
    h += '<section class="fin-card"><div class="fin-h"><h2>现金流结构</h2>'
      + "<span>经营 / 投资 / 筹资 三块净额与自由现金流</span></div>"
      + '<div class="fin-scroll"><table class="fin-tbl fin-cmp-tbl ratio-tbl">' + head("项目（千元）", "怎么算") + "<tbody>"
      + CF.map(function (x) {
          return cmpRow(x[0],
            packs.map(function (p) { return cfv(p, x[1]); }),
            packs.map(function (p) { return "上期 " + amt(cfv(p, x[1], "prev")); }),
            amt, x[1] === "capex" ? damt : function (a, b) { return fmtQian(a - b); }, x[2]);
        }).join("");
    const free = packs.map(function (p) {
      const o = cfv(p, "ocf"), c = cfv(p, "capex");
      return (o == null || c == null) ? null : o - Math.abs(c);
    });
    const free0 = packs.map(function (p) {
      const o = cfv(p, "ocf", "prev"), c = cfv(p, "capex", "prev");
      return (o == null || c == null) ? null : o - Math.abs(c);
    });
    h += cmpRow("自由现金流", free, free0.map(function (v) { return "上期 " + amt(v); }),
      amt, function (a, b) { return fmtQian(a - b); }, "经营净额 − 资本开支");
    const nc = R.map(function (r) { return (r.cur.ocf != null && r.cur.np) ? r.cur.ocf / r.cur.np : null; });
    const nc0 = R.map(function (r) { return (r.prev.ocf != null && r.prev.np) ? r.prev.ocf / r.prev.np : null; });
    h += cmpRow("净现比", nc, nc0.map(function (v) { return "上期 " + times(v); }),
      times, dtimes, "经营活动净额 ÷ 净利润（合并口径）", "is.net_profit")
      + "</tbody></table></div>"
      + note("自由现金流 = 经营活动净额 − 购建长期资产支付的现金，未扣利息与税，与投行的 FCFF 口径不同。"
        + "净现比用合并净利润（含少数股东损益）作分母，不用归母净利润；需要归母口径时请自行对照，不能混用。"
        + "两家对资本开支的正负号约定相反时，vs 列写「符号不同」，不做差额。") + "</section>";

    $("#center").innerHTML = h;
  }

  /* ============================================================ 中栏：解析台 */
  function renderParse() {
    if (!S.pack) { renderUploadHero(); return; }
    const p = S.pack;
    const st = p.statements;
    const cur = st[S.stmt] || { rows: [] };

    let h = '<div class="task-head">'
      + '<div class="th-meta"><span class="th-no">解析台 · 标准三表</span>'
      + '<span class="th-sub">' + esc(p.company.short || p.company.name) + " · " + esc(p.report.title) + "</span></div>"
      + '<h1 class="th-q">' + esc(p.company.name) + "</h1>"
      + '<div class="th-why">金额统一为人民币千元；带橙色圆点的行表示该科目名称由系统按相似度自动匹配、把握度较低，建议点开原文核对。'
      + ' <button class="btn tiny" data-export="stmt">导出三表解析报告</button></div>'
      + '<div class="th-scope">◈ ' + (p.periods ? p.periods.cur + " / " + p.periods.prev : "本期 / 上期")
      + "　·　合并口径　·　人民币千元</div></div>";

    h += '<div class="step-nav stmt-nav">'
      + [["bs", "资产负债表"], ["is", "利润表"], ["cf", "现金流量表"]].map(function (x) {
          const n = st[x[0]] ? st[x[0]].rows.length : 0;
          return '<button class="snav' + (S.stmt === x[0] ? " active" : "") + '" data-stmt="' + x[0] + '">'
            + "<span>" + x[1] + "</span></button>";
        }).join("")
      + "</div>";

    h += '<div class="step-body"><section class="step" style="border-bottom:0">';
    if (!cur.rows.length) {
      h += '<div class="empty-tip">这张表在本年报中没有解析到。' + "</div>";
    } else {
      h += '<div class="tbl-cap"><span>单位：人民币千元</span><span>'
        + esc(p.periods ? p.periods.cur + " / " + p.periods.prev : "本期 / 上期")
        + "</span></div>";
      h += '<table class="stmt"><thead><tr><th class="c-name">科目（标准名）</th><th>本期</th><th>上期</th>'
        + '<th class="num">同比</th><th class="num">占比</th></tr></thead><tbody>';
      const base = baseValue(cur.rows);
      let lastGroup = null;
      cur.rows.forEach(function (r) {
        if (r.group && r.group !== lastGroup) {
          h += '<tr class="grp"><td colspan="5">' + esc(r.group) + "</td></tr>";
          lastGroup = r.group;
        }
        const chg = (r.cur != null && r.prev) ? (r.cur / r.prev - 1) : null;
        const share = (base && r.cur != null) ? r.cur / base : null;
        const low = (r.conf != null && r.conf < 0.85);
        const chgTxt = chg == null ? '<span class="nil">—</span>'
          : (chg < 0 ? "(" + (Math.abs(chg) * 100).toFixed(2) + "%)" : (chg * 100).toFixed(2) + "%");
        h += '<tr class="row' + (low ? " lowconf" : "") + '" data-row="' + esc(S.stmt + "." + r.key) + '" data-anchor="' + esc(r.anchor) + '">'
          + '<td class="c-name">' + (low ? '<span class="conf-dot low" title="低置信度 ' + r.conf + '：原文「'
            + (r.raw || r.name) + '」与标准科目「' + r.name + '」名称不完全一致，解析器按相似度映射，需对照原文核对"></span>' : "")
          + "<span>" + esc(r.name) + "</span>"
          + (low ? '<span class="low-tag" title="原文「' + esc(r.raw || r.name) + '」与标准科目「'
            + esc(r.name) + '」名称不完全一致，解析器按相似度 ' + r.conf + ' 映射，需对照原文核对">低置信度 '
            + r.conf + "</span>" : "")
          + (r.raw && r.raw !== r.name ? '<em class="raw">' + esc(r.raw) + "</em>" : "") + "</td>"
          + '<td class="num">' + (r.cur == null ? '<span class="nil">—</span>' : fmtQian(r.cur)) + "</td>"
          + '<td class="num">' + (r.prev == null ? '<span class="nil">—</span>' : fmtQian(r.prev)) + "</td>"
          + '<td class="num ' + (chg == null ? "" : chg >= 0 ? "up" : "down") + '">' + chgTxt + "</td>"
          + '<td class="num muted">' + (share == null ? "—" : (share * 100).toFixed(1) + "%") + "</td></tr>";
      });
      h += "</tbody></table>";
    }
    h += "</section>";
    h += "</div>";
    $("#center").innerHTML = h;
  }

  function baseValue(rows) {
    const prefer = ["assets_total", "rev", "op_in_total", "s_ocf"];
    for (const k of prefer) {
      const r = rows.find(function (x) { return x.key === k; });
      if (r && r.cur) return r.cur;
    }
    return null;
  }

  const STATEMENT_NAME = { bs: "资产负债表", is: "利润表", cf: "现金流量表", cfs: "现金流量表补充资料", kpi: "主要会计数据" };

  function renderUploadHero() {
    let h = '<div class="hero"><div class="hero-kicker">解析台</div>'
      + '<h1 class="hero-t">上传一份年报，<br>读成一张标准的三表。</h1>'
      + '<p class="hero-p">自动定位合并资产负债表、利润表、现金流量表，抽出主要科目，映射到统一科目表，'
      + '统一单位并做勾稽校验。每个数字都指向原文的一行，低置信度的会标出来让你确认。</p>'
      + '<div class="hero-actions"><button class="btn solid" id="btnUpload2">上传 PDF</button>'
      + '<span class="hero-hint">或直接选一份样例公司包</span></div>'
      + '<div class="hero-grid">';
    S.samples.forEach(function (s) {
      h += '<button class="scard" data-pack="' + esc(s.id) + '">'
        + '<div class="scard-code">' + esc(s.code) + "</div>"
        + '<div class="scard-name">' + esc(s.short) + "</div>"
        + '<div class="scard-note">' + esc(s.note) + "</div>"
        + '<div class="scard-foot">' + (s.ready
          ? '<span class="pc-ok">已解析 · ' + s.rows + " 行</span>"
          : "点击解析") + "</div></button>";
    });
    h += '</div><div class="hero-note">支持范围：A 股非金融年报的标准三表。'
      + '文本层直接解析；三表为图片页时自动 OCR，识别结果需人工复核；抽不出的科目会标为「未识别」。</div></div>';
    $("#center").innerHTML = h;
  }


  /* ============================================================ 科目详情 */
  function setRTab(tab) {
    S.rtab = tab;
    const v = $("#viewer");
    v.classList.toggle("mode-detail", tab === "detail");
    $$(".vt").forEach(function (b) { b.classList.toggle("active", b.getAttribute("data-rtab") === tab); });
    const empty = (tab === "detail" && !S.detail) || (tab === "page" && !S.pdf.page);
    $("#viewerEmpty").hidden = !empty;
    $("#detailPane").hidden = tab !== "detail" || empty;
    $("#pageStage").hidden = tab !== "page" || !S.pdf.page;
  }

  /* 详情浮层：拖左缘改宽，拖标题栏移位 */
  function bindViewerDrag() {
    const v = $("#viewer"), grip = $("#viewerGrip"), tabs = $("#viewerTabs");
    if (!v || !grip || !tabs) return;
    let drag = null;
    const clamp = function (x, a, b) { return Math.min(Math.max(x, a), b); };

    grip.addEventListener("pointerdown", function (e) {
      e.preventDefault();
      drag = { mode: "resize", x: e.clientX, w: v.getBoundingClientRect().width };
      v.classList.add("resizing");
      document.body.classList.add("vd-drag");
      grip.setPointerCapture(e.pointerId);
    });
    const startMove = function (e, el) {
      if (e.target.closest("button, a, input, summary")) return;
      e.preventDefault();
      const r = v.getBoundingClientRect();
      drag = { mode: "move", x: e.clientX, y: e.clientY, right: window.innerWidth - r.right, top: r.top };
      v.classList.add("dragging");
      document.body.classList.add("vd-drag");
      el.setPointerCapture(e.pointerId);
    };
    tabs.addEventListener("pointerdown", function (e) { startMove(e, tabs); });
    const mv = $("#viewerMove");
    if (mv) mv.addEventListener("pointerdown", function (e) { startMove(e, mv); });
    const head = $(".viewer-head");
    if (head) head.addEventListener("pointerdown", function (e) { startMove(e, head); });
    window.addEventListener("pointermove", function (e) {
      if (!drag) return;
      if (drag.mode === "resize") {
        const w = clamp(drag.w + (drag.x - e.clientX), 480, Math.min(window.innerWidth * 0.96, 1240));
        v.style.setProperty("--vd-w", Math.round(w) + "px");
      } else {
        const right = clamp(drag.right + (drag.x - e.clientX), 0, window.innerWidth - 300);
        const top = clamp(drag.top + (e.clientY - drag.y), 0, window.innerHeight - 240);
        v.style.setProperty("--vd-right", Math.round(right) + "px");
        v.style.setProperty("--vd-top", Math.round(top) + "px");
      }
    });
    window.addEventListener("pointerup", function () {
      if (!drag) return;
      drag = null;
      v.classList.remove("dragging", "resizing");
      document.body.classList.remove("vd-drag");
    });
    window.addEventListener("resize", function () {
      if (!v.classList.contains("open")) return;
      const r = v.getBoundingClientRect();
      if (r.width > window.innerWidth * 0.96) v.style.setProperty("--vd-w", Math.round(window.innerWidth * 0.96) + "px");
      if (r.left < 0) v.style.setProperty("--vd-right", "0px");
    });
  }

  function openDetail(rowkey, keepTab) {
    S.detail = rowkey;
    const pack = viewPack();
    const d = (pack && pack.drilldowns) ? pack.drilldowns[rowkey] : null;
    const [stmt, key] = rowkey.split(".");
    const row = ((pack && pack.statements[stmt]) || { rows: [] }).rows.find(function (x) { return x.key === key; });
    if (row) { S.pdf.anchor = row.anchor; S.pdf.page = row.page; renderPage(); }
    $("#detailPane").innerHTML = renderDetail(rowkey, d, row, pack);
    fillCause(pack, rowkey, row && row.name, d);
    loadPeerBox(rowkey, pack);
    $("#viewer").classList.add("open");
    $("#viewScrim").classList.add("on");
    if (!keepTab) setRTab("detail");
    $$(".stmt tr.row").forEach(function (tr) { tr.classList.toggle("active", tr.getAttribute("data-row") === rowkey); });
    $("#viewer").classList.add("mode-detail");
    $$(".vt").forEach(function (b) { b.classList.toggle("active", b.getAttribute("data-rtab") === S.rtab); });
  }

  /* ============================================================ 科目发现
     只写两列数字能算出来的事实：规模与增速、与关联科目的比值、跨表联动。
     算不出来的（账龄、假设、集中度）单列一行说明缺什么，不猜、不写建议。 */
  function findings(rowkey, d, pack) {
    const P = pack || S.pack;
    const res = { list: [], gap: "" };
    if (!P || !P.statements) return res;
    const g = function (s, k, ph) {
      const r = srow(P, s, k);
      if (!r) return null;
      const v = r[ph || "cur"];
      return v == null || !isFinite(v) ? null : v;
    };
    const ab = function (s, k, ph) { const v = g(s, k, ph); return v == null ? null : Math.abs(v); };
    /* 严格取「营业收入」行（is.rev），不静默回退到「营业总收入」 */
    const rev = g("is", "rev"), revp = g("is", "rev", "prev");
    const cost = ab("is", "cost"), costp = ab("is", "cost", "prev");
    const nprof = g("is", "net_profit"), nprofp = g("is", "net_profit", "prev");
    const qy = function (v) { return v == null ? "—" : fmtQian(v) + " 千元"; };
    const r2 = function (a, b) { return (a == null || !b) ? null : a / b; };
    const cg = function (c, p) { return (c == null || p == null || p === 0) ? null : c / p - 1; };
    const mv = function (c, p) {
      const x = cg(c, p);
      return x == null ? "无可比上期" : (x >= 0 ? "增 " : "降 ") + (Math.abs(x) * 100).toFixed(2) + "%";
    };
    const sh = function (v, b) { const x = r2(v, b); return x == null ? "—" : (x * 100).toFixed(2) + "%"; };
    const cmp = function (a, b) {
      return (a == null || b == null) ? "" : (a >= b ? "快 " : "慢 ")
        + (Math.abs(a - b) * 100).toFixed(2) + " 个百分点";
    };
    const pc2 = function (x) { return x == null ? "—" : (x * 100).toFixed(2) + "%"; };
    const gross = function (ph) {
      const r = g("is", "rev", ph) != null ? g("is", "rev", ph) : (ph === "prev" ? revp : rev);
      const c = ph === "prev" ? costp : cost;
      return (r && c != null) ? 1 - c / r : null;
    };
    const key = rowkey.split(".")[1];
    const L = [];
    const push = function (x) { if (x) L.push(x); };

    /* 应收账款附注里的坏账准备，只有能与表内净额对上才用 */
    const arProv = function () {
      const comp = (d && d.composition && d.composition.status === "found") ? d.composition.rows : [];
      const prov = comp.find(function (x) { return /坏账准备/.test(x.label || ""); });
      const orig = comp.find(function (x) { return /^应收账款$/.test((x.label || "").trim()); });
      const net = g("bs", "ar"), netp = g("bs", "ar", "prev");
      if (!prov || !orig || prov.cur == null || orig.cur == null || !net) return null;
      if (Math.abs(orig.cur - Math.abs(prov.cur) - net) > Math.abs(net) * 0.01) return null;
      const np = (prov.prev != null && orig.prev != null) ? Math.abs(prov.prev) / orig.prev : null;
      return { amt: Math.abs(prov.cur), ratio: Math.abs(prov.cur) / orig.cur, prev: np, net: net, netp: netp };
    };
    /* 有息负债口径：短期借款 + 一年内到期非流动负债 */
    const shortDebt = function (ph) {
      const a = ab("bs", "st_loan", ph), b = ab("bs", "noncur_1y_l", ph);
      return (a == null && b == null) ? null : (a || 0) + (b || 0);
    };

    switch (key) {
      case "cash": {
        const v = g("bs", "cash"), p = g("bs", "cash", "prev");
        push("货币资金 " + qy(v) + "，" + mv(v, p) + "；占总资产 " + sh(v, g("bs", "assets_total"))
          + "（上期 " + sh(p, g("bs", "assets_total", "prev")) + "）。");
        const sd = shortDebt(), sdp = shortDebt("prev"), lt = g("bs", "lt_loan");
        if (v != null && sd != null) {
          push("一年内要还的有息负债 " + qy(sd) + "（短期借款 " + qy(ab("bs", "st_loan"))
            + " ＋ 一年内到期非流动负债 " + qy(ab("bs", "noncur_1y_l")) + "），现金覆盖 "
            + r2(v, sd).toFixed(2) + " 倍" + (sdp != null ? "，上年为 " + r2(p, sdp).toFixed(2) + " 倍" : "")
            + (lt != null ? "；长期借款 " + qy(lt) + "、同比" + mv(lt, g("bs", "lt_loan", "prev")) : "") + "。");
        }
        const ii = g("is", "interest_inc");
        if (ii != null && v != null && p != null) {
          const avg = (v + p) / 2;
          push("利息收入 " + qy(ii) + " ÷ 两期平均货币资金 " + qy(avg) + " ＝ " + pc2(ii / avg)
            + "，可粗看成存款收益率；有财务公司的公司，利息收入还含贷款与拆借利息，不能直接当存款利率。");
        }
        const ocf = g("cf", "ocf"), ni = g("cf", "cash_net_inc");
        if (ocf && ni != null) {
          push("经营现金流 " + qy(ocf) + "，现金及现金等价物只净增 " + qy(ni) + "——"
            + pc2(ni / ocf) + " 的经营现金留在账上，其余被投资、筹资与分红用掉。");
        }
        res.gap = "受限资金与活期/定期/境外存放结构（只在附注）";
        break;
      }
      case "tfa": {
        const v = g("bs", "tfa"), p = g("bs", "tfa", "prev"), cash = g("bs", "cash");
        push("交易性金融资产 " + qy(v) + "，" + mv(v, p) + "，占总资产 " + sh(v, g("bs", "assets_total")) + "。");
        if (cash != null && v != null && p != null) {
          const sum = cash + v, sump = (g("bs", "cash", "prev") || 0) + p;
          push("与货币资金合计 " + qy(sum) + "，" + mv(sum, sump) + "；理财与存款一增一减时，"
            + "这种搬动本身不改变现金总量，表内分不出是赎回还是新买。");
        }
        res.gap = "理财/结构性存款/债券的占比、公允价值变动的来源";
        break;
      }
      case "notes": {
        const v = g("bs", "notes"), p = g("bs", "notes", "prev");
        push("应收票据 " + qy(v) + "，" + mv(v, p) + "，占总资产 " + sh(v, g("bs", "assets_total")) + "。");
        const all = (v || 0) + (g("bs", "ar") || 0) + (g("bs", "fin_recv") || 0);
        const allp = (p || 0) + (g("bs", "ar", "prev") || 0) + (g("bs", "fin_recv", "prev") || 0);
        push("与应收账款、应收款项融资合计 " + qy(all) + "，" + mv(all, allp)
          + "——票据只是回款形式，三项合看才不会被「应收票据换成应收账款」误导。");
        res.gap = "票据前五名集中度、期后兑付情况与贴现利率。";
        res.next = "看票据前五名集中度、期后兑付与贴现利率。";
        break;
      }
      case "fin_recv": {
        const v = g("bs", "fin_recv"), p = g("bs", "fin_recv", "prev");
        push("应收款项融资 " + qy(v) + "，" + mv(v, p) + "，占总资产 " + sh(v, g("bs", "assets_total")) + "。");
        const notes = g("bs", "notes");
        push("与应收票据合计 " + qy((v || 0) + (notes || 0)) + "，"
          + mv((v || 0) + (notes || 0), (p || 0) + (g("bs", "notes", "prev") || 0))
          + "；两者此消彼长通常只是票据分类换了位置。");
        res.gap = "公允价值计量下的估值依据。";
        break;
      }
      case "prepay": {
        const v = g("bs", "prepay"), p = g("bs", "prepay", "prev");
        push("预付款项 " + qy(v) + "，" + mv(v, p) + "，占总资产 " + sh(v, g("bs", "assets_total")) + "。");
        push("同期存货" + mv(g("bs", "inventory"), g("bs", "inventory", "prev")) + "、营业成本"
          + mv(cost, costp) + "——预付降而成本仍在增，说明采购没有靠提前垫款。");
        res.gap = "预付对象集中度与关联方、预付设备款对应的产能";
        break;
      }
      case "other_recv": {
        const v = g("bs", "other_recv"), p = g("bs", "other_recv", "prev");
        push("其他应收款 " + qy(v) + "，" + mv(v, p) + "，只占总资产 " + sh(v, g("bs", "assets_total")) + "。");
        push("与应收账款（" + qy(g("bs", "ar")) + "）相差 " + (g("bs", "ar") != null && v != null
          ? r2(g("bs", "ar"), v).toFixed(1) + " 倍" : "—") + "，体量上不构成资金占用问题。");
        res.gap = "往来款对象性质、关联方与押金保证金构成";
        break;
      }
      case "inventory": {
        const v = g("bs", "inventory"), p = g("bs", "inventory", "prev");
        push("存货 " + qy(v) + "，" + mv(v, p) + "；营业成本" + mv(cost, costp) + "，存货"
          + (cg(v, p) != null && cg(cost, costp) != null ? cmp(cg(v, p), cg(cost, costp)) : "") + "。");
        push("存货占总资产 " + sh(v, g("bs", "assets_total")) + "（上期 "
          + sh(p, g("bs", "assets_total", "prev")) + "），按营业成本算的周转天数约 "
          + (v && cost ? (v / cost * 365).toFixed(0) : "—") + " 天（上期 "
          + (p && costp ? (p / costp * 365).toFixed(0) : "—") + " 天）。");
        res.gap = "库龄结构、期后销售与在手订单";
        res.next = "看库龄结构、期后销售与在手订单，确认跌价准备是否充分。";
        break;
      }
      case "contract_asset": {
        const v = g("bs", "contract_asset"), p = g("bs", "contract_asset", "prev");
        const cl = g("bs", "contract_liab"), clp = g("bs", "contract_liab", "prev");
        push("合同资产 " + qy(v) + "，" + mv(v, p) + "；营业收入" + mv(rev, revp)
          + (cg(v, p) != null && cg(rev, revp) != null ? "，合同资产" + cmp(cg(v, p), cg(rev, revp)) : "")
          + "。");
        if (v != null && cl) {
          push("合同负债 " + qy(cl) + "，" + mv(cl, clp) + "；合同资产只有合同负债的 "
            + sh(v, cl) + "（上期 " + sh(p, clp) + "），先收钱后交付的比重"
            + (r2(v, cl) != null && r2(p, clp) != null && r2(v, cl) < r2(p, clp) ? "在上升" : "在下降") + "。");
        }
        push("占总资产 " + sh(v, g("bs", "assets_total")) + "，对资产结构影响很小；"
          + "但它是「已干完活、还没到收款节点」的钱，增减方向就是结算节奏的方向。");
        res.gap = "账龄与验收周期（附注未单列）";
        break;
      }
      case "contract_liab": {
        const v = g("bs", "contract_liab"), p = g("bs", "contract_liab", "prev");
        const ca = g("bs", "contract_asset"), cap = g("bs", "contract_asset", "prev");
        push("合同负债 " + qy(v) + "，" + mv(v, p) + "，是营业收入增速（" + pc2(cg(rev, revp)) + "）的 "
          + (cg(v, p) != null && cg(rev, revp) ? (cg(v, p) / cg(rev, revp)).toFixed(1) + " 倍" : "—")
          + "；占收入 " + sh(v, rev) + "（上期 " + sh(p, revp) + "）。");
        if (ca != null) {
          push("合同资产 / 合同负债 ＝ " + sh(ca, v) + "（上期 " + sh(cap, p) + "）——预收增长"
            + (r2(ca, v) != null && r2(cap, p) != null && r2(ca, v) < r2(cap, p)
              ? "不是靠少结算，是真的多收了钱" : "伴随已完工未结算同步增加") + "。");
        }
        push("合同负债相当于 " + (v && rev ? (v / rev * 365).toFixed(0) : "—") + " 天的营业收入"
          + "（上期 " + (p && revp ? (p / revp * 365).toFixed(0) : "—") + " 天），是已经收钱、还没交货的部分。");
        res.gap = "账龄、上年预收在本期结转的收入";
        break;
      }
      case "ar": {
        const v = g("bs", "ar"), p = g("bs", "ar", "prev");
        push("应收账款 " + qy(v) + "，" + mv(v, p) + "；营业收入" + mv(rev, revp)
          + (cg(v, p) != null && cg(rev, revp) != null ? "，应收" + cmp(cg(v, p), cg(rev, revp)) : "")
          + "；占收入 " + sh(v, rev) + "（上期 " + sh(p, revp) + "）。");
        const all = (v || 0) + (g("bs", "notes") || 0) + (g("bs", "fin_recv") || 0);
        const allp = (p || 0) + (g("bs", "notes", "prev") || 0) + (g("bs", "fin_recv", "prev") || 0);
        push("把应收票据、应收款项融资一起算进来，三项合计 " + qy(all) + "，" + mv(all, allp) + "。");
        const cs = g("cf", "cash_sales"), csp = g("cf", "cash_sales", "prev");
        if (cs != null && rev) {
          const rc = r2(cs, rev), rcp = r2(csp, revp);
          push("收现比 " + sh(cs, rev) + "（上期 " + sh(csp, revp) + "）＝销售收现 " + qy(cs)
            + " ÷ 营业收入 " + qy(rev) + "；" + (rc != null && rcp != null && cg(rev, revp) != null && cg(v, p) != null
              ? (cg(v, p) > cg(rev, revp) && rc >= rcp
                ? "应收跑得比收入快，收现比却没降——回款没有同步变慢"
                : rc >= rcp ? "收现比在改善" : "收现比下降，与应收占用增加方向一致")
              : "上期数不全，无法比较") + "。");
        }
        const pr = arProv();
        if (pr) {
          push("附注里坏账准备 " + qy(pr.amt) + "，占应收账款原值 " + pc2(pr.ratio)
            + "（上期 " + pc2(pr.prev) + "），计提比例" + (pr.prev != null && pr.ratio < pr.prev ? "略降" : "未降") + "。");
        }
        res.gap = "前五名客户集中度、关联方占比与期后回款";
        res.next = "看前五名客户集中度、关联方占比与期后回款。";
        break;
      }
      case "fa": {
        const v = g("bs", "fa"), p = g("bs", "fa", "prev"), capex = ab("cf", "capex");
        push("固定资产 " + qy(v) + "，" + mv(v, p) + "；资本开支 " + qy(capex)
          + "，相当于期末固定资产的 " + sh(capex, v) + "。");
        push("在建工程 " + qy(g("bs", "cip")) + "（" + mv(g("bs", "cip"), g("bs", "cip", "prev"))
          + "），与固定资产" + (cg(g("bs", "cip"), g("bs", "cip", "prev")) != null && cg(v, p) != null
            ? "同向，产能还在投" : "方向不一致") + "。");
        res.gap = "折旧年限与残值率是否变更、产能利用率";
        break;
      }
      case "cip": {
        const v = g("bs", "cip"), p = g("bs", "cip", "prev"), capex = ab("cf", "capex");
        push("在建工程 " + qy(v) + "，" + mv(v, p) + "，相当于当年资本开支（" + qy(capex) + "）的 "
          + sh(v, capex) + "。");
        push("固定资产 " + qy(g("bs", "fa")) + "，" + mv(g("bs", "fa"), g("bs", "fa", "prev"))
          + "——在建与转固的节奏决定折旧什么时候开始压利润。");
        res.gap = "项目明细、预算进度与转固时点。";
        break;
      }
      case "intangible": {
        const v = g("bs", "intangible"), p = g("bs", "intangible", "prev");
        const gw = g("bs", "goodwill"), eq = g("bs", "equity_parent") || g("bs", "equity_total");
        push("无形资产 " + qy(v) + "，" + mv(v, p) + "，占总资产 " + sh(v, g("bs", "assets_total")) + "。");
        if (gw != null && eq) {
          push("与商誉合计 " + qy(v + gw) + "，相当于归母权益的 " + sh(v + gw, eq)
            + "；这两项不产生现金，只有摊销与减值会进利润。");
        }
        res.gap = "土地使用权占多少、摊销年限，以及外购与自研的比例。";
        break;
      }
      case "goodwill": {
        const v = g("bs", "goodwill"), p = g("bs", "goodwill", "prev");
        const eq = g("bs", "equity_parent") || g("bs", "equity_total");
        const npp = g("is", "np_parent") || nprof;
        push("商誉 " + qy(v) + "，" + mv(v, p) + "，占归母权益 " + sh(v, eq)
          + "（上期 " + sh(p, g("bs", "equity_parent", "prev") || g("bs", "equity_total", "prev")) + "）。");
        if (npp) {
          push("商誉相当于归母净利润的 " + r2(v, npp).toFixed(2) + " 倍——减值一次就能吃掉这么多年利润，"
            + "但它不影响经营现金流。");
        }
        res.gap = "减值测试的增长率、折现率假设与资产组划分。";
        break;
      }
      case "st_loan": {
        const v = ab("bs", "st_loan"), p = ab("bs", "st_loan", "prev");
        const sd = shortDebt(), sdp = shortDebt("prev"), cash = g("bs", "cash");
        push("短期借款 " + qy(v) + "，" + mv(v, p) + "；加一年内到期非流动负债 " + qy(ab("bs", "noncur_1y_l"))
          + "，一年内有息负债 " + qy(sd) + "（上期 " + qy(sdp) + "）。");
        if (cash && sd) {
          push("货币资金 " + qy(cash) + "，覆盖 " + r2(cash, sd).toFixed(2)
            + " 倍；长期借款 " + qy(ab("bs", "lt_loan")) + "，" + mv(ab("bs", "lt_loan"), ab("bs", "lt_loan", "prev"))
            + "——长短期结构" + (cg(sd, sdp) != null && cg(ab("bs", "lt_loan"), ab("bs", "lt_loan", "prev")) != null
              && cg(sd, sdp) > cg(ab("bs", "lt_loan"), ab("bs", "lt_loan", "prev")) ? "在往一年内挪" : "没有明显短期化") + "。");
        }
        res.gap = "借款利率、担保方式与信用/抵押的结构。";
        break;
      }
      case "lt_loan": {
        const v = ab("bs", "lt_loan"), p = ab("bs", "lt_loan", "prev");
        const sd = shortDebt(), sdp = shortDebt("prev");
        push("长期借款 " + qy(v) + "，" + mv(v, p) + "；一年内有息负债 " + qy(sd) + "（上期 " + qy(sdp) + "）。");
        push("有息负债里一年内到期的占 " + sh(sd, (sd || 0) + (v || 0)) + "（上期 "
          + sh(sdp, (sdp || 0) + (p || 0)) + "）。");
        res.gap = "固定/浮动利率比例与到期分布。";
        break;
      }
      case "ap": {
        const v = g("bs", "ap"), p = g("bs", "ap", "prev");
        push("应付账款 " + qy(v) + "，" + mv(v, p) + "；营业成本" + mv(cost, costp)
          + (cg(v, p) != null && cg(cost, costp) != null ? "，应付" + cmp(cg(v, p), cg(cost, costp)) : "")
          + "。按营业成本算的付款天数约 " + (v && cost ? (v / cost * 365).toFixed(0) : "—")
          + " 天（上期 " + (p && costp ? (p / costp * 365).toFixed(0) : "—") + " 天）。");
        const npay = g("bs", "notes_pay");
        if (npay != null) {
          push("应付票据 " + qy(npay) + "，" + mv(npay, g("bs", "notes_pay", "prev"))
            + "——票据与赊账一减一增时，本质是结算方式换了，总占用没差那么多。");
        }
        const ocf = g("cf", "ocf");
        if (ocf && nprof) {
          push("经营现金流 " + qy(ocf) + " ÷ 净利润 " + qy(nprof) + " ＝ " + r2(ocf, nprof).toFixed(2)
            + "，占用上游是净现比高于 1 的一部分原因。");
        }
        res.gap = "逾期账款明细与票据结算的比例。";
        res.next = "看逾期账款明细与票据结算比例，并对照现金流的「经营性应付项目增加」。";
        break;
      }
      case "payroll": {
        const v = g("bs", "payroll"), p = g("bs", "payroll", "prev");
        const paid = ab("cf", "pay_staff"), paidp = ab("cf", "pay_staff", "prev");
        push("应付职工薪酬 " + qy(v) + "，" + mv(v, p) + "；实际支付给职工的现金 " + qy(paid)
          + "，" + mv(paid, paidp) + "。");
        push("期末未付的部分相当于全年支付额的 " + sh(v, paid) + "（上期 " + sh(p, paidp)
          + "）——年底计提、次年发放的奖金会让这个数在年末偏高。");
        res.gap = "员工人数与人均薪酬";
        break;
      }
      case "tax_pay": {
        const v = g("bs", "tax_pay"), p = g("bs", "tax_pay", "prev");
        const tax = ab("is", "income_tax"), taxp = ab("is", "income_tax", "prev");
        push("应交税费 " + qy(v) + "，" + mv(v, p) + "；利润表所得税费用 " + qy(tax) + "，" + mv(tax, taxp) + "。");
        push("期末应交税费相当于当年所得税费用的 " + sh(v, tax) + "（上期 " + sh(p, taxp)
          + "）——比例下降说明税款结清得更快，但应交税费里还含增值税等，不只是所得税。");
        res.gap = "增值税留抵与待抵扣进项。";
        break;
      }
      case "rev": {
        const v = g("is", "rev"), p = g("is", "rev", "prev");
        const revTotal = g("is", "rev_total");
        push("营业收入 " + qy(v) + "，" + mv(v, p) + "；营业总收入 " + (revTotal == null ? "未解析到该行" : qy(revTotal))
          + (revTotal != null && v != null ? "，差额 " + qy(revTotal - v) + " 来自利息收入与手续费及佣金收入（财务公司口径）。" : "。"));
        push("毛利率 " + pc2(gross()) + "（上期 " + pc2(gross("prev")) + "），"
          + "成本" + cmp(cg(cost, costp), cg(v, p)) + "。");
        const cs = g("cf", "cash_sales");
        if (cs != null) push("销售收现 " + qy(cs) + "，收现比 " + sh(cs, v) + "（上期 " + sh(g("cf", "cash_sales", "prev"), p) + "）。");
        res.gap = "分产品、分地区收入与前五大客户。";
        break;
      }
      case "cost": {
        const v = ab("is", "cost");
        push("营业成本 " + qy(v) + "，" + mv(v, costp) + "；营业收入" + mv(rev, revp)
          + (cg(v, costp) != null && cg(rev, revp) != null ? "，成本" + cmp(cg(v, costp), cg(rev, revp)) : "")
          + "。");
        push("毛利率 " + pc2(gross()) + "（上期 " + pc2(gross("prev")) + "），变动 "
          + (gross() != null && gross("prev") != null
            ? pp(gross() - gross("prev")) : "—") + "。");
        res.gap = "分产品成本与原材料价格向成本的传导。";
        break;
      }
      case "selling": {
        const v = ab("is", "selling"), p = ab("is", "selling", "prev");
        push("销售费用 " + qy(v) + "，" + mv(v, p) + "；营业收入" + mv(rev, revp)
          + (cg(v, p) != null && cg(rev, revp) != null ? "，费用" + cmp(cg(v, p), cg(rev, revp)) : "") + "。");
        push("销售费用率 " + sh(v, rev) + "（上期 " + sh(p, revp) + "），"
          + (gross() != null && gross("prev") != null
            ? "毛利率同期 " + pp(gross() - gross("prev")) + "——毛利改善有多少被销售投入吃掉，看这两个数就够。" : ""));
        res.gap = "广告宣传费与人工成本的拆分。";
        break;
      }
      case "admin": {
        const v = ab("is", "admin"), p = ab("is", "admin", "prev");
        push("管理费用 " + qy(v) + "，" + mv(v, p) + "；管理费用率 " + sh(v, rev) + "（上期 " + sh(p, revp) + "）。");
        const rd = ab("is", "rd");
        if (rd != null) push("研发费用 " + qy(rd) + "是管理费用的 " + r2(rd, v).toFixed(2) + " 倍，两项合计占收入 "
          + sh((v || 0) + (rd || 0), rev) + "。");
        res.gap = "职工薪酬与折旧摊销的拆分。";
        break;
      }
      case "rd": {
        const v = ab("is", "rd"), p = ab("is", "rd", "prev");
        push("研发费用 " + qy(v) + "，" + mv(v, p) + "；研发费用率 " + sh(v, rev) + "（上期 " + sh(p, revp) + "）。");
        push("同期营业收入" + mv(rev, revp) + (cg(v, p) != null && cg(rev, revp) != null
          ? "，研发" + cmp(cg(v, p), cg(rev, revp)) : "") + "。");
        res.gap = "研发人员数量与资本化比例（资本化会同时抬高利润与资产）。";
        break;
      }
      case "finance_exp": {
        const v = ab("is", "finance_exp"), p = ab("is", "finance_exp", "prev");
        const ii = g("is", "interest_inc"), ie = ab("is", "interest_exp"), cash = g("bs", "cash");
        push("财务费用 " + qy(v) + "，" + mv(v, p) + "，占收入 " + sh(v, rev) + "。");
        if (ii != null && ie != null) {
          push("其中利息收入 " + qy(ii) + "、利息支出 " + qy(ie) + "，利息收支净额为 "
            + qy(ii - ie) + "；存款利息覆盖利息支出 " + r2(ii, ie).toFixed(1) + " 倍"
            + (cash ? "，期末货币资金 " + qy(cash) : "") + "。");
        }
        res.gap = "汇兑损益方向与外币敞口";
        break;
      }
      case "other_income": {
        const v = g("is", "other_income"), p = g("is", "other_income", "prev");
        push("其他收益 " + qy(v) + "，" + mv(v, p) + "，占营业利润 " + sh(v, g("is", "op_profit")) + "。");
        push("剔除这一项后营业利润 " + qy(g("is", "op_profit") != null ? g("is", "op_profit") - v : null)
          + "，同比" + mv(g("is", "op_profit") != null ? g("is", "op_profit") - v : null,
            g("is", "op_profit", "prev") != null && p != null ? g("is", "op_profit", "prev") - p : null) + "。");
        res.gap = "补助明细与可持续性";
        break;
      }
      case "invest_income": {
        const v = g("is", "invest_income"), p = g("is", "invest_income", "prev");
        push("投资收益 " + qy(v) + "，" + mv(v, p) + "，占利润总额 " + sh(v, g("is", "total_profit")) + "。");
        push("与营业利润（" + qy(g("is", "op_profit")) + "）相比体量很小，"
          + (cg(v, p) != null ? "但同比" + mv(v, p) + "，波动远大于主业" : "") + "。");
        res.gap = "权益法收益与处置收益各占多少。";
        break;
      }
      case "fv_change": {
        const v = g("is", "fv_change"), p = g("is", "fv_change", "prev");
        push("公允价值变动收益 " + qy(v) + "，上期 " + qy(p) + "，占利润总额 " + sh(v, g("is", "total_profit")) + "。");
        push("这一项随市场波动、不产生当期现金，看利润增速时要单独剔出来。");
        res.gap = "来自交易性金融资产还是投资性房地产。";
        break;
      }
      case "credit_impair": {
        const v = ab("is", "credit_impair"), p = ab("is", "credit_impair", "prev");
        push("信用减值损失 " + qy(v) + "，" + mv(v, p) + "，占营业利润 " + sh(v, g("is", "op_profit")) + "。");
        push("应收账款 " + mv(g("bs", "ar"), g("bs", "ar", "prev")) + "，计提"
          + (cg(v, p) != null && cg(g("bs", "ar"), g("bs", "ar", "prev")) != null
            ? cmp(cg(v, p), cg(g("bs", "ar"), g("bs", "ar", "prev"))) : "")
          + "——计提跑得比应收快，说明账龄在往长的方向走。");
        res.gap = "计提比例与转回金额。";
        break;
      }
      case "asset_impair": {
        const v = ab("is", "asset_impair"), p = ab("is", "asset_impair", "prev");
        push("资产减值损失 " + qy(v) + "，" + mv(v, p) + "，占营业利润 " + sh(v, g("is", "op_profit")) + "。");
        push("商誉 " + qy(g("bs", "goodwill")) + "、存货 " + qy(g("bs", "inventory"))
          + "——减值提在哪一项，附注才说得清；表内只有一个合计。");
        res.gap = "商誉/存货/固定资产各自计提额、减值测试假设";
        break;
      }
      case "tax_surcharge": {
        const v = ab("is", "tax_surcharge"), p = ab("is", "tax_surcharge", "prev");
        push("税金及附加 " + qy(v) + "，" + mv(v, p) + "，占收入 " + sh(v, rev) + "（上期 " + sh(p, revp) + "）。");
        push("这一项含消费税、城建税、房产税等，与增值税不同，不随收入等比例变化。");
        res.gap = "各税种明细。";
        break;
      }
      case "ocf": {
        const v = g("cf", "ocf"), p = g("cf", "ocf", "prev");
        push("经营现金流 " + qy(v) + "，" + mv(v, p) + "；净利润 " + qy(nprof) + "，" + mv(nprof, nprofp)
          + "——净现比 " + r2(v, nprof).toFixed(2) + "（上期 " + r2(p, nprofp).toFixed(2) + "）。");
        const cs = g("cf", "cash_sales"), cs0 = g("cf", "cash_sales", "prev");
        const buy = ab("cf", "buy_goods"), buy0 = ab("cf", "buy_goods", "prev");
        if (cs != null && buy != null) {
          push("销售收现 " + qy(cs) + "（" + mv(cs, cs0) + "），购买商品付现 " + qy(buy)
            + "（" + mv(buy, buy0) + "）——收入在增、采购付现没同步增，两头都在放现金。");
        }
        const capex = ab("cf", "capex"), div = ab("cf", "dividend_pay");
        if (capex != null) {
          push("减资本开支 " + qy(capex) + " 后自由现金流 " + qy(v - capex)
            + (div ? "，再减分红付现 " + qy(div) + " 还剩 " + qy(v - capex - div) : "") + "。");
        }
        res.gap = "补充资料里的折旧摊销、应收应付等调节项";
        break;
      }
      case "capex": {
        const v = ab("cf", "capex"), p = ab("cf", "capex", "prev");
        const ocf = g("cf", "ocf");
        push("资本开支 " + qy(v) + "，" + mv(v, p) + "，占经营现金流 " + sh(v, ocf) + "；自由现金流 "
          + qy(ocf != null ? ocf - v : null) + "。");
        push("固定资产 " + qy(g("bs", "fa")) + "（" + mv(g("bs", "fa"), g("bs", "fa", "prev"))
          + "）、在建工程 " + qy(g("bs", "cip")) + "（" + mv(g("bs", "cip"), g("bs", "cip", "prev"))
          + "）——花的钱少于资产增量时，差额来自在建转固或并购。");
        res.gap = "维持性支出与扩张性支出的拆分。";
        break;
      }
      case "np_parent": {
        const v = g("is", "np_parent") || nprof, p = g("is", "np_parent", "prev") || nprofp;
        push("归母净利润 " + qy(v) + "，" + mv(v, p) + "；净利润 " + qy(nprof)
          + "，少数股东损益 " + qy(g("is", "minority_pl")) + "，归母占 " + sh(v, nprof) + "。");
        push("净利率 " + sh(v, rev) + "（上期 " + sh(p, revp) + "）；毛利率 " + pc2(gross())
          + "（上期 " + pc2(gross("prev")) + "）——毛利到净利之间，被费用率与税率吃掉多少，看收支拆解图。");
        res.gap = "非经常性损益明细（扣非口径）。";
        break;
      }
      default: {
        /* 补充资料是净利润的调节表，已经在「三表联动」里拆过，这里不再重复 */
        if (rowkey.indexOf("cfs.") === 0) break;
        const row = srow(P, rowkey.split(".")[0], key);
        if (row && row.cur != null) {
          const ta = g("bs", "assets_total");
          const isTotal = /(_total|total)$/.test(key) || /合计|总计/.test(row.name || "");
          if (isTotal) {
            push(row.name + " " + qy(row.cur) + "，" + mv(row.cur, row.prev)
              + (rowkey.indexOf("bs.") === 0 ? "，占总资产 " + sh(row.cur, ta) : "") + "。");
          } else {
            push(row.name + " " + qy(row.cur) + "，" + mv(row.cur, row.prev)
              + (rowkey.indexOf("bs.") === 0 ? "，占总资产 " + sh(row.cur, ta) : "")
              + (rowkey.indexOf("is.") === 0 ? "，占营业收入 " + sh(row.cur, rev) : "") + "。");
            res.gap = "附注明细（表内只有一行）";
          }
        }
      }
    }
    /* 增量判断：把两列数字合成一句结论，并指出下一步该看什么 */
    const gr = function (s, k) { return cg(g(s, k), g(s, k, "prev")); };
    const revG = cg(rev, revp), costG = cg(cost, costp);
    if (key === "contract_asset") {
      const gv = gr("bs", "contract_asset"), gc = gr("bs", "contract_liab");
      if (gv != null && gc != null) {
        res.soWhat = gv < 0 && gc > 0
          ? "合同资产在降、合同负债在增，两个方向同时出现：结算条款在往「先收钱、后交付」挪，不是项目延期堆积。"
          : gv > 0 && revG != null && gv > revG
            ? "合同资产涨得比收入快，已完工未结算的部分在堆积，收入确认领先于收款。"
            : "合同资产与收入增速接近，结算节奏没有明显变化。";
        res.next = "看附注合同资产的账龄与减值准备：一年以内占比上升、减值没有明显增加，才能确认是结算加快而不是回款变差。";
      }
    } else if (key === "contract_liab") {
      const gc = gr("bs", "contract_liab");
      if (gc != null && revG != null) {
        res.soWhat = gc > revG * 1.5
          ? "预收增速远高于收入，短期收入有支撑；但渠道压货与返利政策变化也会造成同样的数字，先别当成需求变强。"
          : gc < 0
            ? "合同负债在下降，说明前期预收在本期结转成收入，往后可结转的预收变少，收入的「蓄水池」在下降。"
            : "合同负债与收入同向增长，预收没有明显异常。";
        res.next = "看附注合同负债的账龄，以及上年预收在本期结转了多少收入。";
      }
    } else if (key === "ar") {
      const ga = gr("bs", "ar"), rc = r2(g("cf", "cash_sales"), rev), rcp = r2(g("cf", "cash_sales", "prev"), revp);
      if (ga != null && revG != null) {
        res.soWhat = ga > revG && rc != null && rcp != null && rc >= rcp
          ? "应收跑得比收入快，但收现比没有下降：增量主要来自销售规模，不是放宽信用政策。"
          : ga > revG && rc != null && rcp != null
            ? "应收与收现比同向恶化，回款质量在下降，利润的现金支撑变弱。"
            : ga < 0
              ? "应收在收缩，回款快于收入增长，信用政策偏紧或客户结构在改善。"
              : "应收与收入基本同步，账期没有明显变化。";
        res.next = "看前五名客户集中度、关联方占比与期后回款。";
      }
    } else if (key === "inventory") {
      const gi = gr("bs", "inventory");
      if (gi != null && costG != null) {
        res.soWhat = gi < costG
          ? "存货涨得比成本慢，处在去库存阶段，存货没有积压；毛利率改善不是靠囤货摊薄成本。"
          : "存货涨得比成本快，周转在放慢；要么是为后续订单备货，要么是需求不及预期导致的积压，两者要靠订单与跌价准备区分。";
        res.next = "看库龄结构、期后销售与在手订单，确认跌价准备是否充分。";
      }
    } else if (key === "ap") {
      const gp = gr("bs", "ap"), np2 = gr("bs", "notes_pay");
      if (gp != null && costG != null) {
        res.soWhat = gp > costG
          ? "应付涨得比成本快，付款周期在拉长；经营现金流的改善有一部分来自占用上游资金，这部分不可持续。"
          : "应付没有跑在成本前面，没有靠拖供应商来改善现金流。";
        if (np2 != null && np2 < 0) res.soWhat += "应付票据在降、应付账款在增，结算方式从票据转成了赊账。";
        res.next = "看逾期账款明细与票据结算比例，并对照现金流的「经营性应付项目增加」。";
      }
    } else if (key === "cash") {
      const gc = gr("bs", "cash"), ii = g("is", "interest_inc");
      if (gc != null) {
        res.soWhat = gc > 0.2
          ? "现金大幅增加，但存款收益率只有 " + pc2(ii / ((g("bs", "cash") + g("bs", "cash", "prev")) / 2))
            + "：钱在账上还没找到投向，要分清是经营沉淀、融资留存还是处置回款。"
          : gc < -0.1
            ? "现金明显减少，先看是分红/回购、还是偿还借款，再判断是不是经营失血。"
            : "现金规模基本稳定，变动不是本期的主要矛盾。";
        res.next = "看现金流量表的三段净额：经营为正、投资为负是扩张，筹资为负是回报股东或还债。";
      }
    } else if (key === "ocf") {
      const ratio = r2(g("cf", "ocf"), nprof);
      const cs2 = g("cf", "cash_sales"), buy = ab("cf", "buy_goods");
      if (ratio != null) {
        res.soWhat = ratio >= 1.2
          ? "净现比 " + ratio.toFixed(2) + "，利润有现金支撑；但要拆开看增量来自多收钱还是少付钱，两者可持续性不同。"
          : ratio > 0
            ? "净现比 " + ratio.toFixed(2) + "，经营现金流低于净利润，差额沉淀在应收、存货或合同资产里。"
            : "经营现金流为负，利润没有转化为现金，先确认是季节性还是回款结构问题。";
        if (cs2 != null && buy != null) {
          res.next = "本期销售收现" + mv(cs2, g("cf", "cash_sales", "prev")) + "、购买商品付现" + mv(buy, ab("cf", "buy_goods"))
            + "；看补充资料里应收、存货、应付各自贡献了多少。";
        }
      }
    } else if (key === "fa" || key === "cip") {
      const gf = gr("bs", "fa"), capex2 = ab("cf", "capex");
      if (gf != null && capex2 != null) {
        res.soWhat = capex2 > (g("bs", "fa") || 0) * 0.08
          ? "资本开支相当于期末固定资产的 " + sh(capex2, g("bs", "fa")) + "，还在扩产；折旧会在随后几年逐步压成本，收入跟不上就会拖累周转率。"
          : "资本开支不大，主要是维持性投入，短期没有新增折旧压力。";
        res.next = "看在建工程转固的节奏与折旧年限是否变更（会计估计变更会直接影响利润）。";
      }
    } else if (key === "prepay") {
      const gpp = gr("bs", "prepay");
      if (gpp != null) {
        res.soWhat = gpp < 0
          ? "预付在降、成本仍在增，采购没有靠提前垫款；上游议价能力没有恶化。"
          : "预付在增，钱提前付给了上游；要么是为锁定产能/价格，要么是上游要求预付，两者对现金流的影响不同。";
        res.next = "看预付对象的集中度与关联方，以及预付设备款对应的是什么产能。";
      }
    } else if (key === "st_loan" || key === "lt_loan") {
      const gs = gr("bs", "st_loan"), gl2 = gr("bs", "lt_loan");
      if (gs != null && gl2 != null) {
        res.soWhat = gs < 0 && gl2 > 0
          ? "短期借款在降、长期借款在增，债务在长期化，短期偿付压力减轻，但利息成本可能上升。"
          : gs > gl2
            ? "短期借款增速高于长期借款，债务结构在短期化，滚续压力上升。"
            : "长短期结构基本稳定。";
        res.next = "看借款利率区间与到期分布，以及有没有抵押/担保限制。";
      }
    }

    res.list = L.slice(0, 4);
    return res;
  }

  /* 替读者翻附注：把二级科目两期数字算成结论，而不是留一句「下一步去看」 */
  function notesLook(d, title, baseCur, basePrev) {
    const comp = d && d.composition;
    if (!comp || comp.status !== "found" || !comp.rows || !comp.rows.length) return null;
    const norm = function (x) { return String(x || "").replace(/\s/g, ""); };
    const all = comp.rows.filter(function (r) {
      return r.cur != null && !/合计|小计|总计|余额$|原值/.test(r.label || "");
    });
    const self = all.find(function (r) { return title && norm(r.label) === norm(title); });
    const rows = all.filter(function (r) { return r !== self; });
    if (!rows.length) return null;
    const fallback = self && self.cur ? self.cur : (rows.reduce(function (a, r) { return a + Math.max(r.cur, 0); }, 0) || 1);
    const base = baseCur || fallback;
    const gp = function (a, b) { return (a == null || !b) ? null : a / b - 1; };
    const out = [];
    const pos = rows.filter(function (r) { return r.cur > 0; });
    const top = pos.slice().sort(function (a, b) { return b.cur - a.cur; })[0];
    if (top) {
      const base0 = basePrev || (self && self.prev ? self.prev : base);
      const g = gp(top.cur, top.prev), sh = top.cur / base, sh0 = (top.prev == null || !base0) ? null : top.prev / base0;
      out.push("最大项「" + top.label + "」占 " + (sh * 100).toFixed(1) + "%"
        + (sh0 == null ? "" : "（上期 " + (sh0 * 100).toFixed(1) + "%）")
        + (g == null ? "" : "，本身同比 " + (g >= 0 ? "+" : "(") + (Math.abs(g) * 100).toFixed(2) + (g >= 0 ? "%" : "%)")) + "。");
    }
    const prov = rows.find(function (r) { return /准备|减值/.test(r.label) && r.cur < 0; });
    const gross = self || rows.find(function (r) { return r.cur > 0 && !/准备|减值/.test(r.label); });
    if (prov && gross && gross.prev && gross.cur) {
      const rate = Math.abs(prov.cur) / gross.cur, rate0 = Math.abs(prov.prev || 0) / gross.prev;
      out.push("计提比例 " + (rate * 100).toFixed(2) + "%（上期 " + (rate0 * 100).toFixed(2) + "%），"
        + (Math.abs(rate - rate0) < 0.0005 ? "基本持平" : rate > rate0 ? "计提在收紧" : "计提在放松") + "。");
    }
    if (self && prov) {
      const g1 = gp(self.cur, self.prev), g2 = gp(Math.abs(prov.cur), Math.abs(prov.prev || 0));
      if (g1 != null && g2 != null) {
        out.push("准备本身 " + (g2 >= 0 ? "+" : "(") + (Math.abs(g2) * 100).toFixed(2) + (g2 >= 0 ? "%" : "%)")
          + "，科目本身 " + (g1 >= 0 ? "+" : "(") + (Math.abs(g1) * 100).toFixed(2) + (g1 >= 0 ? "%" : "%)")
          + (g2 < g1 ? "——计提没有跟上规模。" : "——计提快于规模。"));
      }
    } else if (rows.length >= 2) {
      const mv = rows.slice().sort(function (a, b) {
        return Math.abs(b.cur - (b.prev || 0)) - Math.abs(a.cur - (a.prev || 0));
      })[0];
      if (mv && mv !== top) {
        out.push("两期增量主要来自「" + mv.label + "」" + fmtQian(mv.cur - (mv.prev || 0)) + " 千元。");
      }
    }
    return { page: comp.printed, lines: out.slice(0, 3) };
  }

  /* 通用解读按本期方向筛选：本期下降就不展示「放大/备货」这类反方向假设；
     按分句判断，避免把「计提比例下降是信号」这类风险提示整句删掉 */
  function fitMeaningBy(text, chg) {
    if (!text) return "";
    if (chg == null || Math.abs(chg) < 0.01) return text;
    const UP = /^(放大|上升|增加|增长|走高|扩张|囤货|备货|占用上游)/;
    const DN = /^(下降|下滑|减少|萎缩|回落|收缩|少付)/;
    const out = [];
    text.split(/(?<=。)/).forEach(function (sent) {
      const kept = sent.split(/(?<=；)/).filter(Boolean).filter(function (c) {
        const t = c.replace(/^[，,；;：:\s]+/, "");
        if (/(若|如果|当|可能|通常|往往|一般|需要|信号|风险)/.test(t)) return true;
        return chg < 0 ? !UP.test(t) : !DN.test(t);
      });
      const s = kept.join("").trim();
      if (s) out.push(s);
    });
    const res = out.join("").trim();
    return res || text;
  }

  /* ============================================================ 年报里的原因
     全文检索年报正文/附注里的「变动原因」句，只展示原文与页码；
     年报没写就直说没写，不把推断包装成因果。 */
  const CAUSE_ALIAS = {
    "cf.ocf": ["经营活动产生的现金流量净额", "经营活动现金"],
    "cf.icf": ["投资活动产生的现金流量净额", "投资活动现金"],
    "cf.fcf": ["筹资活动产生的现金流量净额", "筹资活动现金"],
    "cf.capex": ["购建固定资产、无形资产和其他长期资产支付的现金", "购建固定资产"],
    "cf.cash_sales": ["销售商品、提供劳务收到的现金"],
    "cf.cash_end": ["现金及现金等价物"],
    "bs.cash": ["货币资金", "现金及现金等价物"],
    "bs.ar": ["应收账款", "应收款项"],
    "bs.notes": ["应收票据"],
    "bs.inventory": ["存货"],
    "bs.contract_liab": ["合同负债", "预收款项"],
    "bs.contract_asset": ["合同资产"],
    "bs.ap": ["应付账款"],
    "bs.prepay": ["预付款项"],
    "bs.fa": ["固定资产"],
    "bs.cip": ["在建工程"],
    "bs.goodwill": ["商誉"],
    "bs.st_loan": ["短期借款"],
    "bs.lt_loan": ["长期借款"],
    "bs.equity_total": ["所有者权益", "股东权益"],
    "is.rev": ["营业收入", "营业总收入"],
    "is.rev_total": ["营业总收入", "营业收入"],
    "is.cost": ["营业成本"],
    "is.selling": ["销售费用"],
    "is.admin": ["管理费用"],
    "is.rd": ["研发费用"],
    "is.op_profit": ["营业利润"],
    "is.net_profit": ["净利润"],
    "is.np_parent": ["归属于母公司股东的净利润", "归母净利润"],
    "is.tax_surcharge": ["税金及附加"],
    "is.invest_income": ["投资收益"],
    "is.asset_impair": ["资产减值损失", "信用减值损失"]
  };
  const CAUSE_CACHE = {};

  function causeQuery(rowkey, name) {
    const out = [];
    const add = function (x) {
      const s = String(x || "").replace(/[|]/g, " ").trim();
      if (s.length >= 2 && out.indexOf(s) < 0 && out.length < 3) out.push(s);
    };
    add(name);
    (CAUSE_ALIAS[rowkey] || []).forEach(add);
    return out.join("|");
  }

  function fetchCause(pid, q) {
    const key = pid + "|" + q;
    if (!CAUSE_CACHE[key]) {
      CAUSE_CACHE[key] = fetch("/api/cause?pack=" + encodeURIComponent(pid)
        + "&q=" + encodeURIComponent(q) + "&limit=3")
        .then(function (r) { return r.ok ? r.json() : { items: [] }; })
        .then(function (j) { return (j && j.items) || []; })
        .catch(function () { return []; });
    }
    return CAUSE_CACHE[key];
  }

  function causeBody(items, pid, hasComp) {
    if (!items.length) {
      return '<div class="dt-miss">年报正文与附注里都没有把这一项的变动写成原因句。'
        + (hasComp ? "能拿到的依据只有附注构成的两期数字（见「重点分析与情况概括」中的附注核对），再往下写就是推测。"
          : "这一项也没有可拆的附注构成，能确认的只有报表总额与增速。") + "</div>";
    }
    return items.map(function (it) {
      return '<div class="dt-quote"><p>' + esc(it.text) + "</p>"
        + '<button class="dt-quote-src" data-causepack="' + esc(pid) + '" data-causepage="' + it.pdfPage + '">'
        + "年报第 " + esc(it.printedPage || it.pdfPage) + " 页 · 看原文</button></div>";
    }).join("") + '<div class="cal-note">只摘年报原文，不改写；页码可点开对照原页。</div>';
  }

  function fillCause(pack, rowkey, name, d) {
    const box = $("#causeBox");
    if (!box || !pack) return;
    const q = causeQuery(rowkey, name);
    const hasComp = !!(d && d.composition && d.composition.status === "found");
    const paint = function (items) {
      if (S.detail !== rowkey) return;
      const b = $("#causeBox");
      if (!b) return;
      /* 年报没写原因句时整段不出现，不占版面 */
      if (!items.length) { b.remove(); return; }
      b.hidden = false;
      b.innerHTML = '<div class="dt-sec-h"><span class="dt-sec-t">年报怎么解释这一变动</span>'
        + '<span class="dt-sec-n">' + items.length + " 条原文 · 带页码</span></div>"
        + causeBody(items, pack.id, hasComp);
    };
    if (!q) { paint([]); return; }
    fetchCause(pack.id, q).then(paint);
  }

  function fillCmpCause(rowkey, packs) {
    const parts = rowkey.split(".");
    const got = new Array(packs.length).fill(null);
    let left = packs.length;
    packs.forEach(function (p, i) {
      if (!$("#cmpCause" + i)) { left--; return; }
      const r = rowOf(p, parts[0], parts[1]);
      const q = causeQuery(rowkey, r ? r.name : parts[1]);
      const paint = function (items) {
        got[i] = items;
        left--;
        if (S.cmpRow !== rowkey) return;
        const b = $("#cmpCause" + i);
        if (b) {
          b.innerHTML = items.length ? causeBody(items, p.id, false)
            : '<div class="dt-miss">这份年报的正文与附注里没有这一项的原因句；下方「为什么会这样」只给报表能算出的事实。</div>';
        }
        if (left === 0) paintSameCause(rowkey, got);
      };
      if (!q) { paint([]); return; }
      fetchCause(p.id, q).then(paint);
    });
  }

  /* 两家的原因句是否指向同一处：取原因从句的最长公共片段 */
  function sharedClause(texts) {
    const clauses = texts.map(function (t) {
      const m = String(t).match(/(?:主要系|主要由于|主要是因为|主要原因是|原因系|原因是|由于|得益于|因为)([^。；]+)/);
      return m ? m[1].trim() : "";
    });
    if (clauses.length < 2 || clauses.some(function (c) { return !c; })) return "";
    let best = "";
    for (let i = 0; i < clauses[0].length; i++) {
      for (let j = i + best.length + 1; j <= clauses[0].length; j++) {
        const sub = clauses[0].slice(i, j);
        if (clauses.every(function (c) { return c.indexOf(sub) >= 0; })) {
          if (sub.length > best.length) best = sub;
        } else break;
      }
    }
    return best.length >= 8 ? best.replace(/[，,]\s*$/, "") : "";
  }

  function paintSameCause(rowkey, got) {
    const box = $("#cmpCauseSame");
    if (!box || S.cmpRow !== rowkey) return;
    const texts = got.map(function (items) { return items && items.length ? items[0].text : ""; });
    if (texts.some(function (t) { return !t; })) { box.innerHTML = ""; return; }
    const same = sharedClause(texts);
    box.innerHTML = same
      ? "<p>两家年报把原因指向同一处：「" + esc(same) + "」——差异在幅度，不在方向。</p>"
      : "<p>两家年报给出的原因不同，各自原文见下。</p>";
  }

  async function openCausePage(pid, pno) {
    let pk = viewPack();
    if (!pk || pk.id !== pid) {
      try {
        if (!PEER[pid]) PEER[pid] = await fetchPackJson(pid);
        pk = PEER[pid];
      } catch (e) { return; }
    }
    S.detailCtx = pk;
    S.pdf.anchor = null;
    S.pdf.page = pno;
    renderPage();
    setRTab("page");
  }

  /* 账龄分析：结构占比、长账龄迁移、逾期说明，全部来自附注账龄表 */
  function agingHTML(d, row) {
    const ag = d && d.aging;
    if (!ag || ag.status === "missing") return "";
    const head = '<div class="dt-sec-h"><span class="dt-sec-t">账龄分析</span>'
      + '<span class="dt-sec-n">' + (ag.status === "text" ? "附注文字说明"
        : "附注第 " + ag.printed + " 页 · 两期对照") + "</span></div>";
    if (ag.status === "text") {
      return '<div class="dt-sec">' + head
        + '<div class="dt-quote"><p>' + esc(ag.overdueText || "附注未给账龄文字说明。") + "</p>"
        + (ag.anchor ? '<div class="dt-actions"><button class="btn tiny" data-anchor="'
          + esc(ag.anchor) + '">看附注原文</button></div>' : "") + "</div></div>";
    }
    const rows = ag.rows || [];
    const isShort = function (lab) { return /一\s*年\s*以\s*内|1\s*年\s*以\s*内/.test(lab || ""); };
    const within = rows.find(function (r) { return isShort(r.label); });
    const longRows = rows.filter(function (r) { return !isShort(r.label); });
    const sumShare = function (ph) {
      return longRows.reduce(function (a, r) { return a + (r[ph] || 0); }, 0);
    };
    const longCur = sumShare("curShare"), longPrev = sumShare("prevShare");
    const tot = ag.total || {};
    const totChg = (tot.cur && tot.prev) ? tot.cur / tot.prev - 1 : null;
    const longAmtCur = longRows.reduce(function (a, r) { return a + (r.cur || 0); }, 0);
    const longAmtPrev = longRows.reduce(function (a, r) { return a + (r.prev || 0); }, 0);
    const longChg = longAmtPrev ? longAmtCur / longAmtPrev - 1 : null;
    const ppFmt = function (v) {
      if (v == null || !isFinite(v)) return "—";
      const x = v * 100;
      return (x >= 0 ? "+" : "(") + Math.abs(x).toFixed(2) + (x >= 0 ? "pp" : "pp)");
    };
    const pts = [];
    if (within) {
      pts.push("一年以内占比 " + (within.curShare * 100).toFixed(2) + "%（上期 "
        + (within.prevShare * 100).toFixed(2) + "%，" + ppFmt(within.curShare - within.prevShare) + "）");
    }
    if (longRows.length) {
      pts.push("一年以上长账龄占比 " + (longCur * 100).toFixed(2) + "%（上期 "
        + (longPrev * 100).toFixed(2) + "%，" + ppFmt(longCur - longPrev) + "）；长账龄金额"
        + (longChg == null ? "—" : (longChg >= 0 ? "增 " : "降 ") + (Math.abs(longChg) * 100).toFixed(2) + "%")
        + (totChg == null ? "" : "，同期账龄总额" + (totChg >= 0 ? "增 " : "降 ")
          + (Math.abs(totChg) * 100).toFixed(2) + "%")
        + (longChg != null && totChg != null && longChg > totChg ? "，长账龄余额增速快于账龄总额。" : "。"));
    }
    /* 账龄总额是坏账准备前的账面余额，与报表净额的差就是坏账准备 */
    let grossNote = "";
    if (row && row.cur != null && tot.cur) {
      const prov = tot.cur - row.cur;
      grossNote = '<div class="cal-note">账龄总额 ' + fmtQian(tot.cur) + ' 千元为坏账准备前的账面余额，'
        + '报表净额 ' + fmtQian(row.cur) + ' 千元，差额 ' + fmtQian(prov) + ' 千元即坏账准备；'
        + "占比按账龄总额重新计算，不沿用印刷百分比。</div>";
    }
    return '<div class="dt-sec">' + head
      + '<table class="dt-tbl aging-tbl"><thead><tr><th>账龄</th><th class="n">本期金额</th>'
      + '<th class="n">占比</th><th class="n">上期金额</th><th class="n">占比</th>'
      + '<th class="n">占比变化</th></tr></thead><tbody>'
      + rows.map(function (r) {
          const dpp = (r.curShare != null && r.prevShare != null) ? r.curShare - r.prevShare : null;
          return '<tr><td>' + esc(r.label) + '</td>'
            + '<td class="n">' + fmtQian(r.cur) + '</td>'
            + '<td class="n">' + (r.curShare == null ? "—" : (r.curShare * 100).toFixed(2) + "%") + '</td>'
            + '<td class="n">' + fmtQian(r.prev) + '</td>'
            + '<td class="n">' + (r.prevShare == null ? "—" : (r.prevShare * 100).toFixed(2) + "%") + '</td>'
            + '<td class="n ' + (dpp == null ? "" : dpp >= 0 ? "rise" : "fall") + '">' + ppFmt(dpp) + "</td></tr>";
        }).join("")
      + '<tr class="sum"><td>合计（账面余额）</td><td class="n">' + fmtQian(tot.cur) + "</td>"
      + '<td class="n">100.00%</td><td class="n">' + fmtQian(tot.prev) + '</td><td class="n">100.00%</td><td class="n">—</td></tr>'
      + "</tbody></table>"
      + '<ul class="dt-fnd">' + pts.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>"
      + (ag.overdueText ? '<div class="dt-quote"><p>' + esc(ag.overdueText) + "</p></div>" : "")
      + grossNote
      + (ag.anchor ? '<div class="dt-actions"><button class="btn tiny" data-anchor="'
        + esc(ag.anchor) + '">看账龄原文</button></div>' : "")
      + "</div>";
  }

  /* ---------- 附注三表通用小工具：空值不显示成 0 ---------- */
  function qn(v) { return v == null ? "—" : fmtQian(v); }
  function qr(v) { return (v == null || !isFinite(v)) ? "—" : (v * 100).toFixed(2) + "%"; }
  function qchg(v) {
    if (v == null || !isFinite(v)) return "—";
    return (v >= 0 ? "+" : "(") + (Math.abs(v) * 100).toFixed(2) + (v >= 0 ? "%" : "%)");
  }

  /* 准备变动表：期初 → 计提/转回/核销/其他 → 期末（转回、核销以负数列示便于勾稽） */
  function moveTableHTML(mv, mvPrev) {
    if (!mv) return "";
    const defs = [
      ["期初余额", "open", 1],
      ["本期计提", "charge", 1],
      ["本期转回", "reversal", -1],
      ["本期转销 / 核销", "writeoff", -1],
      ["其他变动", "other", 1]
    ];
    const hasPrev = !!mvPrev && ["open", "charge", "reversal", "writeoff", "other", "close"]
      .some(function (k) { return mvPrev[k] != null; });
    const cell = function (v, sign) {
      if (v == null) return "—";
      return fmtQian(sign < 0 ? -Math.abs(v) : v);
    };
    let h = '<table class="dt-tbl aging-tbl"><thead><tr><th>准备变动</th><th class="n">本期</th>'
      + (hasPrev ? '<th class="n">上期</th>' : "") + "</tr></thead><tbody>";
    defs.forEach(function (r) {
      const a = mv[r[1]], b = hasPrev ? mvPrev[r[1]] : null;
      if (a == null && b == null) return;
      h += "<tr><td>" + r[0] + '</td><td class="n">' + cell(a, r[2]) + "</td>"
        + (hasPrev ? '<td class="n">' + cell(b, r[2]) + "</td>" : "") + "</tr>";
    });
    h += '<tr class="sum"><td>期末余额</td><td class="n">' + qn(mv.close) + "</td>"
      + (hasPrev ? '<td class="n">' + qn(mvPrev.close) + "</td>" : "") + "</tr></tbody></table>";
    return h;
  }

  /* 坏账准备计提结构：单项 vs 组合、明细、按账龄计提比例阶梯、准备变动 */
  function provisionHTML(d, row) {
    const pv = d && d.provision;
    if (!pv || pv.status !== "found") return "";
    const cur = pv.cur || {}, prev = pv.prev || {};
    const totC = cur.total, totP = prev.total;
    if (!totC && !totP) return "";
    const pts = [];
    const prevDet = prev.details || [];
    const findPrev = function (item, parent) {
      return prevDet.find(function (x) { return x.label === item.label && x.parent === parent; });
    };
    const line = function (lab, item, parent, sub, prevItem) {
      if (!item) return "";
      const p = prevItem || findPrev(item, parent);
      const dpp = (item.rate != null && p && p.rate != null) ? item.rate - p.rate : null;
      return "<tr" + (sub ? ' class="subrow"' : "") + "><td" + (sub ? ' class="ind"' : "") + ">"
        + (sub ? "其中：" : "") + esc(lab) + "</td>"
        + '<td class="n">' + qn(item.gross) + "</td>"
        + '<td class="n">' + qr(item.share) + "</td>"
        + '<td class="n">' + qn(item.prov) + "</td>"
        + '<td class="n">' + qr(item.rate) + "</td>"
        + '<td class="n">' + (p ? qr(p.rate) : "—") + "</td>"
        + '<td class="n ' + (dpp == null ? "" : dpp >= 0 ? "rise" : "fall") + '">' + pp(dpp) + "</td></tr>";
    };
    let rows = "";
    rows += line("按单项计提", cur.single, "single", false, prev.single);
    (cur.details || []).filter(function (x) { return x.parent === "single"; }).forEach(function (x) {
      rows += line(x.label, x, "single", true);
    });
    rows += line("按组合计提", cur.combo, "combo", false, prev.combo);
    (cur.details || []).filter(function (x) { return x.parent === "combo"; }).forEach(function (x) {
      rows += line(x.label, x, "combo", true);
    });
    const totDpp = (totC && totP && totC.rate != null && totP.rate != null) ? totC.rate - totP.rate : null;
    rows += '<tr class="sum"><td>合计</td><td class="n">' + qn(totC && totC.gross) + "</td>"
      + '<td class="n">' + (totC ? "100.00%" : "—") + "</td>"
      + '<td class="n">' + qn(totC && totC.prov) + "</td>"
      + '<td class="n">' + qr(totC && totC.rate) + "</td>"
      + '<td class="n">' + (totP ? qr(totP.rate) : "—") + "</td>"
      + '<td class="n ' + (totDpp == null ? "" : totDpp >= 0 ? "rise" : "fall") + '">' + pp(totDpp) + "</td></tr>";

    if (totC && cur.single && cur.combo) {
      const sShare = cur.single.gross / totC.gross, cShare = cur.combo.gross / totC.gross;
      const pS = (totP && prev.single && prev.combo) ? prev.single.gross / totP.gross : null;
      pts.push("按单项计提账面余额 " + fmtQian(cur.single.gross) + " 千元，占 " + qr(sShare)
        + (pS != null ? "（上期 " + qr(pS) + "，" + pp(sShare - pS) + "）" : "")
        + "；单项计提比例 " + qr(cur.single.rate) + "，组合计提比例 " + qr(cur.combo.rate) + "。");
      pts.push("按组合计提账面余额 " + fmtQian(cur.combo.gross) + " 千元，占 " + qr(cShare)
        + "；整体计提比例 " + qr(totC.rate)
        + (totDpp != null ? "（上期 " + qr(totP.rate) + "，" + pp(totDpp) + "）" : "") + "。");
    } else if (totC) {
      pts.push("坏账准备 " + fmtQian(totC.prov) + " 千元，占账面余额 " + qr(totC.rate)
        + (totDpp != null ? "（上期 " + qr(totP.rate) + "，" + pp(totDpp) + "）" : "") + "。");
    }
    if (cur.movement) {
      const mv = cur.movement, seg = [];
      if (mv.charge != null) seg.push("计提 " + fmtQian(mv.charge) + " 千元");
      if (mv.reversal != null) seg.push("转回 " + fmtQian(mv.reversal) + " 千元");
      if (mv.writeoff != null) seg.push("核销/转销 " + fmtQian(mv.writeoff) + " 千元");
      if (seg.length) pts.push("本期坏账准备变动：" + seg.join("、") + "，期末余额 " + fmtQian(mv.close) + " 千元。");
    }

    const ratesC = cur.agingRates || [], ratesP = prev.agingRates || [];
    let rateTbl = "";
    if (ratesC.length) {
      rateTbl = '<div class="dt-sub-h">组合计提 · 按账龄的计提比例阶梯</div>'
        + '<table class="dt-tbl aging-tbl"><thead><tr><th>账龄</th><th class="n">账面余额</th>'
        + '<th class="n">坏账准备</th><th class="n">计提比例</th><th class="n">上期计提比例</th>'
        + '<th class="n">变化</th></tr></thead><tbody>'
        + ratesC.map(function (x) {
            const p = ratesP.find(function (y) { return y.label === x.label; });
            const dpp = (p && p.rate != null && x.rate != null) ? x.rate - p.rate : null;
            return "<tr><td>" + esc(x.label) + '</td><td class="n">' + qn(x.gross) + '</td><td class="n">' + qn(x.prov)
              + '</td><td class="n">' + qr(x.rate) + '</td><td class="n">' + (p ? qr(p.rate) : "—")
              + '</td><td class="n ' + (dpp == null ? "" : dpp >= 0 ? "rise" : "fall") + '">' + pp(dpp) + "</td></tr>";
          }).join("")
        + "</tbody></table>";
      if (ratesP.length) {
        const firstC = ratesC[0], firstP = ratesP[0];
        const lastC = ratesC[ratesC.length - 1];
        const lastP = ratesP.find(function (y) { return y.label === lastC.label; });
        const seg = [];
        if (firstP && firstC.rate != null && firstP.rate != null) {
          seg.push("一年以内 " + qr(firstC.rate) + "（上期 " + qr(firstP.rate) + "，" + pp(firstC.rate - firstP.rate) + "）");
        }
        if (lastP && lastC.rate != null && lastP.rate != null) {
          seg.push("最长账龄段（" + lastC.label + "）" + qr(lastC.rate) + "（上期 " + qr(lastP.rate) + "，" + pp(lastC.rate - lastP.rate) + "）");
        }
        if (seg.length) pts.push("按账龄计提比例：" + seg.join("；") + "。");
      }
    }

    const acts = [];
    if (pv.anchor) acts.push('<button class="btn tiny" data-anchor="' + esc(pv.anchor) + '">看计提分类原文</button>');
    if (pv.moveAnchor) acts.push('<button class="btn tiny" data-anchor="' + esc(pv.moveAnchor) + '">看变动原文</button>');
    if (pv.rateAnchor) acts.push('<button class="btn tiny" data-anchor="' + esc(pv.rateAnchor) + '">看账龄比例原文</button>');
    return '<div class="dt-sec"><div class="dt-sec-h"><span class="dt-sec-t">坏账准备计提结构</span>'
      + '<span class="dt-sec-n">附注第 ' + pv.printed + " 页 · 两期对照 · 千元</span></div>"
      + '<table class="dt-tbl aging-tbl"><thead><tr><th>计提类别</th><th class="n">账面余额</th>'
      + '<th class="n">占比</th><th class="n">坏账准备</th><th class="n">计提比例</th>'
      + '<th class="n">上期比例</th><th class="n">比例变化</th></tr></thead><tbody>'
      + rows + "</tbody></table>"
      + rateTbl
      + (cur.movement ? '<div class="dt-sub-h">坏账准备变动</div>' + moveTableHTML(cur.movement, prev.movement) : "")
      + (pts.length ? '<ul class="dt-fnd">' + pts.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" : "")
      + '<div class="cal-note">计提比例 = 坏账准备 ÷ 账面余额，由表内金额反算（与印刷比例核对）；'
      + "上期为 2022 年 12 月 31 日口径；转回、核销以括号负数列示，便于与期初、期末勾稽。</div>"
      + (acts.length ? '<div class="dt-actions">' + acts.join("") + "</div>" : "")
      + "</div>";
  }

  /* 应收票据质量：承兑人结构、坏账准备、质押、已背书或贴现未到期 */
  function notesQualityHTML(d, row) {
    const nq = d && d.notesQuality;
    if (!nq || nq.status !== "found") return "";
    const gCur = nq.gross ? nq.gross.cur : null, gPrev = nq.gross ? nq.gross.prev : null;
    const pCur = nq.provision ? nq.provision.cur : null, pPrev = nq.provision ? nq.provision.prev : null;
    const nCur = nq.net ? nq.net.cur : null, nPrev = nq.net ? nq.net.prev : null;
    if (gCur == null && !(nq.types || []).length) return "";
    const pts = [];
    let rows = "";
    (nq.types || []).forEach(function (t) {
      const sc = gCur ? t.cur / gCur : null, sp = gPrev ? t.prev / gPrev : null;
      const dpp = (sc != null && sp != null) ? sc - sp : null;
      rows += "<tr><td>" + esc(t.label) + '</td><td class="n">' + qn(t.cur) + '</td><td class="n">' + qr(sc)
        + '</td><td class="n">' + qn(t.prev) + '</td><td class="n">' + qr(sp)
        + '</td><td class="n ' + (dpp == null ? "" : dpp >= 0 ? "rise" : "fall") + '">' + pp(dpp) + "</td></tr>";
    });
    rows += '<tr class="sum"><td>账面余额合计</td><td class="n">' + qn(gCur) + '</td><td class="n">'
      + (gCur != null ? "100.00%" : "—") + '</td><td class="n">' + qn(gPrev) + '</td><td class="n">'
      + (gPrev != null ? "100.00%" : "—") + '</td><td class="n">—</td></tr>';
    rows += '<tr><td>减：坏账准备</td><td class="n">' + qn(pCur) + '</td><td class="n">'
      + (gCur && pCur != null ? qr(pCur / gCur) : "—") + '</td><td class="n">' + qn(pPrev) + '</td><td class="n">'
      + (gPrev && pPrev != null ? qr(pPrev / gPrev) : "—") + '</td><td class="n">—</td></tr>';
    rows += '<tr class="sum"><td>账面价值（净额）</td><td class="n">' + qn(nCur) + '</td><td class="n">—</td>'
      + '<td class="n">' + qn(nPrev) + '</td><td class="n">—</td><td class="n">—</td></tr>';

    const typeShare = function (kw, ph) {
      const t = (nq.types || []).find(function (x) { return (x.label || "").indexOf(kw) >= 0; });
      const g = ph === "cur" ? gCur : gPrev;
      if (!t || !g || t[ph] == null) return null;
      return t[ph] / g;
    };
    const bankC = typeShare("银行", "cur"), bankP = typeShare("银行", "prev");
    const commC = typeShare("商业", "cur"), commP = typeShare("商业", "prev");
    if (commC != null || bankC != null) {
      const parts = [];
      if (commC != null) {
        parts.push("商业承兑汇票占比 " + qr(commC)
          + (commP != null ? "（上期 " + qr(commP) + "，" + pp(commC - commP) + "）" : ""));
      }
      if (bankC != null) {
        parts.push("银行承兑汇票占比 " + qr(bankC)
          + (bankP != null ? "（上期 " + qr(bankP) + "，" + pp(bankC - bankP) + "）" : ""));
      }
      pts.push(parts.join("；") + "。");
    }
    if (gCur && pCur != null) {
      if (pCur === 0 && (pPrev == null || pPrev === 0)) {
        pts.push("附注未对应收票据计提坏账准备。");
      } else {
        pts.push("坏账准备 " + fmtQian(pCur) + " 千元，占应收票据余额 " + qr(pCur / gCur)
          + (gPrev && pPrev != null ? "（上期 " + qr(pPrev / gPrev) + "）" : "") + "。");
      }
    }
    const pl = nq.pledged;
    if (pl) {
      if (pl.none) {
        pts.push("期末已质押的应收票据：无（附注披露）。");
      } else if (pl.cur != null) {
        pts.push("期末已质押的应收票据 " + fmtQian(pl.cur) + " 千元，占余额 " + (gCur ? qr(pl.cur / gCur) : "—")
          + (pl.prev != null ? "（期初 " + fmtQian(pl.prev) + " 千元）" : "") + "。");
      }
    } else {
      pts.push("已确认原文未披露：期末已质押的应收票据。");
    }
    const en = nq.endorsed;
    if (en && en.total && (en.total.unterm != null || en.total.terminated != null)) {
      const u = en.total.unterm;
      pts.push("已背书或贴现且尚未到期的应收票据：未终止确认 " + qn(u) + " 千元"
        + (gCur && u != null ? "（占余额 " + qr(u / gCur) + "）" : "")
        + (en.total.terminated != null ? "，已终止确认 " + fmtQian(en.total.terminated) + " 千元。" : "。"));
    } else {
      pts.push("已确认原文未披露：已背书或贴现未到期的应收票据。");
    }

    let pledgedHTML = "";
    if (pl) {
      if (pl.none) {
        pledgedHTML = '<div class="dt-sub-h">期末已质押的应收票据</div>'
          + '<div class="dt-quote"><p>附注：期末已质押的应收票据 无。</p></div>';
      } else {
        pledgedHTML = '<div class="dt-sub-h">期末已质押的应收票据</div>'
          + '<table class="dt-tbl aging-tbl"><thead><tr><th>项目</th><th class="n">本期</th>'
          + '<th class="n">上期</th></tr></thead><tbody><tr><td>已质押的应收票据</td><td class="n">'
          + qn(pl.cur) + '</td><td class="n">' + qn(pl.prev) + "</td></tr></tbody></table>";
      }
    }
    let endorseHTML = "";
    if (en && en.rows && en.rows.length) {
      endorseHTML = '<div class="dt-sub-h">已背书或贴现且在资产负债表日尚未到期的应收票据</div>'
        + '<table class="dt-tbl aging-tbl"><thead><tr><th>类别</th><th class="n">已终止确认</th>'
        + '<th class="n">未终止确认</th></tr></thead><tbody>'
        + en.rows.map(function (r) {
            return "<tr><td>" + esc(r.label) + '</td><td class="n">' + qn(r.terminated)
              + '</td><td class="n">' + qn(r.unterm) + "</td></tr>";
          }).join("")
        + (en.total ? '<tr class="sum"><td>合计</td><td class="n">' + qn(en.total.terminated)
          + '</td><td class="n">' + qn(en.total.unterm) + "</td></tr>" : "")
        + "</tbody></table>";
    }
    let mvHTML = "";
    if (nq.movement && nq.movement.total) {
      mvHTML = '<div class="dt-sub-h">应收票据坏账准备变动</div>' + moveTableHTML(nq.movement.total, null);
    }
    const acts = [];
    if (nq.anchor) acts.push('<button class="btn tiny" data-anchor="' + esc(nq.anchor) + '">看票据分类原文</button>');
    if (en && en.anchor) acts.push('<button class="btn tiny" data-anchor="' + esc(en.anchor) + '">看背书贴现原文</button>');
    if (pl && pl.anchor) acts.push('<button class="btn tiny" data-anchor="' + esc(pl.anchor) + '">看质押原文</button>');
    if (nq.movement && nq.movement.anchor) acts.push('<button class="btn tiny" data-anchor="' + esc(nq.movement.anchor) + '">看变动原文</button>');
    return '<div class="dt-sec"><div class="dt-sec-h"><span class="dt-sec-t">应收票据质量</span>'
      + '<span class="dt-sec-n">附注第 ' + nq.printed + " 页 · 承兑人结构与权利受限 · 千元</span></div>"
      + '<table class="dt-tbl aging-tbl"><thead><tr><th>承兑人</th><th class="n">本期金额</th>'
      + '<th class="n">占比</th><th class="n">上期金额</th><th class="n">占比</th><th class="n">占比变化</th>'
      + "</tr></thead><tbody>" + rows + "</tbody></table>"
      + pledgedHTML + endorseHTML + mvHTML
      + (pts.length ? '<ul class="dt-fnd">' + pts.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" : "")
      + '<div class="cal-note">银行承兑由银行信用兑付、商业承兑由企业信用兑付；质押与未终止确认的背书/贴现意味着票据权利受限或风险未转移。'
      + "占比按账面余额重新计算；附注未披露的项目不在此列。</div>"
      + (acts.length ? '<div class="dt-actions">' + acts.join("") + "</div>" : "")
      + "</div>";
  }

  /* 存货跌价准备：分类两期、计提比例、跌价准备变动 */
  function impairmentHTML(d, row) {
    const im = d && d.impairment;
    if (!im || im.status !== "found") return "";
    const cls = im.classes || [];
    if (!cls.length) return "";
    const totC = (im.total || {}).cur, totP = (im.total || {}).prev;
    const pts = [];
    let rows = "";
    cls.forEach(function (c) {
      const a = c.cur || {}, b = c.prev || {};
      const dpp = (a.rate != null && b.rate != null) ? a.rate - b.rate : null;
      rows += "<tr><td>" + esc(c.label) + '</td><td class="n">' + qn(a.gross) + '</td><td class="n">' + qn(a.prov)
        + '</td><td class="n">' + qr(a.rate) + '</td><td class="n">' + qn(a.net) + '</td><td class="n">' + qr(b.rate)
        + '</td><td class="n ' + (dpp == null ? "" : dpp >= 0 ? "rise" : "fall") + '">' + pp(dpp) + "</td></tr>";
    });
    if (totC) {
      const dpp = (totP && totC.rate != null && totP.rate != null) ? totC.rate - totP.rate : null;
      rows += '<tr class="sum"><td>合计</td><td class="n">' + qn(totC.gross) + '</td><td class="n">' + qn(totC.prov)
        + '</td><td class="n">' + qr(totC.rate) + '</td><td class="n">' + qn(totC.net) + '</td><td class="n">'
        + (totP ? qr(totP.rate) : "—") + '</td><td class="n '
        + (dpp == null ? "" : dpp >= 0 ? "rise" : "fall") + '">' + pp(dpp) + "</td></tr>";
    }
    if (totC && totP && totP.prov) {
      pts.push("存货跌价准备期末 " + fmtQian(totC.prov) + " 千元，较期初 " + qchg(totC.prov / totP.prov - 1)
        + "；整体计提比例 " + qr(totC.rate) + "（上期 " + qr(totP.rate) + "，" + pp(totC.rate - totP.rate) + "）。");
    }
    const top = cls.slice().sort(function (a, b) {
      return ((b.cur || {}).rate || 0) - ((a.cur || {}).rate || 0);
    })[0];
    if (top && top.cur && top.cur.prov > 0) {
      pts.push("计提比例最高的是「" + top.label + "」：" + qr(top.cur.rate) + "（账面余额 "
        + fmtQian(top.cur.gross) + " 千元，跌价准备 " + fmtQian(top.cur.prov) + " 千元）。");
    }
    const mv = im.movement && im.movement.total;
    if (mv) {
      const seg = [];
      if (mv.charge != null) seg.push("计提 " + fmtQian(mv.charge) + " 千元");
      if (mv.reversal != null) seg.push("转回 " + fmtQian(mv.reversal) + " 千元");
      if (mv.writeoff != null) seg.push("转销 " + fmtQian(mv.writeoff) + " 千元");
      if (mv.other != null) seg.push("其他变动 " + fmtQian(mv.other) + " 千元");
      if (seg.length) pts.push("本期跌价准备变动：" + seg.join("、") + "，期末余额 " + fmtQian(mv.close) + " 千元。");
    }
    const acts = [];
    if (im.anchor) acts.push('<button class="btn tiny" data-anchor="' + esc(im.anchor) + '">看存货分类原文</button>');
    if (im.moveAnchor) acts.push('<button class="btn tiny" data-anchor="' + esc(im.moveAnchor) + '">看变动原文</button>');
    let tie = "";
    if (row && row.cur != null && totC && totC.net != null) {
      const diff = totC.net - row.cur;
      tie = Math.abs(diff) <= 1
        ? "账面价值合计与资产负债表「存货」净额一致。"
        : "账面价值合计与资产负债表「存货」净额相差 " + fmtQian(diff) + " 千元，请对照附注原文核对口径。";
    }
    return '<div class="dt-sec"><div class="dt-sec-h"><span class="dt-sec-t">存货跌价准备</span>'
      + '<span class="dt-sec-n">附注第 ' + im.printed + " 页 · 两期对照 · 千元</span></div>"
      + '<table class="dt-tbl aging-tbl"><thead><tr><th>存货类别</th><th class="n">账面余额</th>'
      + '<th class="n">跌价准备</th><th class="n">计提比例</th><th class="n">账面价值</th>'
      + '<th class="n">上期计提比例</th><th class="n">变化</th></tr></thead><tbody>'
      + rows + "</tbody></table>"
      + (mv ? '<div class="dt-sub-h">跌价准备变动</div>' + moveTableHTML(mv, null) : "")
      + (pts.length ? '<ul class="dt-fnd">' + pts.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" : "")
      + '<div class="cal-note">计提比例 = 跌价准备 ÷ 账面余额，由表内金额反算；转销以括号负数列示。' + tie + "</div>"
      + (acts.length ? '<div class="dt-actions">' + acts.join("") + "</div>" : "")
      + "</div>";
  }

  /* 周转效率：统一走 turnoverData 的缺数据规则（与财务分析页同一套逻辑） */
  function turnoverCalc(P, rowkey, opts) {
    if (!P || !P.statements) return null;
    const key = rowkey.split(".")[1];
    const t = turnoverData(P, key, opts);
    if (!t) return null;
    return {
      key: key, cfg: [t.cfg.labelTurn, t.cfg.labelDays, t.flowName],
      bal: t.balRow, avg: t.avg, turn: t.turn, days: t.days,
      flowName: t.flowName, flowChg: t.flowChg, balChg: t.balChg,
      cur: t.cur, prev: t.prev, curReason: t.curReason, prevReason: t.prevReason,
      approxMode: t.approxMode, data: t
    };
  }

  function turnoverHTML(P, rowkey) {
    const tc = turnoverCalc(P, rowkey);
    if (!tc) return "";
    const head = '<div class="dt-sec-h"><span class="dt-sec-t">周转效率</span>'
      + '<span class="dt-sec-n">本期两期平均余额 · 上期缺 2021 年末余额</span></div>';
    if (!tc.cur) {
      return '<div class="dt-sec">' + head
        + '<div class="dt-miss">' + esc(tc.curReason) + "；标准模式下不计算，也不用近似值补齐。</div></div>";
    }
    const prevCell = tc.prev
      ? tc.prev.turn.toFixed(2) + "×" + '<em class="cell-note">近似</em>'
      : '<span class="nil">—</span>';
    const prevDays = tc.prev
      ? tc.prev.days.toFixed(1) + " 天" + '<em class="cell-note">近似</em>'
      : '<span class="nil">—</span>';
    return '<div class="dt-sec">' + head
      + '<table class="dt-tbl"><thead><tr><th>指标</th><th class="n">本期</th><th class="n">上期</th><th class="n">怎么算</th></tr></thead><tbody>'
      + '<tr><td>' + tc.cfg[0] + '</td><td class="n">' + tc.turn.toFixed(2) + "×</td><td class=\"n\">" + prevCell + "</td>"
      + '<td class="n miss">' + esc(tc.flowName) + " ÷ 平均" + esc(tc.bal ? tc.bal.name : "") + "</td></tr>"
      + '<tr><td>' + tc.cfg[1] + '</td><td class="n">' + tc.days.toFixed(1) + " 天</td><td class=\"n\">" + prevDays + "</td>"
      + '<td class="n miss">365 ÷ ' + tc.cfg[0] + "</td></tr>"
      + "</tbody></table>"
      + '<div class="cal-note">本期平均余额 =（2022 年末 + 2023 年末）÷ 2，两期都在本年报里，可计算。'
      + "上期（2022 年）平均余额需要 2021 年末余额，本年报只列两期：标准模式下上期周转率与周转天数不计算，"
      + "也不判断「改善／恶化」；近似模式用 2022 年末单点余额替代时，会在财务分析页单独标注「近似」。"
      + (tc.prevReason ? " 上期状态：" + esc(tc.prevReason) + "。" : "") + "</div></div>";
  }

  /* 账龄指标：长账龄占比与金额增速，用于结合周转写业务说明 */
  function agingCalc(ag) {
    if (!ag || ag.status !== "found") return null;
    const rows = ag.rows || [];
    const isShort = function (lab) { return /一\s*年\s*以\s*内|1\s*年\s*以\s*内/.test(lab || ""); };
    const within = rows.find(function (r) { return isShort(r.label); });
    const longRows = rows.filter(function (r) { return !isShort(r.label); });
    const sum = function (ph) { return longRows.reduce(function (a, r) { return a + (r[ph] || 0); }, 0); };
    const tot = ag.total || {};
    const longAmtCur = longRows.reduce(function (a, r) { return a + (r.cur || 0); }, 0);
    const longAmtPrev = longRows.reduce(function (a, r) { return a + (r.prev || 0); }, 0);
    return {
      rows: rows, within: within, longRows: longRows,
      longCur: sum("curShare"), longPrev: sum("prevShare"), tot: tot,
      totChg: (tot.cur && tot.prev) ? tot.cur / tot.prev - 1 : null,
      longChg: longAmtPrev ? longAmtCur / longAmtPrev - 1 : null
    };
  }

  /* 年报正文里的业务原句：过滤掉表格数字行与模板行，避免把表格残片当说明 */
  function isProseBiz(text) {
    const s = String(text || "").trim();
    if (s.length < 8) return false;
    if (/重大变动说明|占总资产比例|科目\s*本期数|上年同期数|变动比例/.test(s)) return false;
    const nums = s.match(/\d[\d,]*\.?\d*/g) || [];
    if (nums.length >= 6 && /%/.test(s)) return false;
    return true;
  }

  function chgWord(v) {
    if (v == null || !isFinite(v)) return "无可比上期";
    return (v >= 0 ? "增 " : "降 ") + (Math.abs(v) * 100).toFixed(2) + "%";
  }

  /* 科目解读：严格分四层——报表事实 / 公司披露（原文+页码）/ 分析假设 / 信息缺口。
     报表事实只写能由两期报表与附注数字直接核对的内容；因果判断一律放在「分析假设」并标明需验证。 */
  const STATUS_LABEL = {
    undisclosed: "已确认原文未披露",
    parse_gap: "原文可能有、系统未识别",
    not_searched: "尚未搜索到",
    na: "不适用"
  };
  function statusLabel(key) { return STATUS_LABEL[key] || "尚未搜索到"; }

  /* 业务说明：没有专项附注指标时，只写该科目对公司业务的意义 */
  const BIZ_MEANING = {
    "bs.cash": "货币资金是公司用于日常经营周转、支付采购货款与薪酬税费、偿还到期债务的支付储备和流动性缓冲，也是应对突发支出与把握投资机会的资金保障；其中库存现金、银行存款可随时用于支付，其他货币资金（如保证金）通常受限。"
  };

  function qualityNoteHTML(rowkey, d, row, P, gl) {
    const ac = agingCalc(d && d.aging);
    const tc = turnoverCalc(P, rowkey);
    const pv = (d && d.provision && d.provision.status === "found") ? d.provision : null;
    const nq = (d && d.notesQuality && d.notesQuality.status === "found") ? d.notesQuality : null;
    const im = (d && d.impairment && d.impairment.status === "found") ? d.impairment : null;
    const facts = [];
    const gaps = [];

    if (ac) {
      let s = "";
      if (ac.within) {
        s += "一年以内占比 " + qr(ac.within.curShare) + "（上期 " + qr(ac.within.prevShare)
          + "，" + pp(ac.within.curShare - ac.within.prevShare) + "）";
      }
      if (ac.longRows.length) {
        s += (s ? "；" : "") + "一年以上长账龄占比 " + qr(ac.longCur) + "（上期 " + qr(ac.longPrev)
          + "，" + pp(ac.longCur - ac.longPrev) + "），长账龄金额"
          + (ac.longChg == null ? "—" : (ac.longChg >= 0 ? "同比增 " : "同比降 ") + (Math.abs(ac.longChg) * 100).toFixed(2) + "%")
          + (ac.totChg == null ? "" : "，账龄总额" + (ac.totChg >= 0 ? "增 " : "降 ") + (Math.abs(ac.totChg) * 100).toFixed(2) + "%");
        if (ac.longChg != null && ac.totChg != null) {
          s += ac.longChg > ac.totChg ? "，长账龄余额增速快于账龄总额。" : "，长账龄余额增速不快于账龄总额。";
        } else s += "。";
      } else if (s) s += "。";
      if (s) facts.push("账龄结构：" + s);
    }

    if (tc && tc.cur) {
      let s = "周转效率（本期）：" + tc.cfg[0] + " " + tc.turn.toFixed(2) + "×、周转天数 " + tc.days.toFixed(1)
        + " 天（两期平均余额口径）；" + tc.flowName + chgWord(tc.flowChg) + "，报表余额" + chgWord(tc.balChg);
      if (tc.flowChg != null && tc.balChg != null) {
        const gap = (tc.balChg - tc.flowChg) * 100;
        s += "，余额增速与" + tc.flowName + "增速相差 " + (gap >= 0 ? "+" : "(") + Math.abs(gap).toFixed(2) + (gap >= 0 ? "pp" : "pp)") + "。";
      } else s += "。";
      s += "上期周转因缺 2021 年末余额，标准模式不计算（见财务分析页的近似模式开关）。";
      facts.push(s);
    }

    if (pv && pv.cur && pv.cur.total) {
      const tC = pv.cur.total, tP = pv.prev && pv.prev.total;
      let s = "坏账计提：整体计提比例 " + qr(tC.rate)
        + (tP && tP.rate != null ? "（上期 " + qr(tP.rate) + "，" + pp(tC.rate - tP.rate) + "）" : "");
      if (pv.cur.single && pv.cur.combo && tC.gross) {
        s += "；单项计提占 " + qr(pv.cur.single.gross / tC.gross) + "、计提比例 " + qr(pv.cur.single.rate)
          + "，组合计提占 " + qr(pv.cur.combo.gross / tC.gross) + "、计提比例 " + qr(pv.cur.combo.rate);
      }
      s += "。";
      if (ac && tP && tC.rate != null && tP.rate != null) {
        const longUp = ac.longCur > ac.longPrev + 0.0005;
        const rateDown = tC.rate < tP.rate - 0.0005;
        if (longUp && rateDown) {
          s += "长账龄占比上升 " + pp(ac.longCur - ac.longPrev) + "，同时整体计提比例下降 " + pp(tC.rate - tP.rate)
            + "；两者是否匹配需核对单项计提明细，仅凭这两项数据不能确认计提是否充分。";
        } else if (longUp) {
          s += "长账龄占比上升 " + pp(ac.longCur - ac.longPrev) + "，整体计提比例未同步下调。";
        }
      }
      facts.push(s);
    }

    if (nq) {
      const gCur = nq.gross && nq.gross.cur, gPrev = nq.gross && nq.gross.prev;
      const share = function (kw, ph) {
        const t = (nq.types || []).find(function (x) { return (x.label || "").indexOf(kw) >= 0; });
        const gg = ph === "cur" ? gCur : gPrev;
        return (t && gg && t[ph] != null) ? t[ph] / gg : null;
      };
      const commC = share("商业", "cur"), commP = share("商业", "prev");
      const bankC = share("银行", "cur"), bankP = share("银行", "prev");
      const seg = [];
      if (commC != null) seg.push("商业承兑占比 " + qr(commC) + (commP != null ? "（上期 " + qr(commP) + "，" + pp(commC - commP) + "）" : ""));
      if (bankC != null) seg.push("银行承兑占比 " + qr(bankC) + (bankP != null ? "（上期 " + qr(bankP) + "，" + pp(bankC - bankP) + "）" : ""));
      if (nq.provision && gCur && nq.provision.cur != null) seg.push("坏账准备占余额 " + qr(nq.provision.cur / gCur));
      if (nq.pledged && nq.pledged.none) seg.push("期末质押：无");
      else if (nq.pledged && nq.pledged.cur != null) seg.push("期末质押 " + fmtQian(nq.pledged.cur) + " 千元");
      if (nq.endorsed && nq.endorsed.total && nq.endorsed.total.unterm != null) {
        seg.push("已背书或贴现未终止确认 " + fmtQian(nq.endorsed.total.unterm) + " 千元");
      }
      if (seg.length) facts.push("票据结构：" + seg.join("；") + "。");
    }

    if (im && im.total && im.total.cur) {
      const tC = im.total.cur, tP = im.total.prev;
      let s = "存货跌价：整体计提比例 " + qr(tC.rate)
        + (tP && tP.rate != null ? "（上期 " + qr(tP.rate) + "，" + pp(tC.rate - tP.rate) + "）" : "");
      const cls = im.classes || [];
      const top = cls.slice().sort(function (a, b) {
        return ((b.cur || {}).rate || 0) - ((a.cur || {}).rate || 0);
      })[0];
      if (top && top.cur && top.cur.prov > 0) s += "；计提比例最高的是「" + top.label + "」" + qr(top.cur.rate);
      s += "。";
      facts.push(s);
    }

    /* 公司披露：只放年报原句与页码；没有就明确标状态，不把「未解析」写成「未披露」 */
    const bizList = ((d && d.business) || []).filter(function (b) {
      return b.source !== "none" && isProseBiz(b.text);
    });
    const noneBiz = ((d && d.business) || []).find(function (b) { return b.source === "none"; });
    const bizStatus = noneBiz ? statusLabel(noneBiz.statusKey) : "尚未搜索到";
    const bizStatusNote = noneBiz && noneBiz.text ? noneBiz.text : "尚未搜索到：已检索的正文与附注中未找到针对该科目的明确解释（不代表公司未披露）。";

    /* 分析假设：通用解读只作为可能解释，不写成结论 */
    const dChg = (row && row.cur != null && row.prev) ? row.cur / row.prev - 1 : null;
    const meanText = (gl && gl.meaning) ? fitMeaningBy(gl.meaning, dChg) : defaultMeaning(rowkey, gl, d, row, P);

    /* 没有专项附注指标与原文披露时，业务说明只保留该科目对业务的意义 */
    const bizOnly = BIZ_MEANING[rowkey] || ((!facts.length && !bizList.length) ? meanText : "");
    if (bizOnly) {
      return '<div class="dt-sec lay-sec biz-mean"><div class="dt-sec-h"><span class="dt-sec-t">业务说明</span></div>'
        + '<div class="dt-def">' + esc(bizOnly) + "</div></div>";
    }

    /* 信息缺口 */
    if (rowkey.split(".")[1] === "ar" || rowkey.split(".")[1] === "other_recv" || rowkey.split(".")[1] === "prepay") {
      if (!ac) gaps.push("账龄表未取得（" + statusLabel(d && d.aging && d.aging.statusKey) + "）：无法判断长账龄迁移。");
      if (!pv) gaps.push("坏账准备明细未取得（" + statusLabel(d && d.provision && d.provision.statusKey) + "）：无法核对单项/组合计提。");
    }
    if (!bizList.length) gaps.push("公司对本科目变动的业务解释：" + bizStatus + "。");
    if (rowkey.split(".")[1] === "ar") {
      gaps.push("前五名客户集中度、关联方占比、期后回款与逾期账龄明细（本次提取的附注表中没有或未接入）。");
      gaps.push("信用政策与结算方式的文字说明；仅凭应收增速与收现比不能确认信用政策是否放宽。");
    } else if (!gaps.length) {
      gaps.push("公告、业绩说明会与行业数据未接入；附注未披露的项目无法从报表数字反推。");
    }

    if (!facts.length && !meanText && !bizList.length && !gaps.length) return "";
    let h = '<div class="dt-sec lay-sec"><div class="dt-sec-h"><span class="dt-sec-t">科目解读 · 四层分层</span>'
      + '<span class="dt-sec-n">报表事实 / 公司披露 / 分析假设 / 信息缺口</span></div>';

    h += '<div class="lay-block fact"><div class="lay-h">报表事实<em>两期三表与附注数字，可直接复算</em></div>'
      + (facts.length ? '<ul class="dt-fnd">' + facts.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>"
        : '<div class="dt-miss inline">这一科目没有可用的附注专项指标，只有表内两期余额。</div>')
      + "</div>";

    h += '<div class="lay-block disc"><div class="lay-h">公司披露<em>年报原文与页码</em></div>';
    if (bizList.length) {
      bizList.forEach(function (b) {
        h += '<div class="dt-biz"><p>' + esc(b.text) + "</p>"
          + '<span class="src">年报正文 · 第 ' + esc(b.printed || b.page) + " 页</span></div>";
      });
    } else {
      h += '<div class="lay-status"><span class="st-tag st-' + esc(noneBiz && noneBiz.statusKey || "not_searched") + '">'
        + esc(bizStatus) + "</span><p>" + esc(bizStatusNote) + "</p></div>";
    }
    h += "</div>";

    h += '<div class="lay-block hypo"><div class="lay-h">分析假设<em>可能成立，需更多证据验证，不作为结论</em></div>'
      + (meanText ? '<div class="dt-def"><span class="hypo-tag">假设</span>' + esc(meanText) + "</div>"
        : '<div class="dt-miss inline">没有可用的解释假设。</div>')
      + "</div>";

    h += '<div class="lay-block gap"><div class="lay-h">信息缺口<em>缺少这些，无法进一步判断</em></div>'
      + '<ul class="dt-fnd">' + gaps.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div>";

    h += "</div>";
    return h;
  }

  /* 没有专属业务解读的科目（主要是现金流量表项目）也给一句口径说明，避免业务说明空白 */
  function defaultMeaning(rowkey, gl, d, row, P) {
    const stmt = rowkey.split(".")[0];
    if (stmt === "cf") return "现金流量表按收付实现制编制，反映本期实际收付的现金；它与利润表按权责发生制确认的收入、费用口径不同，要看对应的利润表项目与资产负债表余额变动一起核对。";
    if (stmt === "cfs") return "补充资料把净利润调节为经营活动现金流量净额，是利润表与现金流量表之间的桥梁。";
    if (stmt === "is") return "利润表项目按权责发生制确认，与现金流量表的收付实现制口径不同；判断它要结合收入、成本与经营现金流一起看。";
    return "这一项是资产负债表项目，看它要结合利润表与现金流量表的对应项目一起核对，单看余额变化不能说明经营好坏。";
  }

  function overviewLine(rowkey, row, P) {
    if (!row || row.cur == null) return "";
    const stmt = rowkey.split(".")[0];
    const chg = row.prev ? row.cur / row.prev - 1 : null;
    let s = row.name + " " + fmtYi(row.cur) + " 亿元"
      + (chg == null ? "" : "，同比 " + (chg >= 0 ? "+" : "(") + (Math.abs(chg) * 100).toFixed(2) + (chg >= 0 ? "%" : "%)"));
    if (P && P.statements) {
      if (stmt === "bs") {
        const ta = sv(P, "bs", "assets_total");
        if (ta) s += "，占总资产 " + (row.cur / ta * 100).toFixed(2) + "%";
      } else if (stmt === "is") {
        const rev = sv(P, "is", "rev");
        if (rev && row.key !== "rev" && row.key !== "rev_total") s += "，占营业收入 " + (row.cur / rev * 100).toFixed(2) + "%";
      }
    }
    return s + "。";
  }

  /* 报表勾稽只在这些相关科目显示；每个科目只展示与其相关的勾稽主线 */
  const ART_REL = {
    "bs.cash": { cases: ["cash"] },
    "bs.retained": { cases: ["retained"] },
    "bs.surplus": { cases: ["retained"] },
    "bs.equity_parent": { cases: ["retained"] },
    "bs.equity_total": { cases: ["retained"] },
    "is.net_profit": { cases: ["retained", "netprofit"] },
    "is.np_parent": { cases: ["retained", "netprofit"] },
    "cf.ocf": { cases: ["netprofit"] },
    "cf.cash_begin": { cases: ["cash"] },
    "cf.cash_end": { cases: ["cash"] },
    "cf.cash_net_inc": { cases: ["cash"] },
    "cf.fx_effect": { cases: ["cash"] }
  };

  /* 竖列增减逻辑：期初余额 + 本期增减 = 期末余额 */
  function artLedgerHTML(rows) {
    return '<table class="dt-tbl art-ledger"><tbody>' + rows.map(function (r) {
      const cls = r.cls ? ' class="' + r.cls + '"' : "";
      const val = r.text != null ? esc(r.text) : (r.v == null ? "—" : fmtQian(r.v));
      return "<tr" + cls + "><td>" + esc(r.label) + '</td><td class="n">' + val + "</td></tr>";
    }).join("") + "</tbody></table>";
  }

  /* 三表勾稽说明：竖列增减逻辑（期初余额 + 本期增减 = 期末余额），只展示与当前科目相关的勾稽主线 */
  function articulationHTML(P, rowkey) {
    if (!P || !P.statements) return "";
    const rel = ART_REL[rowkey];
    if (!rel) return "";
    const g = function (s, k, ph) {
      const r = srow(P, s, k);
      return (r && r[ph || "cur"] != null) ? r[ph || "cur"] : null;
    };
    const qn = function (v) { return v == null ? "—" : fmtQian(v); };
    const blocks = [];
    const hasCase = function (c) { return rel.cases.indexOf(c) >= 0; };

    /* ① 利润表 ↔ 资产负债表：未分配利润 */
    const end = g("bs", "retained"), begin = g("bs", "retained", "prev");
    const npParent = g("is", "np_parent"), npt = g("is", "net_profit"), mino = g("is", "minority_pl");
    let parent = npParent, parentLabel = "归母净利润", parentNote = "";
    if (parent == null && npt != null && mino != null) {
      parent = npt - mino;
      parentLabel = "归母净利润（推算）";
      parentNote = "净利润 " + qn(npt) + " − 少数股东损益 " + qn(mino);
    } else if (parent == null && npt != null) {
      parent = npt;
      parentLabel = "净利润（替代口径）";
      parentNote = "缺归母净利润，以合并净利润替代，非归母口径";
    }
    if (hasCase("retained") && end != null && begin != null && parent != null) {
      const sc = g("bs", "surplus"), sp = g("bs", "surplus", "prev");
      const sInc = (sc != null && sp != null) ? Math.max(0, sc - sp) : 0;
      const calc = begin + parent - sInc;
      const residual = end - calc;
      blocks.push({
        title: "① 利润表 ↔ 资产负债表 · 未分配利润",
        html: artLedgerHTML([
          { label: "期初未分配利润", v: begin, cls: "begin" },
          { label: "加：" + parentLabel + (parentNote ? "（" + parentNote + "）" : ""), v: parent, cls: "add" },
          { label: "减：提取盈余公积", v: sInc, cls: "sub" },
          { label: "＝ 期末未分配利润（计算值）", v: calc, cls: "sum" },
          { label: "报表期末未分配利润", v: end },
          { label: "差额（报表期末 − 计算值）", v: residual, cls: "diff" }
        ]),
        note: "差额来自分红、其他调整等净影响；提取盈余公积为权益内部结转，核对归母未分配利润采用归母净利润。"
      });
    }

    /* ② 现金流量表 ↔ 资产负债表：现金及现金等价物 */
    const cBegin = g("cf", "cash_begin"), cEnd = g("cf", "cash_end");
    const ocf = g("cf", "ocf"), icf = g("cf", "icf"), fin = g("cf", "fcf");
    if (hasCase("cash") && cBegin != null && cEnd != null && ocf != null && icf != null && fin != null) {
      const fx = g("cf", "fx_effect");
      const fxV = fx == null ? 0 : fx;
      const calc = cBegin + ocf + icf + fin + fxV;
      const diff = cEnd - calc;
      const rows = [
        { label: "期初现金及现金等价物", v: cBegin, cls: "begin" },
        { label: "加：经营活动产生的现金流量净额", v: ocf, cls: "add" },
        { label: "加：投资活动产生的现金流量净额", v: icf, cls: "add" },
        { label: "加：筹资活动产生的现金流量净额", v: fin, cls: "add" }
      ];
      if (fx != null) rows.push({ label: "加：汇率变动对现金及现金等价物的影响", v: fxV, cls: "add" });
      rows.push(
        { label: "＝ 期末现金及现金等价物（计算值）", v: calc, cls: "sum" },
        { label: "报表期末现金及现金等价物", v: cEnd },
        { label: "差额（报表期末 − 计算值）", v: diff, cls: "diff" }
      );
      let note = Math.abs(diff) < 1 ? "计算值与报表期末现金及现金等价物一致。" : "计算值与报表期末存在差异，需对照年报核对。";
      const bsCash = g("bs", "cash");
      if (bsCash != null) {
        const gap = bsCash - cEnd;
        note += "资产负债表货币资金 " + qn(bsCash) + "，与现金及现金等价物相差 " + qn(gap)
          + (bsCash ? "（占货币资金 " + (gap / bsCash * 100).toFixed(1) + "%）" : "")
          + "，差额主要对应受限资金、定期存款等不属于现金等价物的项目。";
      }
      blocks.push({ title: "② 现金流量表 ↔ 资产负债表 · 现金及现金等价物", html: artLedgerHTML(rows), note: note });
    }

    /* ③ 利润表 ↔ 现金流量表：净利润调节 */
    const cfsRows = (P.statements.cfs && P.statements.cfs.rows) || [];
    if (hasCase("netprofit") && cfsRows.length && ocf != null) {
      const cv = function (k) {
        const r = cfsRows.find(function (x) { return x.key === k; });
        return (r && r.cur != null) ? r.cur : null;
      };
      const npCfs = cv("s_net_profit");
      const np = npCfs != null ? npCfs : npt;
      if (np != null) {
        const defs = [
          ["s_impair", "资产减值准备"], ["s_credit", "信用减值损失"],
          ["s_dep", "固定资产折旧"], ["s_amort", "无形资产摊销"], ["s_lt_prepaid", "长期待摊费用摊销"],
          ["s_disposal", "处置长期资产的损失（收益以负数列示）"], ["s_fv", "公允价值变动损失（收益以负数列示）"],
          ["s_fin", "财务费用（收益以负数列示）"], ["s_invest", "投资损失（收益以负数列示）"],
          ["s_dta", "递延所得税资产减少（增加以负数列示）"], ["s_dtl", "递延所得税负债增加（减少以负数列示）"],
          ["s_inv", "存货的减少（增加以负数列示）"], ["s_ar", "经营性应收项目的减少（增加以负数列示）"],
          ["s_ap", "经营性应付项目的增加（减少以负数列示）"], ["s_other", "其他"]
        ];
        const adjRows = [];
        let adj = 0;
        defs.forEach(function (d) {
          const v = cv(d[0]);
          if (v != null && Math.abs(v) > 0) {
            adj += v;
            adjRows.push({ label: "加：" + d[1], v: v, cls: "add" });
          }
        });
        const calc = np + adj;
        const diff = ocf - calc;
        const ratio = np ? ocf / np : null;
        const rows = [{ label: "净利润", v: np, cls: "begin" }];
        if (adjRows.length) adjRows.forEach(function (x) { rows.push(x); });
        else rows.push({ label: "加：补充资料调整项合计", v: adj, cls: "add" });
        rows.push(
          { label: "＝ 经营活动现金流量净额（计算值）", v: calc, cls: "sum" },
          { label: "报表经营活动现金流量净额", v: ocf },
          { label: "差额（报表 − 计算值）", v: diff, cls: "diff" }
        );
        if (ratio != null) rows.push({ label: "净现比（经营活动现金流量净额 ÷ 净利润）", text: ratio.toFixed(2) + "×", cls: "ratio" });
        blocks.push({
          title: "③ 利润表 ↔ 现金流量表 · 净利润调节",
          html: artLedgerHTML(rows),
          note: Math.abs(diff) < 1
            ? "折旧摊销、减值等非付现项目加回，并经经营性应收、存货、应付变动调整后与报表一致。"
            : "补充资料可取得的调整项不足以完全勾稽，差额需对照年报补充资料核对，不能据此认定勾稽错误。"
        });
      }
    }
    if (!blocks.length) return "";
    return '<div class="dt-sec"><div class="dt-sec-h"><span class="dt-sec-t">三表勾稽说明</span>'
      + '<span class="dt-sec-n">竖列增减逻辑 · 期初余额 + 本期增减 = 期末余额</span></div>'
      + blocks.map(function (b) {
          return '<div class="art-case"><div class="art-case-h">' + esc(b.title) + "</div>"
            + b.html + '<div class="art-concl">' + esc(b.note) + "</div></div>";
        }).join("")
      + '<div class="cal-note">口径：未分配利润按归母口径；现金及现金等价物≠货币资金（受限资金需剔除）；净利润调节采用现金流量表补充资料口径。</div></div>';
  }

  /* 第五层：关键指标速览 */
  function summaryKPIs(rowkey, d, row, P) {
    if (!P || !P.statements) return [];
    const key = rowkey.split(".")[1];
    const out = [];
    const ac = agingCalc(d && d.aging);
    const tc = turnoverCalc(P, rowkey);
    const pv = (d && d.provision && d.provision.status === "found") ? d.provision : null;
    const nq = (d && d.notesQuality && d.notesQuality.status === "found") ? d.notesQuality : null;
    const im = (d && d.impairment && d.impairment.status === "found") ? d.impairment : null;
    const add = function (k, v, s) { if (v != null && v !== "—") out.push({ k: k, v: v, s: s || "" }); };
    const g = function (s, k, ph) {
      const r = srow(P, s, k);
      return (r && r[ph || "cur"] != null) ? r[ph || "cur"] : null;
    };
    const pctOf = function (a, b) { return (a == null || !b) ? null : a / b; };

    if (tc && tc.cur) add("周转天数", tc.days.toFixed(1) + " 天", "周转率 " + tc.turn.toFixed(2) + "×（本期平均余额）");
    if (ac && ac.within) {
      add("一年以内占比", qr(ac.within.curShare),
        "上期 " + qr(ac.within.prevShare) + " · " + pp(ac.within.curShare - ac.within.prevShare));
    }
    if (ac && ac.longRows.length) {
      add("一年以上占比", qr(ac.longCur), "上期 " + qr(ac.longPrev) + " · " + pp(ac.longCur - ac.longPrev));
    }
    if (pv && pv.cur && pv.cur.total) {
      const tC = pv.cur.total, tP = pv.prev && pv.prev.total;
      add("坏账计提比例", qr(tC.rate),
        tP && tP.rate != null ? "上期 " + qr(tP.rate) + " · " + pp(tC.rate - tP.rate) : "上期未取得");
    }
    if (key === "ar") {
      const rev = g("is", "rev"), revp = g("is", "rev", "prev");
      const cs = g("cf", "cash_sales"), csp = g("cf", "cash_sales", "prev");
      const rc = pctOf(cs, rev), rcp = pctOf(csp, revp);
      if (rc != null) add("收现比", qr(rc), rcp != null ? "上期 " + qr(rcp) + " · " + pp(rc - rcp) : "");
    }
    if (nq) {
      const gCur = nq.gross && nq.gross.cur, gPrev = nq.gross && nq.gross.prev;
      const share = function (kw, ph) {
        const t = (nq.types || []).find(function (x) { return (x.label || "").indexOf(kw) >= 0; });
        const gg = ph === "cur" ? gCur : gPrev;
        return (t && gg && t[ph] != null) ? t[ph] / gg : null;
      };
      const commC = share("商业", "cur"), commP = share("商业", "prev");
      if (commC != null) add("商业承兑占比", qr(commC), commP != null ? "上期 " + qr(commP) + " · " + pp(commC - commP) : "");
      if (nq.provision && gCur && nq.provision.cur != null) {
        const pr = nq.provision.cur / gCur;
        const prp = (gPrev && nq.provision.prev != null) ? nq.provision.prev / gPrev : null;
        add("票据坏账准备", qr(pr), prp != null ? "上期 " + qr(prp) + " · " + pp(pr - prp) : "");
      }
    }
    if (im && im.total && im.total.cur) {
      const tC = im.total.cur, tP = im.total.prev;
      add("跌价计提比例", qr(tC.rate),
        tP && tP.rate != null ? "上期 " + qr(tP.rate) + " · " + pp(tC.rate - tP.rate) : "上期未取得");
    }
    if (["ar", "notes", "inventory", "prepay", "other_recv"].indexOf(key) >= 0) {
      const v = g("bs", key), p = g("bs", key, "prev");
      const ta = g("bs", "assets_total"), tap = g("bs", "assets_total", "prev");
      const shC = pctOf(v, ta), shP = pctOf(p, tap);
      if (shC != null) add("占总资产", qr(shC), shP != null ? "上期 " + qr(shP) + " · " + pp(shC - shP) : "");
    }
    /* 没有专项指标的项目（如合计行、现金流量表项目）至少给金额、同比与占比，避免重点信息空白 */
    if (out.length < 2 && row && row.cur != null) {
      const chg = row.prev ? row.cur / row.prev - 1 : null;
      add("本期金额", fmtYi(row.cur) + " 亿", "上期 " + (row.prev == null ? "—" : fmtYi(row.prev) + " 亿"));
      if (chg != null) {
        add("同比", (chg >= 0 ? "+" : "(") + (Math.abs(chg) * 100).toFixed(2) + (chg >= 0 ? "%" : "%)"),
          "上期 " + fmtQian(row.prev) + " 千元");
      }
      const st = rowkey.split(".")[0];
      if (st === "bs") {
        const ta = g("bs", "assets_total"), tap = g("bs", "assets_total", "prev");
        const shC = pctOf(row.cur, ta), shP = pctOf(row.prev, tap);
        if (shC != null) add("占总资产", qr(shC), shP != null ? "上期 " + qr(shP) + " · " + pp(shC - shP) : "");
      } else if (st === "is") {
        const rev = g("is", "rev"), revp = g("is", "rev", "prev");
        const shC = pctOf(row.cur, rev), shP = pctOf(row.prev, revp);
        if (key !== "rev" && key !== "rev_total" && shC != null) {
          add("占营业收入", qr(shC), shP != null ? "上期 " + qr(shP) + " · " + pp(shC - shP) : "");
        }
      } else if (st === "cf") {
        const op = g("cf", "op_in_total");
        if (op && /cash_sales|tax_refund|other_op_in/.test(key)) {
          add("占经营流入", qr(row.cur / op), "");
        }
      }
    }
    return out.slice(0, 5);
  }

  /* 第五层：质量提示（只写数据里能确认的边际变化） */
  function qualityVerdict(rowkey, d, row, P) {
    if (!P || !P.statements) return "";
    const key = rowkey.split(".")[1];
    const ac = agingCalc(d && d.aging);
    const pv = (d && d.provision && d.provision.status === "found") ? d.provision : null;
    const nq = (d && d.notesQuality && d.notesQuality.status === "found") ? d.notesQuality : null;
    const im = (d && d.impairment && d.impairment.status === "found") ? d.impairment : null;
    const flags = [];
    if (ac && ac.longChg != null && ac.totChg != null && ac.longChg > ac.totChg) {
      flags.push("长账龄余额增速快于账龄总额");
    }
    if (pv && pv.cur && pv.cur.total && pv.prev && pv.prev.total
      && pv.cur.total.rate != null && pv.prev.total.rate != null
      && pv.cur.total.rate < pv.prev.total.rate - 0.0005) {
      flags.push("坏账计提比例下降");
    }
    if (key === "ar") {
      const rev = sv(P, "is", "rev"), revp = sv(P, "is", "rev", "prev");
      const cs = sv(P, "cf", "cash_sales"), csp = sv(P, "cf", "cash_sales", "prev");
      if (rev && revp && cs != null && csp != null && cs / rev < csp / revp - 0.0005) {
        flags.push("收现比下降");
      }
    }
    if (nq) {
      const gCur = nq.gross && nq.gross.cur, gPrev = nq.gross && nq.gross.prev;
      const share = function (kw, ph) {
        const t = (nq.types || []).find(function (x) { return (x.label || "").indexOf(kw) >= 0; });
        const gg = ph === "cur" ? gCur : gPrev;
        return (t && gg && t[ph] != null) ? t[ph] / gg : null;
      };
      const commC = share("商业", "cur"), commP = share("商业", "prev");
      if (commC != null && commP != null && commC > commP + 0.0005) {
        flags.push("商业承兑占比上升 " + ((commC - commP) * 100).toFixed(2) + " 个百分点");
      }
    }
    if (im && im.total && im.total.cur && im.total.prev
      && im.total.cur.rate != null && im.total.prev.rate != null) {
      const dr = im.total.cur.rate - im.total.prev.rate;
      if (dr < -0.0005) {
        const gi = (row && row.cur != null && row.prev) ? row.cur / row.prev - 1 : null;
        const cost = sv(P, "is", "cost"), costp = sv(P, "is", "cost", "prev");
        const gc = (cost != null && costp) ? Math.abs(cost) / Math.abs(costp) - 1 : null;
        if (gi != null && gc != null && gi > gc) flags.push("存货增速快于营业成本、跌价计提比例下降");
      } else if (dr > 0.01) {
        flags.push("存货跌价计提比例上升 " + (dr * 100).toFixed(2) + " 个百分点");
      }
    }
    if (key === "ap") {
      const apG = (row && row.cur != null && row.prev) ? row.cur / row.prev - 1 : null;
      const cost = sv(P, "is", "cost"), costp = sv(P, "is", "cost", "prev");
      const gc = (cost != null && costp) ? Math.abs(cost) / Math.abs(costp) - 1 : null;
      if (apG != null && gc != null && apG > gc) flags.push("应付账款增速快于营业成本（可能意味着付款周期拉长，属待验证假设）");
    }
    if (flags.length) return "需留意：" + flags.join("；") + "。以上为报表数字的直接对比，是否构成风险需结合附注原文与后续期间核对。";
    return (ac || pv || nq || im) ? "上述已列专项指标本期未见明显恶化；未列示的项目不代表没有风险。" : "";
  }

  /* ============================================================ 05 重点分析与情况概括
     不套模板：从三表两期数字、附注专项指标与补充资料里自己算、自己判断，
     写清「数据说明了什么 → 哪种解释站得住 → 什么会推翻它」。 */
  const AN = {
    pct: function (v) { return (v == null || !isFinite(v)) ? "—" : (v * 100).toFixed(2) + "%"; },
    pp: function (x) { return (x == null || !isFinite(x)) ? "—" : (x >= 0 ? "+" : "") + (x * 100).toFixed(2) + "pp"; },
    ppw: function (x) { return (x == null || !isFinite(x)) ? "—" : (x >= 0 ? "升 " : "降 ") + (Math.abs(x) * 100).toFixed(2) + " 个百分点"; },
    g: function (v) { return (v == null || !isFinite(v)) ? "—" : (v >= 0 ? "+" : "") + (v * 100).toFixed(2) + "%"; },
    gw: function (v) {
      if (v == null || !isFinite(v)) return "无可比上期";
      if (Math.abs(v) < 0.00005) return "基本持平";
      return (v > 0 ? "增长 " : "下降 ") + (Math.abs(v) * 100).toFixed(2) + "%";
    },
    amt: function (v) { return (v == null || !isFinite(v)) ? "—" : fmtYi(Math.abs(v)) + " 亿元"; },
    delta: function (v) {
      if (v == null || !isFinite(v)) return "—";
      if (Math.abs(v) < 0.00005) return "基本持平";
      return (v > 0 ? "增加 " : "减少 ") + fmtYi(Math.abs(v)) + " 亿元";
    },
    x: function (v) { return (v == null || !isFinite(v)) ? "—" : v.toFixed(2) + "×"; },
    days: function (v) { return (v == null || !isFinite(v)) ? "—" : v.toFixed(1) + " 天"; }
  };

  function anRow(k, cur, prev, kind, note) {
    let c = "—", p = "—", dd = "—";
    if (kind === "amt") {
      c = AN.amt(cur); p = AN.amt(prev);
      dd = (cur != null && prev) ? AN.g(cur / prev - 1) : "—";
    } else if (kind === "pct") {
      c = AN.pct(cur); p = AN.pct(prev);
      dd = (cur != null && prev != null) ? AN.pp(cur - prev) : "—";
    } else if (kind === "days") {
      c = AN.days(cur); p = AN.days(prev);
      dd = (cur != null && prev != null) ? ((cur - prev >= 0 ? "+" : "") + (cur - prev).toFixed(1) + " 天") : "—";
    } else if (kind === "x") {
      c = AN.x(cur); p = AN.x(prev);
      dd = (cur != null && prev != null) ? ((cur - prev >= 0 ? "+" : "") + (cur - prev).toFixed(2) + "×") : "—";
    } else {
      c = cur == null ? "—" : String(cur);
      p = prev == null ? "—" : String(prev);
    }
    return { k: k, cur: c, prev: p, d: dd, note: note || "" };
  }

  function anBase(rowkey, d, row, P) {
    const stmt = rowkey.split(".")[0], key = rowkey.split(".")[1];
    const g = function (s, k, ph) {
      const r = srow(P, s, k);
      if (!r) return null;
      const v = r[ph || "cur"];
      return v == null || !isFinite(v) ? null : v;
    };
    const ab = function (s, k, ph) { const v = g(s, k, ph); return v == null ? null : Math.abs(v); };
    const cg = function (a, b) { return (a == null || b == null || !b) ? null : a / b - 1; };
    const r2 = function (a, b) { return (a == null || b == null || !b) ? null : a / b; };
    const cur = (row && row.cur != null && isFinite(row.cur)) ? row.cur : null;
    const prev = (row && row.prev != null && isFinite(row.prev)) ? row.prev : null;
    /* 严格取「营业收入」行（is.rev）；不用「营业总收入」静默替代 */
    const rev = g("is", "rev"), revp = g("is", "rev", "prev");
    const ctx = {
      rowkey: rowkey, stmt: stmt, key: key, d: d || {}, row: row || {}, P: P || S.pack,
      g: g, ab: ab, cg: cg, r2: r2,
      cur: cur, prev: prev, chg: cg(cur, prev),
      rev: rev, revp: revp, gRev: cg(rev, revp),
      cost: ab("is", "cost"), costp: ab("is", "cost", "prev"),
      ta: g("bs", "assets_total"), tap: g("bs", "assets_total", "prev"),
      ac: agingCalc(d && d.aging),
      tc: turnoverCalc(P, rowkey),
      pv: (d && d.provision && d.provision.status === "found") ? d.provision : null,
      nq: (d && d.notesQuality && d.notesQuality.status === "found") ? d.notesQuality : null,
      im: (d && d.impairment && d.impairment.status === "found") ? d.impairment : null,
      look: notesLook(d, row && row.name, cur, prev),
      biz: ((d && d.business) || []).filter(function (b) { return b.source !== "none" && isProseBiz(b.text); })
    };
    ctx.gCost = cg(ctx.cost, ctx.costp);
    return ctx;
  }

  /* ---------- 通用兜底：只有两期报表数字时，也能算出规模、占比与相对变化 ---------- */
  function anGeneric(c) {
    const name = (c.row && c.row.name) || c.key;
    const g = c.g, r2 = c.r2, cg = c.cg;
    if (c.cur == null) {
      return {
        verdict: "limited", headline: name + " 本期没有可比数字",
        lead: "这一行没有解析出本期金额，无法展开分析；请对照年报原文核对。",
        metrics: [], paragraphs: [],
        boundary: ["缺少本期与上期两期数字。"], tracking: []
      };
    }
    const isIs = c.stmt === "is";
    /* 各家报表符号约定不同：费用/损失可能填正也可能填负，支出类现金流同理，先统一成绝对值再比 */
    const absIs = isIs && /^(cost|cost_total|tax_surcharge|selling|admin|rd|finance_exp|interest_exp|fee_exp|asset_impair|credit_impair|nonop_exp|income_tax|minority_pl)$/.test(c.key);
    const cfOut = c.stmt === "cf" && /^(buy_goods|pay_staff|pay_tax|other_op_out|op_out_total|capex|invest_pay|invest_out_total|dividend_pay|fin_out_total)$/.test(c.key);
    const v = (absIs || cfOut) ? Math.abs(c.cur) : c.cur;
    const p = c.prev == null ? null : ((absIs || cfOut) ? Math.abs(c.prev) : c.prev);
    const chg = cg(v, p);
    const profitKey = isIs && /^(op_profit|total_profit|net_profit|np_parent)$/.test(c.key);
    const lossKey = isIs && /^(tax_surcharge|asset_impair|credit_impair|nonop_exp|interest_exp|fee_exp|income_tax)$/.test(c.key);
    const gainKey = isIs && /^(other_income|invest_income|nonop_inc|disposal|fv_change)$/.test(c.key);
    let anchorName = "", anchorG = null, anchorCur = null, anchorPrev = null, shareC = null, shareP = null, shareLabel = "";
    if (c.stmt === "bs" && !/^(assets_total|le_total)$/.test(c.key)) {
      anchorName = "资产总计"; anchorG = cg(c.ta, c.tap); anchorCur = c.ta; anchorPrev = c.tap; shareLabel = "总资产";
      shareC = r2(v, c.ta); shareP = r2(p, c.tap);
    } else if (isIs && !/^(rev|rev_total)$/.test(c.key)) {
      anchorName = "营业收入"; anchorG = c.gRev; anchorCur = c.rev; anchorPrev = c.revp; shareLabel = "营业收入";
      shareC = r2(v, c.rev); shareP = r2(p, c.revp);
    } else if (c.stmt === "cf") {
      if (/^(cash_sales|tax_refund|other_op_in|op_in_total|pay_staff|pay_tax|other_op_out)$/.test(c.key)) {
        anchorName = "营业收入"; anchorG = c.gRev; anchorCur = c.rev; anchorPrev = c.revp; shareLabel = "营业收入";
        shareC = r2(v, c.rev); shareP = r2(p, c.revp);
      } else if (/^(buy_goods|op_out_total)$/.test(c.key)) {
        anchorName = "营业成本"; anchorG = c.gCost; anchorCur = c.cost; anchorPrev = c.costp; shareLabel = "营业成本";
        shareC = r2(v, c.cost); shareP = r2(p, c.costp);
      } else if (c.key === "invest_pay") {
        shareLabel = "投资活动现金流出小计";
        shareC = r2(v, g("cf", "invest_out_total")); shareP = r2(p, g("cf", "invest_out_total", "prev"));
      } else if (/^(dividend_pay|fin_out_total)$/.test(c.key)) {
        shareLabel = "筹资活动现金流出小计";
        shareC = r2(v, g("cf", "fin_out_total")); shareP = r2(p, g("cf", "fin_out_total", "prev"));
      } else if (/^(borrow|fin_in_total)$/.test(c.key)) {
        shareLabel = "筹资活动现金流入小计";
        shareC = r2(v, g("cf", "fin_in_total")); shareP = r2(p, g("cf", "fin_in_total", "prev"));
      }
    }
    const gap = (chg != null && anchorG != null) ? chg - anchorG : null;
    const shareD = (shareC != null && shareP != null) ? shareC - shareP : null;
    const faster = gap != null && gap > 0.05;
    const slower = gap != null && gap < -0.05;
    let verdict = "stable";
    if (profitKey) { if (faster) verdict = "good"; else if (slower) verdict = "watch"; }
    else if (lossKey) { if (faster) verdict = "watch"; else if (slower) verdict = "good"; }
    else if (c.stmt === "bs" && faster && shareD != null && shareD > 0.002) verdict = "watch";
    else if (isIs && !gainKey && faster) verdict = "watch";
    const metrics = [];
    metrics.push(anRow(name + "（本期）", v, p, "amt", gap != null ? ("较" + anchorName + "增速 " + (gap >= 0 ? "快 " : "慢 ") + Math.abs(gap * 100).toFixed(2) + "pp") : ""));
    if (anchorName) metrics.push(anRow(anchorName + "（对照）", anchorCur, anchorPrev, "amt", "业务规模基准"));
    if (shareC != null) metrics.push(anRow("占" + shareLabel, shareC, shareP, "pct", shareD != null ? ("占比" + AN.ppw(shareD)) : ""));
    let headline = name + " " + AN.amt(v) + "，同比 " + AN.g(chg);
    if (gap != null) headline += "，" + (faster ? "快于" : slower ? "慢于" : "接近") + anchorName + "（" + AN.g(anchorG) + "）";
    if (shareD != null && Math.abs(shareD) > 0.002) headline += "，占" + shareLabel + "比重" + AN.ppw(shareD);
    const lead = name + (c.stmt === "bs" ? "期末 " : "本期 ") + AN.amt(v) + "，同比 " + AN.g(chg) + "（" + AN.delta(v - p) + "）"
      + (shareC != null ? "；占" + shareLabel + " " + AN.pct(shareC) + "（上期 " + AN.pct(shareP) + "，" + AN.ppw(shareD) + "）" : "")
      + (anchorG != null ? "。对照" + anchorName + "同比 " + AN.g(anchorG) + "，该科目" + (faster ? "扩张快于业务规模，占比在上升" : slower ? "增速慢于业务规模，占比在下降" : "与业务规模大体同步") : "")
      + "。";
    const paragraphs = [];
    paragraphs.push("规模与结构方面，" + name + (v >= p ? "增加 " : "减少 ") + AN.amt(Math.abs(v - p)) + "，增速 " + AN.g(chg) + (anchorG != null ? "；同期" + anchorName + "同比 " + AN.g(anchorG) + "，两者相差 " + (gap != null ? Math.abs(gap * 100).toFixed(2) + " 个百分点" : "—") + "。" : "。")
      + (shareD != null ? "占比由 " + AN.pct(shareP) + " 变为 " + AN.pct(shareC) + "（" + AN.ppw(shareD) + "），" + (Math.abs(shareD) < 0.002 ? "基本稳定，变动不显著。" : shareD > 0 ? "占比上升，需关注其对资产或收入结构的影响。" : "占比下降，对整体结构的影响减弱。") : ""));
    if (c.look && c.look.lines && c.look.lines.length) {
      paragraphs.push("附注构成方面，" + c.look.lines.join(""));
    } else if (c.d && c.d.composition && c.d.composition.status !== "found") {
      paragraphs.push("附注未提取到该项构成明细，无法拆分增量来源；可确认的仅为规模、增速与占比的边际变化。");
    }
    let p3 = "从边际变化看，";
    if (profitKey) p3 += faster ? "利润增速快于收入，利润率改善；需进一步区分主营业务毛利、期间费用率与非经常性损益的贡献。" : slower ? "利润增速慢于收入，利润率受成本或期间费用挤压，需拆解毛利率与期间费用率。" : "利润与收入增速接近，利润率大体稳定。";
    else if (lossKey) p3 += faster ? "费用或损失增速快于收入，对利润形成挤压，需区分一次性计提与趋势性上升。" : slower ? "费用或损失增速慢于收入，对利润的拖累减轻。" : "费用或损失与收入增速接近，对利润率的边际影响有限。";
    else if (gainKey) p3 += faster ? "收益增长快于收入，对利润形成正向贡献，但需区分经常性与非经常性损益。" : slower ? "收益增长慢于收入，对利润的增量贡献有限。" : "收益与收入增速接近，对利润率影响有限。";
    else if (c.stmt === "bs") {
      if (faster && verdict === "watch") p3 += "增速快于总资产且占比上升，可能来自业务扩张的自然增加，也可能来自结构变化或并表；在缺少附注明细的情况下，列为需跟踪的边际变化。";
      else if (faster) p3 += "增速快于总资产，但占总资产 " + AN.pct(shareC) + "、占比变化 " + AN.ppw(shareD) + "，体量有限，暂不构成结构性问题；若占比持续上升则需进一步跟踪。";
      else if (slower) p3 += "增速慢于总资产，占比下降，表明该项并非资产扩张的主要驱动因素；若下期反超总资产增速，再重新评估。";
      else if (anchorG == null) p3 += "资产总计为报表规模基准，本身不具备占比含义；结构变化需结合各分项占比与增速分析。";
      else p3 += "与总资产增速接近，占比基本稳定，仅凭余额变动不足以判断经营质量，需结合对应科目分析。";
    } else if (c.stmt === "is") p3 += faster ? "增速快于收入，占比上升，需判断其属于经营性投入还是非经常性项目。" : slower ? "增速慢于收入，占比下降，对利润率的边际影响有限。" : "与收入增速接近，对利润率的边际影响有限。";
    else if (c.stmt === "cf") p3 += anchorG != null ? "现金流项目需考察其与收入或成本的匹配程度；单期变动可能来自收付节奏，应结合应收、应付与存货变动分析。" : "现金流项目单期变动可能受收付节奏及理财、融资安排影响，需结合经营、投资与筹资活动对应项目分析。";
    else p3 += "需结合对应资产负债表与利润表项目分析，仅凭余额变动不足以判断经营质量。";
    paragraphs.push(p3);
    const boundary = [
      anchorG != null ? (faster ? "若下期增速回落到基准以下、占比不再上升，则本期更像阶段性变化；若继续快于基准且占比上升，需要查附注明细确认来源。" : "若下期增速反超基准、占比转为上升，需要重新评估这一项对结构的影响。")
        : "若下期该项目增速与经营现金流或对应业务规模明显背离，需要结合收付节奏核对。",
      (c.look && c.look.lines && c.look.lines.length) ? "信息缺口：账龄、减值等专项附注未在本次提取结果中。" : "信息缺口：附注明细（构成、账龄、减值）未在本次提取结果中。"
    ];
    const tracking = [
      "本期同比：" + AN.g(chg) + (anchorG != null ? "（" + anchorName + " " + AN.g(anchorG) + "）" : ""),
      shareC != null ? "占" + shareLabel + "：" + AN.pct(shareC) + "（上期 " + AN.pct(shareP) + "）" : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 应收账款 ---------- */
  function anAr(c) {
    const v = c.cur, p = c.prev, gv = c.chg, g = c.g, r2 = c.r2, cg = c.cg;
    const gRev = c.gRev;
    const gap = (gv != null && gRev != null) ? gv - gRev : null;
    const shareC = r2(v, c.rev), shareP = r2(p, c.revp);
    const shareD = (shareC != null && shareP != null) ? shareC - shareP : null;
    const taC = r2(v, c.ta), taP = r2(p, c.tap);
    const cs = g("cf", "cash_sales"), csp = g("cf", "cash_sales", "prev");
    const rc = r2(cs, c.rev), rcp = r2(csp, c.revp);
    const rcD = (rc != null && rcp != null) ? rc - rcp : null;
    const gCs = cg(cs, csp);
    const notes = g("bs", "notes"), notesP = g("bs", "notes", "prev");
    const finr = g("bs", "fin_recv"), finrP = g("bs", "fin_recv", "prev");
    const allC = (v || 0) + (notes || 0) + (finr || 0);
    const allP = (p || 0) + (notesP || 0) + (finrP || 0);
    const gAll = cg(allC, allP);
    const faster = (gv != null && gRev != null) ? gv > gRev + 0.005 : false;
    const slower = (gv != null && gRev != null) ? gv < gRev - 0.005 : false;
    const cashDown = rcD != null && rcD < -0.005;
    const cashUp = rcD != null && rcD > 0.005;
    const ac = c.ac, pv = c.pv;
    const longFaster = ac && ac.longChg != null && ac.totChg != null && ac.longChg > ac.totChg + 0.001;
    const longShare = ac ? ac.longCur : null, longShareP = ac ? ac.longPrev : null;
    const rate = pv && pv.cur && pv.cur.total ? pv.cur.total.rate : null;
    const rateP = pv && pv.prev && pv.prev.total ? pv.prev.total.rate : null;
    const rateD = (rate != null && rateP != null) ? rate - rateP : null;
    const single = pv && pv.cur ? pv.cur.single : null, combo = pv && pv.cur ? pv.cur.combo : null;
    const singleP = pv && pv.prev ? pv.prev.single : null, comboP = pv && pv.prev ? pv.prev.combo : null;
    const mv = pv && pv.cur ? pv.cur.movement : null;
    const overdue = (c.d && c.d.aging && c.d.aging.overdueText) ? c.d.aging.overdueText : "";
    const mentionMA = /并购|合并范围|非同一控制|汇率|重分类/.test(c.biz.map(function (x) { return x.text || ""; }).join(" "));
    const tcCur = (c.tc && c.tc.cur) ? c.tc : null;
    const metrics = [];
    metrics.push(anRow("应收账款余额", v, p, "amt", gap != null ? ("增速较营业收入 " + (gap >= 0 ? "快 " : "慢 ") + Math.abs(gap * 100).toFixed(2) + "pp") : ""));
    metrics.push(anRow("营业收入（对照）", c.rev, c.revp, "amt", "利润表「营业收入」行"));
    if (shareC != null) metrics.push(anRow("应收 / 营业收入", shareC, shareP, "pct", shareD != null ? ("占比" + AN.ppw(shareD)) : ""));
    if (tcCur) metrics.push(anRow("周转天数（本期·平均余额）", tcCur.days, null, "days", "365 ÷ 应收账款周转率；上期缺 2021 年末余额，不计算"));
    if (rc != null) metrics.push(anRow("收现比", rc, rcp, "pct", rcD != null ? ("较上期 " + AN.ppw(rcD)) : ""));
    if (ac && ac.within) metrics.push(anRow("一年以内占比", ac.within.curShare, ac.within.prevShare, "pct", longShare != null ? ("一年以上 " + AN.pct(longShare)) : ""));
    if (rate != null) metrics.push(anRow("坏账计提比例", rate, rateP, "pct", single && combo ? ("单项 " + AN.pct(single.rate) + " / 组合 " + AN.pct(combo.rate)) : ""));
    if (gAll != null) metrics.push(anRow("三项应收合计", allC, allP, "amt", "票据+应收账款+应收款项融资，同比 " + AN.g(gAll)));

    let verdict = "stable";
    if ((faster && cashDown) || (longFaster && rateD != null && rateD < -0.003) || (rateD != null && rateD < -0.01)) verdict = "watch";
    else if (slower && !longFaster && (rcD == null || rcD >= 0)) verdict = "good";

    const headA = faster ? ("应收增速快于营业收入 " + Math.abs(gap * 100).toFixed(2) + "pp")
      : slower ? ("应收增速慢于营业收入 " + Math.abs(gap * 100).toFixed(2) + "pp")
        : "应收与营业收入增速接近";
    const headB = cashDown ? "收现比下降 " + Math.abs(rcD * 100).toFixed(2) + "pp"
      : cashUp ? "收现比上升 " + Math.abs(rcD * 100).toFixed(2) + "pp" : "";
    let headC = "";
    if (longFaster && rateD != null && rateD < -0.002) headC = "长账龄增速快于总额，且计提比例下降";
    else if (longFaster) headC = "长账龄增速快于总额，计提比例未下调";
    else if (rateD != null && rateD < -0.01) headC = "坏账计提比例下降 " + Math.abs(rateD * 100).toFixed(2) + "pp";
    const headline = [headA, headB].filter(Boolean).join("；") + (headC ? "；" + headC : "");

    /* 报表事实：只描述数字与直接对比 */
    const leadParts = [];
    leadParts.push("应收账款期末 " + AN.amt(v) + "，同比 " + AN.g(gv) + "（" + AN.delta(v - p) + "）"
      + (gap != null ? "，增速比营业收入（" + AN.g(gRev) + "）" + (gap >= 0 ? "快 " : "慢 ") + Math.abs(gap * 100).toFixed(2) + " 个百分点" : "")
      + (shareC != null ? "；占营业收入 " + AN.pct(shareC) + "（上期 " + AN.pct(shareP) + "）" : "") + "。");
    if (rc != null) leadParts.push("回款端，销售收现比 " + AN.pct(rc) + "（上期 " + AN.pct(rcp) + "，" + AN.ppw(rcD) + "）"
      + (tcCur ? "，本期周转天数 " + AN.days(tcCur.days) + "（两期平均余额口径）" : "") + "。");
    if (ac && ac.within) {
      leadParts.push("账龄结构上，一年以内占 " + AN.pct(ac.within.curShare) + "（上期 " + AN.pct(ac.within.prevShare) + "）"
        + (ac.longRows.length ? "，一年以上余额同比 " + AN.g(ac.longChg) + "，账龄总额同比 " + AN.g(ac.totChg) + (longFaster ? "，长账龄增速更快" : "，长账龄增速不快于总额") : "")
        + (rate != null ? "；坏账计提比例 " + AN.pct(rate) + "（上期 " + AN.pct(rateP) + "）" : "") + "。");
    } else if (rate != null) {
      leadParts.push("坏账计提比例 " + AN.pct(rate) + "（上期 " + AN.pct(rateP) + "）。");
    }
    leadParts.push("以上为报表与附注数字的直接对比，不构成对信用政策或坏账风险的结论。");
    const lead = leadParts.join("");

    const paragraphs = [];
    let p1 = "报表事实 · 增量与占用：应收账款增加 " + AN.amt(v - p) + "，销售收现增加 " + AN.amt((cs || 0) - (csp || 0))
      + "，营业收入增加 " + AN.amt(c.rev - c.revp) + "；"
      + (gv != null && gCs != null && gv > gCs + 0.01 ? "应收增速（" + AN.g(gv) + "）快于销售收现（" + AN.g(gCs) + "）。"
        : gv != null && gCs != null ? "应收增速（" + AN.g(gv) + "）不快于销售收现（" + AN.g(gCs) + "）。"
          : "收现数据不完整，无法对比增量与回款。")
      + (shareD != null ? "应收占营业收入比由 " + AN.pct(shareP) + " 变为 " + AN.pct(shareC) + "（" + AN.ppw(shareD) + "）。" : "");
    paragraphs.push(p1);
    if (ac && ac.longRows.length) {
      let p2 = "报表事实 · 账龄与计提：一年以内占比 " + AN.pct(ac.within.curShare) + "（上期 " + AN.pct(ac.within.prevShare) + "，" + AN.ppw(ac.within.curShare - ac.within.prevShare) + "）"
        + (longFaster ? "；一年以上余额同比 " + AN.g(ac.longChg) + "，快于账龄总额 " + AN.g(ac.totChg)
          : "；一年以上余额同比 " + AN.g(ac.longChg) + "，不快于账龄总额 " + AN.g(ac.totChg)) + "。";
      if (rate != null) {
        p2 += "坏账计提比例 " + AN.pct(rate) + "（上期 " + AN.pct(rateP) + "，" + AN.ppw(rateD) + "）";
        if (single && combo && singleP && comboP) {
          p2 += "，其中单项计提 " + AN.pct(singleP.rate) + " → " + AN.pct(single.rate) + "、组合计提 " + AN.pct(comboP.rate) + " → " + AN.pct(combo.rate);
        }
        p2 += "。";
        if (mv && mv.charge != null) {
          p2 += "本期坏账准备期初 " + AN.amt(mv.open) + "，计提 " + AN.amt(mv.charge)
            + (mv.reversal != null ? "、转回 " + AN.amt(mv.reversal) : "")
            + (mv.writeoff != null ? "、核销 " + AN.amt(mv.writeoff) : "")
            + "，期末 " + AN.amt(mv.close) + "；准备净额" + (mv.close >= mv.open ? "增加 " : "减少 ") + AN.amt(Math.abs(mv.close - mv.open))
            + "，应收账款原值同比 " + AN.g(ac.totChg) + "。"
            + (ac.totChg != null && mv.open && (mv.close - mv.open) / mv.open < ac.totChg
              ? "准备净额增幅低于应收原值增幅，整体计提比例因此下降（这是算术结果，不直接说明计提是否充分）。" : "");
        }
      }
      paragraphs.push(p2);
    } else if (rate != null) {
      paragraphs.push("报表事实 · 坏账计提比例 " + AN.pct(rate) + "（上期 " + AN.pct(rateP) + "）；附注没有提取到完整账龄表，无法判断长账龄迁移。");
    }

    /* 分析假设：与事实分开写，逐条标明待验证 */
    const tests = [];
    tests.push("收入规模带动：应收占营业收入比" + (shareD != null ? AN.ppw(shareD) : "—")
      + (shareD != null && shareD <= 0.01 ? "，占比变化不大，规模因素可能解释大部分增量（待验证）" : "，单靠规模解释不了占比变化（待验证）"));
    if (cashDown) tests.push("放宽信用政策 / 回款变慢：应收增速快于收入且收现比下降，方向一致，但需要账龄、逾期与信用政策原文确认（待验证）");
    else if (cashUp) tests.push("放宽信用政策：若靠放宽赊销推动增长，收现比通常下降；本期收现比反而" + AN.ppw(rcD) + "，该假设得不到支持");
    if (longFaster) tests.push("客户回款能力下降：长账龄增速快于总额" + (rateD != null && rateD > 0 ? "，但计提比例上调，风险可能已部分反映" : "，需核对单项计提明细与逾期账龄") + "（待验证）");
    if (overdue) tests.push("逾期情况：年报附注写明「" + overdue.replace(/。$/, "") + "」" + (/无重大逾期|无逾期/.test(overdue) ? "，与「坏账风险上升」的假设相反" : "，可作为逾期情况的直接证据"));
    if (mentionMA) tests.push("并表 / 汇率 / 重分类：年报正文出现相关表述，但未见金额拆分（待核对）");
    paragraphs.push("分析假设（需更多证据验证，不作为结论）：" + tests.join("；") + "。"
      + "现有证据只能说明应收增速与收入、收现、账龄之间的相对变化，不能确认公司通过放宽赊销推动增长，也不能确认坏账风险上升或下降。");

    const boundary = [
      "信息缺口：前五名客户集中度、关联方占比、逾期账龄明细、期后回款、信用政策原文未在本次提取的附注表中。",
      "若下期应收增速回落到营业收入增速以下且收现比回升，本期偏快的应收可能只是结算节奏（待核对）。",
      longFaster ? "若一年以上占比继续上升且计提比例不跟进，需重新核对；若长账龄增速回落、计提比例回升，则需重新评估。" 
        : "若长账龄余额增速反超总额、或坏账计提比例下调，需要重新核对账龄与计提是否匹配。",
      mentionMA ? "并表 / 汇率 / 重分类对余额的影响需核对附注金额拆分。" : "年报正文未检索到并表 / 汇率 / 重分类的金额拆分说明。"
    ];
    const tracking = [
      "应收增速 vs 营业收入增速：" + AN.g(gv) + " vs " + AN.g(gRev) + (gap != null ? "（" + (gap >= 0 ? "+" : "") + (gap * 100).toFixed(2) + "pp）" : ""),
      rc != null ? "收现比：" + AN.pct(rc) + "（上期 " + AN.pct(rcp) + "）" : null,
      (ac && ac.longRows.length) ? "一年以上占比：" + AN.pct(longShare) + "（上期 " + AN.pct(longShareP) + "）；长账龄余额同比 " + AN.g(ac.longChg) : null,
      rate != null ? "坏账计提比例：" + AN.pct(rate) + "（上期 " + AN.pct(rateP) + "）" : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 存货 ---------- */
  function anInventory(c) {
    const v = c.cur, p = c.prev, gv = c.chg, g = c.g, r2 = c.r2, cg = c.cg;
    const gCost = c.gCost;
    const gap = (gv != null && gCost != null) ? gv - gCost : null;
    const faster = gap != null && gap > 0.005;
    const slower = gap != null && gap < -0.005;
    const im = c.im;
    const tot = im && im.total && im.total.cur ? im.total.cur : null;
    const totP = im && im.total && im.total.prev ? im.total.prev : null;
    const rate = tot ? tot.rate : null, rateP = totP ? totP.rate : null;
    const rateD = (rate != null && rateP != null) ? rate - rateP : null;
    const mv = im && im.movement ? im.movement.total : null;
    const classes = (im && im.classes) || [];
    const topCls = classes.slice().sort(function (a, b) { return ((b.cur || {}).gross || 0) - ((a.cur || {}).gross || 0); })[0];
    const topShareC = (topCls && tot && topCls.cur && topCls.cur.gross != null) ? topCls.cur.gross / tot.gross : null;
    const topShareP = (topCls && totP && topCls.prev && topCls.prev.gross != null) ? topCls.prev.gross / totP.gross : null;
    const highRate = classes.slice().sort(function (a, b) { return ((b.cur || {}).rate || 0) - ((a.cur || {}).rate || 0); })[0];
    const dayC = (v != null && c.cost) ? v / c.cost * 365 : null;
    const dayP = (p != null && c.costp) ? p / c.costp * 365 : null;
    const taShareC = r2(v, c.ta), taShareP = r2(p, c.tap);
    const metrics = [];
    metrics.push(anRow("存货余额", v, p, "amt", gap != null ? ("增速较营业成本 " + (gap >= 0 ? "快 " : "慢 ") + Math.abs(gap * 100).toFixed(2) + "pp") : ""));
    metrics.push(anRow("营业成本（对照）", c.cost, c.costp, "amt", "业务规模基准"));
    if (c.tc && c.tc.cur) metrics.push(anRow("周转天数（本期·平均余额）", c.tc.days, null, "days", "365 ÷ 存货周转率；上期缺 2021 年末余额，不计算"));
    if (dayC != null) metrics.push(anRow("存货 / 营业成本 × 365", dayC, dayP, "days", "期末余额口径，可比两期"));
    if (rate != null) metrics.push(anRow("跌价计提比例", rate, rateP, "pct", rateD != null ? ("较上期 " + AN.ppw(rateD)) : ""));
    if (topCls && topShareC != null) metrics.push(anRow("最大类别占比", topShareC, topShareP, "pct", topCls.label + "，计提率 " + AN.pct(topCls.cur && topCls.cur.rate)));
    if (mv && mv.charge != null) metrics.push(anRow("本期计提 / 期初准备", mv.open ? mv.charge / mv.open : null, null, "pct", "转回+核销 " + AN.amt((mv.writeoff || 0) + (mv.reversal || 0))));
    if (taShareC != null) metrics.push(anRow("占总资产", taShareC, taShareP, "pct", ""));
    let verdict = "stable";
    if (faster && (rateD == null || rateD <= 0.002)) verdict = "watch";
    else if (slower && (rateD == null || rateD >= -0.003)) verdict = "good";
    let headline;
    if (faster && (rateD == null || rateD <= 0.002)) headline = "存货增速快于营业成本，跌价计提没有同步上调，积压风险需要跟踪";
    else if (faster) headline = "存货增速快于营业成本，但跌价计提同步收紧，风险已有部分反映";
    else if (slower) headline = "存货增速慢于营业成本，周转在加快，跌价压力缓和";
    else headline = "存货与营业成本增速接近，周转大体平稳";
    if (im && highRate && highRate.cur && highRate.cur.rate > 0.05 && highRate.cur.rate > ((highRate.prev && highRate.prev.rate) || 0) + 0.01) {
      headline += "；" + highRate.label + "计提比例升幅较大";
    }
    const lead = "存货期末 " + AN.amt(v) + "，同比 " + AN.g(gv) + "（" + AN.delta(v - p) + "），"
      + (gap != null ? (gap >= 0 ? "快于" : "慢于") + "营业成本（" + AN.g(gCost) + "）" + Math.abs(gap * 100).toFixed(2) + " 个百分点" : "营业成本增速缺失")
      + (dayC != null ? "；按期末余额/营业成本算的周转天数 " + AN.days(dayC) + "（上期 " + AN.days(dayP) + "）" : "")
      + (taShareC != null ? "；占总资产 " + AN.pct(taShareC) + "（上期 " + AN.pct(taShareP) + "）" : "") + "。"
      + (rate != null ? "整体跌价计提比例 " + AN.pct(rate) + "（上期 " + AN.pct(rateP) + "），" + (rateD > 0.002 ? "在收紧" : rateD < -0.002 ? "在放松" : "基本持平") + "。" : "")
      + (verdict === "good" ? "从增速对比看，存货没有积压，去库存对现金流与跌价压力偏有利。" : verdict === "watch" ? "增速快于成本且计提未上调，是需要重点核查的组合。" : "存货与成本基本同步，当前数据不足以判断是主动备货还是被动积压。");
    const paragraphs = [];
    paragraphs.push("规模与周转方面，存货增速（" + AN.g(gv) + "）" + (faster ? "快于" : slower ? "慢于" : "接近") + "营业成本（" + AN.g(gCost) + "）"
      + (dayC != null && dayP != null ? "，期末余额口径周转天数由 " + AN.days(dayP) + " 变为 " + AN.days(dayC) + (dayC > dayP ? "，周转放缓" : "，周转加快") : "")
      + (c.gRev != null ? "；同期营业收入 " + AN.g(c.gRev) : "") + "。"
      + (slower ? "存货增速低于营业成本增速，库存消耗快于成本结转，未见囤货迹象。" : faster ? "存货增速快于营业成本，周转放缓；但仅凭余额无法区分「订单备货」与「需求不及预期」。" : "存货与营业成本同速增长，周转速度无明显变化。"));
    if (im && tot) {
      let p2 = "结构与跌价准备方面，期末存货原值 " + AN.amt(tot.gross) + "，跌价准备 " + AN.amt(tot.prov) + "，计提比例 " + AN.pct(rate) + "（上期 " + AN.pct(rateP) + "）";
      if (topCls && topCls.cur) {
        p2 += "；余额最大的「" + topCls.label + "」占 " + AN.pct(topShareC) + "（上期 " + AN.pct(topShareP) + "），本身同比 " + AN.g(cg(topCls.cur.gross, topCls.prev && topCls.prev.gross)) + "，计提比例 " + AN.pct(topCls.cur.rate) + "（上期 " + AN.pct(topCls.prev && topCls.prev.rate) + "）";
      }
      p2 += "。";
      if (highRate && highRate.cur && highRate.cur.rate > 0 && highRate !== topCls) {
        p2 += "计提比例最高的是「" + highRate.label + "」" + AN.pct(highRate.cur.rate) + "（上期 " + AN.pct(highRate.prev && highRate.prev.rate) + "）。";
      }
      if (mv && mv.charge != null) {
        p2 += "跌价准备期初 " + AN.amt(mv.open) + "，本期计提 " + AN.amt(mv.charge)
          + (mv.reversal != null ? "、转回 " + AN.amt(mv.reversal) : "")
          + (mv.writeoff != null ? "、转销/核销 " + AN.amt(mv.writeoff) : "")
          + "，期末 " + AN.amt(mv.close) + "，准备净额" + (mv.close >= mv.open ? "增加 " : "减少 ") + AN.amt(Math.abs(mv.close - mv.open)) + "。"
          + (mv.charge > Math.abs(mv.close - mv.open) ? "计提额大于准备净额变动，说明本期同时发生转销或转回，部分减值风险已出表。" : "");
      }
      paragraphs.push(p2);
    } else if (c.look && c.look.lines && c.look.lines.length) {
      paragraphs.push("附注构成上：" + c.look.lines.join(""));
    }
    let p3 = "从边际变化看，";
    if (faster) {
      p3 += "存货增速快于营业成本，若对应在手订单增加，属主动备货；若收入增速同步放缓、成品库存占比上升且跌价准备计提比例未上调，则更接近积压。"
        + (rateD != null && rateD > 0.002 ? "本期计提比例" + AN.ppw(rateD) + "，减值端已反映部分风险。" : "本期计提比例未明显上调，需重点跟踪。");
    } else if (slower) {
      p3 += "存货增速慢于营业成本，去库存对经营现金流与跌价压力偏有利；"
        + (rate != null ? "整体计提比例 " + AN.pct(rate) + "（上期 " + AN.pct(rateP) + "），" + (rateD != null && rateD > 0.005 ? "计提比例上升，说明公司对部分类别更审慎，并不代表整体积压。" : "未见通过少提跌价准备调节利润的迹象。") : "");
    } else {
      p3 += "存货与营业成本同向变动，需结合收入、在手订单与库龄判断备货性质；现有附注未提供库龄与订单数据。";
    }
    paragraphs.push(p3);
    const boundary = [
      faster ? "若下期存货增速回落到成本增速以下、或计提比例上调，积压担忧会缓和；若收入增速同时放缓且计提不动，则要按积压处理。" : "若下期存货增速反超成本、且跌价计提比例没有同步上调，需重新评估积压风险。",
      "若「" + (topCls ? topCls.label : "最大类别") + "」占比继续上升、而其计提比例下降，需要核对可变现净值假设。",
      "信息缺口：库龄结构、在手订单、期后售价与分产品毛利率未接入。"
    ];
    const tracking = [
      "存货增速 vs 营业成本增速：" + AN.g(gv) + " vs " + AN.g(gCost) + (gap != null ? "（" + (gap >= 0 ? "+" : "") + (gap * 100).toFixed(2) + "pp）" : ""),
      dayC != null ? "期末余额口径周转天数：" + AN.days(dayC) + "（上期 " + AN.days(dayP) + "）" : null,
      rate != null ? "跌价计提比例：" + AN.pct(rate) + "（上期 " + AN.pct(rateP) + "）" : null,
      topCls ? "最大类别「" + topCls.label + "」占比 " + AN.pct(topShareC) + "、计提比例 " + AN.pct(topCls.cur && topCls.cur.rate) : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 应付账款 ---------- */
  function anAp(c) {
    const v = c.cur, p = c.prev, gv = c.chg, g = c.g, cg = c.cg, r2 = c.r2;
    const gCost = c.gCost;
    const gap = (gv != null && gCost != null) ? gv - gCost : null;
    const faster = gap != null && gap > 0.005;
    const slower = gap != null && gap < -0.005;
    const npay = c.ab("bs", "notes_pay"), npayP = c.ab("bs", "notes_pay", "prev");
    const gNpay = cg(npay, npayP);
    const allC = (v != null) ? v + (npay || 0) : null;
    const allP = (p != null) ? p + (npayP || 0) : null;
    const gAll = cg(allC, allP);
    const gapAll = (gAll != null && gCost != null) ? gAll - gCost : null;
    const allFaster = gapAll != null && gapAll > 0.005;
    const allSlower = gapAll != null && gapAll < -0.005;
    const reclass = faster && npay != null && gAll != null && !allFaster && gNpay != null && gNpay < -0.05;
    const dayC = (v != null && c.cost) ? v / c.cost * 365 : null;
    const dayP = (p != null && c.costp) ? p / c.costp * 365 : null;
    const ocf = g("cf", "ocf"), ocfP = g("cf", "ocf", "prev");
    const np = g("is", "net_profit"), npp = g("is", "net_profit", "prev");
    const ratio = r2(ocf, np), ratioP = r2(ocfP, npp);
    const cfs = (c.P.statements && c.P.statements.cfs && c.P.statements.cfs.rows) || [];
    const cv = function (k) { const r = cfs.find(function (x) { return x.key === k; }); return r && r.cur != null ? r.cur : null; };
    const sap = cv("s_ap"), sar = cv("s_ar");
    const sapRatio = (sap != null && ocf) ? sap / Math.abs(ocf) : null;
    const taShareC = r2(v, c.ta), taShareP = r2(p, c.tap);
    const metrics = [];
    metrics.push(anRow("应付账款余额", v, p, "amt", gap != null ? ("增速较营业成本 " + (gap >= 0 ? "快 " : "慢 ") + Math.abs(gap * 100).toFixed(2) + "pp") : ""));
    metrics.push(anRow("营业成本（对照）", c.cost, c.costp, "amt", "业务规模基准"));
    if (c.tc && c.tc.cur) metrics.push(anRow("周转天数（本期·平均余额）", c.tc.days, null, "days", "365 ÷ 应付账款周转率；上期缺 2021 年末余额，不计算"));
    if (dayC != null) metrics.push(anRow("应付 / 营业成本 × 365", dayC, dayP, "days", "期末余额口径，可比两期"));
    if (npay != null) metrics.push(anRow("应付票据余额", npay, npayP, "amt", "与应付账款合看结算方式"));
    if (npay != null && gAll != null) metrics.push(anRow("应付账款 + 应付票据", allC, allP, "amt", "同比 " + AN.g(gAll) + "，较营业成本 " + (gapAll >= 0 ? "快 " : "慢 ") + Math.abs((gapAll || 0) * 100).toFixed(2) + "pp"));
    if (ocf != null) metrics.push(anRow("经营现金流净额", ocf, ocfP, "amt", ratio != null ? ("净现比 " + AN.x(ratio) + "（上期 " + AN.x(ratioP) + "）") : ""));
    if (sap != null && ocf) metrics.push(anRow("经营性应付项目增加", sap, null, "amt", "占经营现金流 " + AN.pct(sapRatio)));
    if (taShareC != null) metrics.push(anRow("占总资产", taShareC, taShareP, "pct", ""));
    let verdict = "stable";
    if (faster && allFaster) verdict = "watch";
    else if (reclass) verdict = (sapRatio != null && sapRatio > 0.25) ? "watch" : "stable";
    else if (faster) verdict = "watch";
    else if (slower && (sap == null || sap <= 0)) verdict = "good";
    let headline;
    if (reclass) {
      headline = "应付账款 " + AN.g(gv) + " 快于成本 " + AN.g(gCost) + "，但应付票据 " + AN.g(gNpay) + "，两项合计 " + AN.g(gAll) + "，"
        + (allSlower ? "慢于成本，更像结算从票据转向赊账，而非整体占用上游增加" : "与成本接近，更多是结算方式变化")
        + (sapRatio != null && sapRatio > 0.25 ? "；不过经营现金流对经营性应付增加依赖偏高" : "");
    } else if (faster) {
      headline = "应付账款 " + AN.g(gv) + " 快于营业成本 " + AN.g(gCost) + "，付款周期在拉长";
      if (sapRatio != null && sapRatio > 0.25) headline += "；经营现金流对占用上游依赖偏高";
    } else if (slower) headline = "应付账款 " + AN.g(gv) + " 慢于营业成本 " + AN.g(gCost) + "，没有靠拉长账期占用上游资金";
    else headline = "应付账款与营业成本基本同步，付款节奏没有明显变化";
    if (!reclass && npay != null && gNpay != null && gNpay < -0.05 && gv > 0) headline += "；应付票据下降、应付账款上升，结算在从票据转向赊账";
    const lead = "应付账款期末 " + AN.amt(v) + "，同比 " + AN.g(gv) + "（" + AN.delta(v - p) + "）"
      + (gap != null ? "，" + (gap >= 0 ? "快于" : "慢于") + "营业成本（" + AN.g(gCost) + "）" + Math.abs(gap * 100).toFixed(2) + " 个百分点" : "")
      + (npay != null && gAll != null ? "；应付票据 " + AN.amt(npay) + "（同比 " + AN.g(gNpay) + "），两项合计 " + AN.amt(allC) + "，同比 " + AN.g(gAll) + "，" + (allFaster ? "快于" : allSlower ? "慢于" : "接近") + "营业成本" : "")
      + (dayC != null ? "；期末余额口径付款天数 " + AN.days(dayC) + "（上期 " + AN.days(dayP) + "）" : "")
      + (taShareC != null ? "；占总资产 " + AN.pct(taShareC) + "（上期 " + AN.pct(taShareP) + "）" : "") + "。"
      + (ocf != null ? "经营现金流 " + AN.amt(ocf) + "（同比 " + AN.g(cg(ocf, ocfP)) + "），净现比 " + AN.x(ratio) + "（上期 " + AN.x(ratioP) + "）" + (sap != null ? "，其中经营性应付项目增加 " + AN.amt(sap) + "，占经营现金流 " + AN.pct(sapRatio) : "") + "。" : "")
      + (verdict === "watch"
        ? (sapRatio != null && sapRatio > 0.25
          ? (reclass ? "合并应付票据后，对上游的总占用并未明显快于营业成本，但经营现金流对经营性应付项目增加的依赖度偏高，该部分改善的可持续性需审慎评估。" : "应付账款增速快于营业成本，且经营现金流对占用上游资金的依赖度偏高，该部分改善的可持续性需审慎评估。")
          : "应付账款增速快于营业成本，需跟踪付款周期是否继续拉长，以及现金流是否同步改善。")
        : reclass ? "仅看应付账款增速易被解读为账期拉长，合并应付票据后更接近结算结构变化，暂未见对上游整体占用增加。" : "应付账款增速未明显快于营业成本，暂未见通过拖长账期改善现金流的迹象。");
    const paragraphs = [];
    let p1 = "从应付账款与营业成本的匹配看，营业成本同比 " + AN.g(gCost) + "，应付账款同比 " + AN.g(gv) + "，"
      + (faster ? "应付账款增速快于营业成本 " + Math.abs(gap * 100).toFixed(2) + " 个百分点，可能来自采购规模扩张快于成本结转，也可能来自付款周期拉长。"
        : slower ? "应付账款增速慢于营业成本，采购付款节奏未见明显拖延。" : "两者增速接近，应付账款随业务规模自然增长。");
    if (npay != null) {
      p1 += "同期应付票据 " + AN.amt(npay) + "，同比 " + AN.g(gNpay)
        + (gAll != null ? "；两项合计 " + AN.amt(allC) + "，同比 " + AN.g(gAll) + "，" + (allFaster ? "仍快于" : allSlower ? "反而慢于" : "与") + "营业成本（" + AN.g(gCost) + "）" + (allFaster ? "，对上游资金占用上升。" : allSlower ? "，票据下降抵消了应付账款增长，结算方式变化、对上游总占用未增加。" : "接近，总占用大体稳定。") : "。")
        + (gNpay != null && gNpay < -0.05 && gv > 0 ? "仅看应付账款会误判为付款周期拉长，需与应付票据合并判断。" : "");
    }
    const buy = c.ab("cf", "buy_goods"), buyP = c.ab("cf", "buy_goods", "prev");
    if (buy != null) p1 += "现金流量表中购买商品、接受劳务支付的现金同比 " + AN.g(cg(buy, buyP)) + "。";
    paragraphs.push(p1);
    if (ocf != null && np != null) {
      let p2 = "从经营现金流质量看，经营活动现金流量净额 " + AN.amt(ocf) + "，同比 " + AN.g(cg(ocf, ocfP)) + "，净利润同比 " + AN.g(cg(np, npp)) + "，净现比由 " + AN.x(ratioP) + " 变为 " + AN.x(ratio) + "。";
      if (sap != null) {
        p2 += "补充资料显示经营性应付项目增加 " + AN.amt(sap) + "（占经营活动现金流量净额 " + AN.pct(sapRatio) + "）"
          + (sar != null ? "，同期经营性应收项目" + (sar >= 0 ? "减少 " : "增加 ") + AN.amt(Math.abs(sar)) : "") + "。";
        if (sap > 0 && sapRatio > 0.3) p2 += "这意味着经营现金流中有相当一部分来自对上游资金的占用，而非利润或回款本身；若付款周期回归常态，该部分现金流将发生回吐。";
        else if (sap > 0) p2 += "应付项目增加对现金流有正向贡献，但占比有限，利润与回款仍是主要来源。";
        else p2 += "应付项目未成为经营现金流的主要来源。";
      } else {
        p2 += "补充资料未完整解析出经营性应付项目，无法量化应付对现金流的贡献，需对照年报补充资料核对。";
      }
      paragraphs.push(p2);
    }
    let p3 = "综合来看，";
    if (reclass && sapRatio != null && sapRatio > 0.3) p3 += "合并应付票据后，对上游的总占用并未明显快于营业成本，不能仅凭应付账款增速认定「拉长账期美化现金流」；但经营现金流对经营性应付项目增加（" + AN.pct(sapRatio) + "）依赖偏高，该部分改善仍带有时间差成分，需结合其他应付款明细核对。";
    else if (reclass) p3 += "仅看应付账款增速快于营业成本易误判为账期拉长；合并应付票据后，两项合计" + (allSlower ? "慢于" : "接近") + "营业成本，本期更接近结算方式由票据转向赊账；衡量对上游资金的占用应看两项合计。";
    else if (faster && sapRatio != null && sapRatio > 0.3) p3 += "应付账款增速快于营业成本，且经营现金流高度依赖经营性应付项目增加，说明本期现金流改善中一部分来自付款时间差而非经营改善；若下期应付增速回落，现金流大概率同步回落，应重点考察剔除应付影响后的利润与回款质量。";
    else if (faster) p3 += "应付账款增速快于营业成本，存在付款周期拉长的迹象，但尚不足以认定占用上游资金，需核对逾期明细与票据结算比例。";
    else if (slower) p3 += "应付账款增速慢于营业成本，未见通过拖长账期改善现金流的迹象；付款节奏与采购规模基本匹配。";
    else p3 += "应付账款与营业成本同向变动，暂无需特别解读，继续观察是否出现持续快于营业成本的增长。";
    paragraphs.push(p3);
    const boundary = [
      reclass ? "若下期两项合计仍慢于成本，说明只是结算结构在票据与赊账之间切换；若两项合计转为快于成本，才说明在拉长付款周期。" : (faster ? "若下期应付增速回落到成本增速以下，且经营现金流没有明显下滑，说明本期更多是采购/结算节奏而非持续占用上游。" : "若下期应付增速反超成本、经营现金流改善又主要来自应付增加，需要重新评估现金流质量。"),
      "信息缺口：逾期账款明细、供应商集中度、票据与赊账的结算比例未接入。"
    ];
    const tracking = [
      "应付账款增速 vs 营业成本增速：" + AN.g(gv) + " vs " + AN.g(gCost) + (gap != null ? "（" + (gap >= 0 ? "+" : "") + (gap * 100).toFixed(2) + "pp）" : ""),
      (npay != null && gAll != null) ? ("应付账款+应付票据增速：" + AN.g(gAll) + "（营业成本 " + AN.g(gCost) + "）") : null,
      dayC != null ? "期末余额口径付款天数：" + AN.days(dayC) + "（上期 " + AN.days(dayP) + "）" : null,
      ocf != null ? "经营现金流：" + AN.amt(ocf) + "；净现比 " + AN.x(ratio) : null,
      sap != null && ocf ? "经营性应付增加占经营现金流：" + AN.pct(sapRatio) : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 应收票据 ---------- */
  function anNotes(c) {
    const v = c.cur, p = c.prev, gv = c.chg, g = c.g, cg = c.cg, r2 = c.r2;
    const nq = c.nq;
    const ar = c.g("bs", "ar"), arP = c.g("bs", "ar", "prev");
    const fr = c.g("bs", "fin_recv"), frP = c.g("bs", "fin_recv", "prev");
    const allC = (v || 0) + (ar || 0) + (fr || 0);
    const allP = (p || 0) + (arP || 0) + (frP || 0);
    const gAll = cg(allC, allP);
    const gAr = cg(ar, arP), gFr = cg(fr, frP);
    const gRev = c.gRev;
    const comboLabel = (ar != null && fr != null) ? "三项应收合计" : (fr != null ? "应收票据+应收款项融资" : "应收票据+应收账款");
    const comboShort = (ar != null && fr != null) ? "三项合计" : "两项合计";
    let commC = null, commP = null, bankC = null, bankP = null;
    if (nq) {
      const grossC = nq.gross && nq.gross.cur, grossP = nq.gross && nq.gross.prev;
      const findType = function (kw) { return (nq.types || []).find(function (x) { return (x.label || "").indexOf(kw) >= 0; }); };
      const bt = findType("商业"), kt = findType("银行");
      commC = (bt && grossC && bt.cur != null) ? bt.cur / grossC : null;
      commP = (bt && grossP && bt.prev != null) ? bt.prev / grossP : null;
      bankC = (kt && grossC && kt.cur != null) ? kt.cur / grossC : null;
      bankP = (kt && grossP && kt.prev != null) ? kt.prev / grossP : null;
    }
    const commD = (commC != null && commP != null) ? commC - commP : null;
    const provRate = (nq && nq.provision && nq.gross && nq.gross.cur && nq.provision.cur != null) ? nq.provision.cur / nq.gross.cur : null;
    const provRateP = (nq && nq.provision && nq.gross && nq.gross.prev && nq.provision.prev != null) ? nq.provision.prev / nq.gross.prev : null;
    const pledged = nq && nq.pledged ? nq.pledged : null;
    const endorsed = (nq && nq.endorsed && nq.endorsed.total) ? nq.endorsed.total.unterm : null;
    const grossC = nq && nq.gross ? nq.gross.cur : null;
    const metrics = [];
    metrics.push(anRow("应收票据余额", v, p, "amt", ""));
    metrics.push(anRow("营业收入（对照）", c.rev, c.revp, "amt", "业务规模基准"));
    metrics.push(anRow(comboLabel, allC, allP, "amt", "同比 " + AN.g(gAll)));
    if (commC != null) metrics.push(anRow("商业承兑占比", commC, commP, "pct", commD != null && Math.abs(commD) > 0.0005 ? ("较上期 " + AN.ppw(commD)) : "与上期持平"));
    if (bankC != null) metrics.push(anRow("银行承兑占比", bankC, bankP, "pct", ""));
    if (provRate != null) metrics.push(anRow("票据坏账准备 / 余额", provRate, provRateP, "pct", ""));
    if (pledged) metrics.push(anRow("期末已质押", pledged.none ? "无" : AN.amt(pledged.cur), null, "text", pledged.none ? "没有因质押受限" : "占票据余额 " + AN.pct(grossC ? pledged.cur / grossC : null)));
    if (endorsed != null) metrics.push(anRow("已背书或贴现未终止确认", AN.amt(endorsed), null, "text", "仍承担兑付风险，占余额 " + AN.pct(grossC ? endorsed / grossC : null)));
    const combinedDown = gAll != null && gRev != null && gAll < gRev - 0.05;
    const combinedUp = gAll != null && gRev != null && gAll > gRev + 0.05;
    let verdict = "stable";
    if ((commD != null && commD > 0.05) || combinedUp) verdict = "watch";
    else if (combinedDown || (commD != null && commD < -0.05)) verdict = "good";
    let headline;
    if (gv != null && Math.abs(gv) > 0.5 && gAll != null && Math.abs(gAll) < 0.15) {
      headline = "应收票据同比 " + AN.g(gv) + "，但" + comboLabel + " " + AN.g(gAll) + "，更像科目间重分类，不是新增回款占用";
    } else if (combinedUp && commC != null && commC > 0.2) {
      headline = comboLabel + "增速快于收入，商业承兑占比 " + AN.pct(commC) + "，票据质量需跟踪";
    } else if (combinedUp) {
      headline = comboLabel + "增速快于收入 " + Math.abs((gAll - gRev) * 100).toFixed(2) + "pp，回款占用在上升"
        + (commC != null ? "，但商业承兑占比仅 " + AN.pct(commC) : "");
    } else if (combinedDown) {
      headline = comboLabel + "增速慢于收入，回款占用在下降" + (commD != null && Math.abs(commD) > 0.02 ? "；商业承兑占比" + AN.ppw(commD) : "");
    } else {
      headline = comboLabel + "与收入增速接近，票据结构" + (commD != null && Math.abs(commD) > 0.02 ? (commD > 0 ? "中商业承兑占比上升" : "中商业承兑占比下降") : "基本稳定");
    }
    const compParts = [];
    if (ar != null) compParts.push("应收账款 " + AN.amt(ar) + "（同比 " + AN.g(gAr) + "）");
    if (fr != null) compParts.push("应收款项融资 " + AN.amt(fr) + "（同比 " + AN.g(gFr) + "）");
    let tail = "";
    if (pledged) tail += (pledged.none ? "期末已质押票据为「无」；" : "期末已质押票据 " + AN.amt(pledged.cur) + "；");
    if (endorsed != null) tail += "已背书或贴现未终止确认 " + AN.amt(endorsed) + "。";
    if (tail.slice(-1) === "；") tail = tail.slice(0, -1) + "。";
    const lead = "应收票据期末 " + AN.amt(v) + "，同比 " + AN.g(gv) + "（" + AN.delta(v - p) + "）"
      + (compParts.length ? "；与" + compParts.join("、") + "合在一起，" + comboLabel + " " + AN.amt(allC) + "，同比 " + AN.g(gAll) + "，同期营业收入同比 " + AN.g(gRev) + "。" : "；营业收入同比 " + AN.g(gRev) + "。")
      + (commC != null ? "票据结构上，商业承兑占比 " + AN.pct(commC) + "（上期 " + AN.pct(commP) + "）" + (bankC != null ? "，银行承兑占比 " + AN.pct(bankC) + "（上期 " + AN.pct(bankP) + "）" : "") + "。" : "附注没有拆分银行/商业承兑结构。")
      + tail;
    const paragraphs = [];
    let p1 = "从票据及应收项目结构看，应收票据同比 " + AN.g(gv)
      + (ar != null ? "，应收账款同比 " + AN.g(gAr) : "")
      + (fr != null ? "，应收款项融资同比 " + AN.g(gFr) : "") + "；";
    if (gv != null && Math.abs(gv) > 0.3 && gFr != null && gFr < -0.1) {
      p1 += "应收票据与应收款项融资一增一减，通常对应票据在「以公允价值计量」与「摊余成本计量」之间的重分类（或背书、贴现后终止确认），" + comboShort + "同比 " + AN.g(gAll) + "，"
        + (gAll < gRev - 0.03 ? "整体回款占用在下降，仅看应收票据增幅会得出相反结论。" : "需合并观察才能反映对回款占用的真实影响。");
    } else {
      p1 += comboShort + "同比 " + AN.g(gAll) + "，与营业收入（" + AN.g(gRev) + "）相比" + (combinedUp ? "更快" : combinedDown ? "更慢" : "接近") + "，"
        + (combinedUp ? "回款中票据与赊销占用上升。" : combinedDown ? "回款占用下降。" : "回款方式无明显变化。");
    }
    paragraphs.push(p1);
    if (nq) {
      let p2 = "从票据质量看，";
      if (commC != null) {
        p2 += "商业承兑占比 " + AN.pct(commC) + "（上期 " + AN.pct(commP) + (Math.abs(commD || 0) < 0.0005 ? "，与上期持平" : "，" + AN.ppw(commD)) + "）"
          + (bankC != null ? "，银行承兑占比 " + AN.pct(bankC) + "（上期 " + AN.pct(bankP) + "）" : "") + "；"
          + (commC > 0.5 ? "商业承兑占主导，兑付依赖交易对手信用，风险高于银行承兑。" : "银行承兑为主，兑付风险相对低。");
      }
      if (provRate != null) p2 += "票据坏账准备占余额 " + AN.pct(provRate) + "（上期 " + AN.pct(provRateP) + "）。";
      if (pledged) p2 += pledged.none ? "期末已质押应收票据为「无」，没有因质押受限。" : "期末已质押应收票据 " + AN.amt(pledged.cur) + "，占票据余额 " + AN.pct(grossC ? pledged.cur / grossC : null) + "。";
      if (endorsed != null) p2 += "已背书或贴现但未终止确认 " + AN.amt(endorsed) + "，占余额 " + AN.pct(grossC ? endorsed / grossC : null) + "，这部分仍保留兑付风险。";
      paragraphs.push(p2);
    }
    let p3 = "综合来看，";
    if (combinedDown) p3 += "从" + comboShort + "看，票据未形成新增回款占用，余额反而下降；应收票据同比大幅增加主要来自科目重分类。";
    else if (combinedUp && commC != null && commC > 0.2) p3 += comboLabel + "增速快于营业收入，且商业承兑占比偏高，票据质量是本期需跟踪的边际变化。";
    else if (combinedUp) p3 += comboLabel + "增速快于营业收入 " + Math.abs((gAll - gRev) * 100).toFixed(2) + " 个百分点，回款中票据与赊销占用上升；"
      + (commC != null && commC <= 0.2 ? "不过票据以银行承兑为主，兑付风险有限，更值得关注的是应收账款账龄与回款。" : "需结合应收账款账龄与回款判断。");
    else p3 += "票据结构与合计规模均无明显恶化，更多是回款方式在应收票据、应收账款与应收款项融资之间的分布变化。";
    if (endorsed != null && grossC && endorsed / grossC > 0.2) p3 += "未终止确认的背书或贴现占比不低，需关注到期兑付与追索风险。";
    paragraphs.push(p3);
    const boundary = [
      "若" + comboLabel + "增速继续快于收入，且商业承兑占比上升、票据坏账准备没有同步增加，需要下调票据质量判断。",
      endorsed != null ? "已背书或贴现未终止确认的票据若在到期时出现兑付问题，会回到表内形成风险；需跟踪到期分布。" : "若票据质押或背书规模上升，需核对是否带来额外兑付义务。",
      "信息缺口：票据承兑人集中度、期后兑付与贴现利率未在本次提取的附注表中。"
    ];
    const tracking = [
      comboLabel + "增速 vs 收入增速：" + AN.g(gAll) + " vs " + AN.g(gRev),
      commC != null ? "商业承兑占比：" + AN.pct(commC) + "（上期 " + AN.pct(commP) + "）" : null,
      provRate != null ? "票据坏账准备占余额：" + AN.pct(provRate) + "（上期 " + AN.pct(provRateP) + "）" : null,
      endorsed != null ? "已背书或贴现未终止确认：" + AN.amt(endorsed) : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 货币资金 ---------- */
  function anCash(c) {
    const v = c.cur, p = c.prev, gv = c.chg, g = c.g, cg = c.cg, r2 = c.r2;
    const taShareC = r2(v, c.ta), taShareP = r2(p, c.tap);
    const sd = function (ph) {
      const a = c.ab("bs", "st_loan", ph), b = c.ab("bs", "noncur_1y_l", ph);
      return (a == null && b == null) ? null : (a || 0) + (b || 0);
    };
    const sdC = sd(), sdP = sd("prev");
    const cover = r2(v, sdC), coverP = r2(p, sdP);
    const lt = c.ab("bs", "lt_loan"), ltP = c.ab("bs", "lt_loan", "prev");
    const bonds = c.ab("bs", "bonds"), bondsP = c.ab("bs", "bonds", "prev");
    const debtC = (sdC || 0) + (lt || 0) + (bonds || 0);
    const debtP = (sdP || 0) + (ltP || 0) + (bondsP || 0);
    const ii = g("is", "interest_inc"), iip = g("is", "interest_inc", "prev");
    const avg = (v != null && p != null) ? (v + p) / 2 : null;
    const yieldC = r2(ii, avg);
    const cashEnd = g("cf", "cash_end"), cashEndP = g("cf", "cash_end", "prev");
    const gap = (v != null && cashEnd != null) ? v - cashEnd : null;
    const ocf = g("cf", "ocf"), ocfP = g("cf", "ocf", "prev");
    const icf = g("cf", "icf"), icfP = g("cf", "icf", "prev");
    const finCf = g("cf", "fcf"), finCfP = g("cf", "fcf", "prev");
    const cni = g("cf", "cash_net_inc"), cniP = g("cf", "cash_net_inc", "prev");
    const capex = c.ab("cf", "capex"), divp = c.ab("cf", "dividend_pay"), divpP = c.ab("cf", "dividend_pay", "prev");
    const metrics = [];
    metrics.push(anRow("货币资金余额", v, p, "amt", taShareC != null ? ("占总资产 " + AN.pct(taShareC) + "（上期 " + AN.pct(taShareP) + "）") : ""));
    if (cashEnd != null) metrics.push(anRow("现金及现金等价物期末", cashEnd, cashEndP, "amt", gap != null ? ("与货币资金差 " + AN.amt(Math.abs(gap))) : ""));
    if (sdC != null) metrics.push(anRow("一年内有息负债", sdC, sdP, "amt", "短期借款 + 一年内到期非流动负债"));
    if (cover != null) metrics.push(anRow("现金覆盖短债", cover, coverP, "x", cover >= 1 ? "覆盖充足" : "覆盖不足 1 倍"));
    if (yieldC != null) metrics.push(anRow("存款收益率（利息收入/平均现金）", yieldC, null, "pct", "粗口径，含财务公司利息"));
    if (ocf != null) metrics.push(anRow("经营现金流净额", ocf, ocfP, "amt", ""));
    if (icf != null) metrics.push(anRow("投资现金流净额", icf, icfP, "amt", icf < 0 ? "净流出" : "净流入"));
    if (finCf != null) metrics.push(anRow("筹资现金流净额", finCf, finCfP, "amt", finCf < 0 ? "净流出" : "净流入"));
    if (divp != null) metrics.push(anRow("分红/付息付现", divp, divpP, "amt", ""));
    let verdict = "stable";
    if (cover != null && cover < 1) verdict = "watch";
    else if (cover != null && coverP != null && cover < coverP * 0.85 && gv > 0) verdict = "watch";
    else if (gv != null && gv < -0.15 && cni != null && cni < 0) verdict = "watch";
    else if (cover != null && coverP != null && cover > coverP * 1.05 && gv >= 0) verdict = "good";
    let headline;
    if (gv != null && gv > 0.15 && cover != null && coverP != null && cover < coverP) {
      headline = "货币资金 " + AN.g(gv) + "，但短期有息负债增长更快，现金覆盖由 " + AN.x(coverP) + " 降至 " + AN.x(cover);
    } else if (gv != null && gv < -0.15) {
      headline = "货币资金 " + AN.g(gv) + "，减少 " + AN.amt(Math.abs(v - p)) + (cover != null ? "；现金覆盖短债仍有 " + AN.x(cover) : "") + (icf != null && icf < 0 ? "，主要投向为投资活动净流出 " + AN.amt(icf) : "");
    } else if (cover != null && coverP != null && cover > coverP * 1.05) {
      headline = "货币资金基本稳定，短期有息负债下降，现金覆盖由 " + AN.x(coverP) + " 升至 " + AN.x(cover);
    } else if (gv != null && gv > 0.15) {
      headline = "货币资金 " + AN.g(gv) + " 至 " + AN.amt(v) + "，增量主要来自经营现金流 " + AN.amt(ocf) + "；现金覆盖短债 " + AN.x(cover);
    } else {
      headline = "货币资金 " + AN.g(gv) + "，规模与短债覆盖基本稳定";
    }
    const lead = "货币资金期末 " + AN.amt(v) + "，同比 " + AN.g(gv) + "（" + AN.delta(v - p) + "）"
      + (taShareC != null ? "，占总资产 " + AN.pct(taShareC) + "（上期 " + AN.pct(taShareP) + "）" : "")
      + (sdC != null ? "；一年内有息负债（短期借款 " + AN.amt(c.ab("bs", "st_loan")) + " + 一年内到期非流动负债 " + AN.amt(c.ab("bs", "noncur_1y_l")) + "）合计 " + AN.amt(sdC) + "，现金覆盖 " + AN.x(cover) + "（上期 " + AN.x(coverP) + "）" : "")
      + (lt != null ? "；长期借款 " + AN.amt(lt) + "（同比 " + AN.g(cg(lt, ltP)) + "）" : "") + "。"
      + (gap != null ? "报表货币资金与期末现金及现金等价物（" + AN.amt(cashEnd) + "）相差 " + AN.amt(Math.abs(gap)) + "，占货币资金 " + AN.pct(Math.abs(gap) / v) + "，差额主要是受限资金或不属于现金等价物的项目。" : "")
      + (verdict === "watch"
        ? (cover != null && cover < 1.2 ? "现金覆盖短债不足 1.2 倍，需结合受限资金与现金流向进一步核对。"
          : gv != null && gv < -0.15 ? "货币资金明显减少，需核对现金流向与受限资金规模。"
            : "现金覆盖倍数明显回落，短期债务增长快于货币资金，需跟踪债务滚续安排。")
        : verdict === "good" ? "现金对短期债务的覆盖在改善。" : "现金对短期债务的覆盖处于合理区间。");
    const paragraphs = [];
    let p1 = "现金流量结构方面，经营活动现金流量净额 " + AN.amt(ocf) + "（同比 " + AN.g(cg(ocf, ocfP)) + "）";
    if (icf != null) p1 += "，投资活动" + (icf < 0 ? "净流出 " + AN.amt(icf) : "净流入 " + AN.amt(icf));
    if (finCf != null) p1 += "，筹资活动" + (finCf < 0 ? "净流出 " + AN.amt(finCf) : "净流入 " + AN.amt(finCf));
    p1 += "，现金及现金等价物" + (cni >= 0 ? "净增加 " : "净减少 ") + AN.amt(Math.abs(cni)) + "（上期" + (cniP >= 0 ? "净增 " : "净减 ") + AN.amt(Math.abs(cniP)) + "）。";
    if (ocf != null && icf != null) {
      const invOut = icf < 0 ? Math.abs(icf) : 0;
      const finOut = (finCf != null && finCf < 0) ? Math.abs(finCf) : 0;
      const need = invOut + finOut;
      p1 += icf < 0
        ? "投资活动现金净流出相当于经营活动现金流量净额的 " + AN.pct(invOut / Math.abs(ocf)) + "，"
        : "投资活动为现金净流入，未占用经营现金，";
      if (finCf != null && finCf < 0) {
        p1 += ocf >= need
          ? "经营活动现金流量净额可同时覆盖投资与筹资净流出" + (cni != null ? "，现金及现金等价物净增加 " + AN.amt(cni) : "") + "。"
          : "经营活动现金流量净额不足以覆盖投资与筹资净流出，缺口由存量现金或资产变现补足" + (cni != null ? "，现金及现金等价物净" + (cni >= 0 ? "增 " : "减 ") + AN.amt(Math.abs(cni)) : "") + "。";
      } else if (finCf != null && finCf >= 0) {
        p1 += (ocf >= invOut ? "经营活动现金流量净额足以覆盖投资净流出" : "经营活动现金流量净额不足以覆盖投资净流出") + "；筹资活动净流入 " + AN.amt(finCf) + "，外部资金留存于账面。";
      } else {
        p1 += ocf >= invOut ? "经营活动现金流量净额足以覆盖投资净流出。" : "经营活动现金流量净额不足以覆盖投资净流出。";
      }
    }
    paragraphs.push(p1);
    const p2parts = [];
    if (gap != null) p2parts.push("货币资金 " + AN.amt(v) + " 与期末现金及现金等价物 " + AN.amt(cashEnd) + " 相差 " + AN.amt(Math.abs(gap)) + "（占货币资金 " + AN.pct(Math.abs(gap) / v) + "），差额对应受限资金、定期存款或应收利息等非现金等价物项目");
    if (yieldC != null) p2parts.push("按利息收入 " + AN.amt(ii) + " ÷ 两期平均货币资金 " + AN.amt(avg) + " 测算的隐含收益率约 " + AN.pct(yieldC) + "（粗口径，含财务公司利息收入，不等同于存款利率）");
    if (c.look && c.look.lines && c.look.lines.length) p2parts.push("附注构成显示：" + String(c.look.lines[0]).replace(/[。；]$/, ""));
    if (p2parts.length) paragraphs.push("货币资金构成与收益方面，" + p2parts.join("；") + "。");
    let p3 = "短期偿债能力方面，";
    if (sdC != null) {
      p3 += "一年内到期有息负债 " + AN.amt(sdC) + "（上期 " + AN.amt(sdP) + "），占总有息负债 " + AN.pct(sdC / debtC) + "（上期 " + AN.pct(sdP / debtP) + "），现金短债比 " + AN.x(cover) + "（上期 " + AN.x(coverP) + "）；";
      if (cover != null && coverP != null && cover < coverP - 0.1) p3 += "覆盖倍数下降，若短期债务继续快于货币资金增长，流动性缓冲将收窄。";
      else if (cover != null && cover > 2) p3 += "覆盖倍数高于 2 倍，短期偿债压力有限。";
    }
    p3 += "账面货币资金并不等同于可随时动用的现金等价物，实际流动性还需结合受限资金附注与借款到期结构核对。";
    paragraphs.push(p3);
    const boundary = [
      "若下期一年内有息负债继续快于现金增长、覆盖倍数跌破 1.5 倍，流动性判断需要下调。",
      (gap != null && Math.abs(gap) / v > 0.15) ? "货币资金与现金等价物差额占 " + AN.pct(Math.abs(gap) / v) + "，若其中受限资金比例上升，实际可动用现金会明显低于账面数。" : "若受限资金占比上升，实际可动用现金会低于账面数。",
      "信息缺口：受限资金明细、借款到期分布与利率区间未在本次提取的附注表中。"
    ];
    const tracking = [
      "货币资金同比：" + AN.g(gv),
      sdC != null ? "一年内有息负债：" + AN.amt(sdC) + "；现金覆盖 " + AN.x(cover) + "（上期 " + AN.x(coverP) + "）" : null,
      ocf != null ? "经营现金流：" + AN.amt(ocf) + "；现金净增加：" + AN.amt(cni) : null,
      yieldC != null ? "存款收益率（粗口径）：" + AN.pct(yieldC) : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 营业收入 / 营业成本 ---------- */
  function anRevCost(c) {
    const isCost = c.key === "cost";
    const g = c.g, ab = c.ab, cg = c.cg, r2 = c.r2;
    const rev = c.rev, revp = c.revp, gRev = c.gRev;
    const cost = c.cost, costp = c.costp, gCost = c.gCost;
    const gpC = (rev != null && cost != null) ? rev - cost : null;
    const gpP = (revp != null && costp != null) ? revp - costp : null;
    const gGp = cg(gpC, gpP);
    const gmC = (rev && cost != null) ? 1 - cost / rev : null;
    const gmP = (revp && costp != null) ? 1 - costp / revp : null;
    const gmD = (gmC != null && gmP != null) ? gmC - gmP : null;
    const exp = function (ph) {
      const ks = ["selling", "admin", "rd", "finance_exp"];
      let s = 0, any = false;
      ks.forEach(function (k) {
        const x = k === "finance_exp" ? g("is", k, ph) : ab("is", k, ph);
        if (x != null) { s += x; any = true; }
      });
      return any ? s : null;
    };
    const expC = exp("cur"), expP = exp("prev");
    const erC = r2(expC, rev), erP = r2(expP, revp);
    const erD = (erC != null && erP != null) ? erC - erP : null;
    const op = g("is", "op_profit"), opp = g("is", "op_profit", "prev");
    const gOp = cg(op, opp);
    const np = g("is", "net_profit"), npp = g("is", "net_profit", "prev");
    const gNp = cg(np, npp);
    const npar = g("is", "np_parent"), nparP = g("is", "np_parent", "prev");
    const gNpar = cg(npar, nparP);
    const cs = g("cf", "cash_sales"), csp = g("cf", "cash_sales", "prev");
    const rc = r2(cs, rev), rcp = r2(csp, revp);
    const ocf = g("cf", "ocf"), ocfP = g("cf", "ocf", "prev");
    const ratio = r2(ocf, np), ratioP = r2(ocfP, npp);
    const sell = ab("is", "selling"), sellP = ab("is", "selling", "prev");
    const adm = ab("is", "admin"), admP = ab("is", "admin", "prev");
    const rd = ab("is", "rd"), rdP = ab("is", "rd", "prev");
    const fe = ab("is", "finance_exp"), feP = ab("is", "finance_exp", "prev");
    const metrics = [];
    metrics.push(anRow("营业收入", rev, revp, "amt", ""));
    metrics.push(anRow("营业成本", cost, costp, "amt", ""));
    metrics.push(anRow("毛利率", gmC, gmP, "pct", gmD != null ? ("较上期 " + AN.ppw(gmD)) : ""));
    if (gpC != null) metrics.push(anRow("毛利额", gpC, gpP, "amt", gGp != null ? ("同比 " + AN.g(gGp)) : ""));
    if (sell != null) metrics.push(anRow("销售费用率", r2(sell, rev), r2(sellP, revp), "pct", sellP ? ("费用同比 " + AN.g(cg(sell, sellP))) : ""));
    if (adm != null) metrics.push(anRow("管理费用率", r2(adm, rev), r2(admP, revp), "pct", admP ? ("费用同比 " + AN.g(cg(adm, admP))) : ""));
    if (rd != null) metrics.push(anRow("研发费用率", r2(rd, rev), r2(rdP, revp), "pct", rdP ? ("费用同比 " + AN.g(cg(rd, rdP))) : ""));
    if (erC != null) metrics.push(anRow("期间费用率合计", erC, erP, "pct", erD != null ? ("较上期 " + AN.ppw(erD)) : ""));
    if (op != null) metrics.push(anRow("营业利润", op, opp, "amt", "同比 " + AN.g(gOp)));
    if (np != null) metrics.push(anRow("净利润", np, npp, "amt", "净利率 " + AN.pct(r2(np, rev)) + "（上期 " + AN.pct(r2(npp, revp)) + "）"));
    if (rc != null) metrics.push(anRow("收现比", rc, rcp, "pct", "销售收现/营业收入"));
    const gmUp = gmD != null && gmD > 0.005;
    const gmDown = gmD != null && gmD < -0.005;
    const expUp = erD != null && erD > 0.01;
    let verdict = "stable";
    if (gmDown && gRev != null && gRev < 0) verdict = "watch";
    else if (gRev != null && gRev > 0 && gOp != null && gOp < gRev - 0.05) verdict = "watch";
    else if (gmUp && !expUp && gOp != null && gOp > gRev) verdict = "good";
    else if (gRev != null && gRev > 0 && gOp != null && gOp >= gRev) verdict = "good";
    let headline;
    if (isCost) {
      headline = "营业成本 " + AN.g(c.chg) + "，" + (gmD != null && gmD > 0 ? "慢于" : "快于") + "营业收入 " + AN.g(gRev) + "，毛利率" + (gmD >= 0 ? "提升 " : "下降 ") + Math.abs((gmD || 0) * 100).toFixed(2) + "pp";
    } else {
      headline = "收入 " + AN.g(gRev) + "，毛利率" + ((gmD || 0) >= 0 ? "升 " : "降 ") + Math.abs((gmD || 0) * 100).toFixed(2) + "pp"
        + (gOp != null ? "，营业利润 " + AN.g(gOp) : "")
        + (expUp && gmUp ? "；费用率上升抵消部分毛利" : "");
    }
    const lead = "营业收入 " + AN.amt(rev) + "（同比 " + AN.g(gRev) + "），营业成本 " + AN.amt(cost) + "（同比 " + AN.g(gCost) + "），毛利额 " + AN.amt(gpC) + "（同比 " + AN.g(gGp) + "），毛利率 " + AN.pct(gmC) + "（上期 " + AN.pct(gmP) + "，" + AN.ppw(gmD) + "）。"
      + (erC != null ? "销售+管理+研发" + (fe != null ? "+财务" : "") + "费用率合计 " + AN.pct(erC) + "（上期 " + AN.pct(erP) + "，" + AN.ppw(erD) + "）。" : "")
      + "营业利润 " + AN.amt(op) + "（同比 " + AN.g(gOp) + "），净利润 " + AN.amt(np) + "（同比 " + AN.g(gNp) + (gNpar != null ? "，归母净利润同比 " + AN.g(gNpar) : "") + "）；净利率 " + AN.pct(r2(np, rev)) + "（上期 " + AN.pct(r2(npp, revp)) + "）。"
      + (rc != null ? "收现比 " + AN.pct(rc) + "（上期 " + AN.pct(rcp) + "），净现比 " + AN.x(ratio) + "。" : "");
    const paragraphs = [];
    let p1 = "毛利方面，营业收入同比 " + AN.g(gRev) + "、营业成本同比 " + AN.g(gCost) + "，"
      + (gmD != null ? (gmD > 0 ? "成本增速慢于收入，毛利率提升 " : "成本增速快于收入，毛利率下降 ") + Math.abs(gmD * 100).toFixed(2) + " 个百分点" : "毛利率无法计算")
      + "，毛利额同比 " + AN.g(gGp) + "。";
    if (gmD != null && gmD > 0) p1 += "毛利率改善可能来自产品结构、价格或原材料成本，但仅凭利润表无法将贡献拆分至量、价、结构，需结合分产品、分地区数据交叉验证。";
    else if (gmD != null && gmD < 0) p1 += "毛利率下滑反映成本端或产品结构承压，需结合分产品毛利与原材料价格进一步核对。";
    paragraphs.push(p1);
    if (erC != null) {
      let p2 = "从期间费用与经营杠杆看，销售费用同比 " + AN.g(cg(sell, sellP))
        + (adm != null ? "、管理费用同比 " + AN.g(cg(adm, admP)) : "")
        + (rd != null ? "、研发费用同比 " + AN.g(cg(rd, rdP)) : "")
        + "；期间费用率合计由 " + AN.pct(erP) + " 变为 " + AN.pct(erC) + "（" + AN.ppw(erD) + "）。";
      if (expUp) {
        p2 += gmUp
          ? "期间费用增速整体快于收入，毛利改善部分被费用率上升抵消，营业利润增速（" + AN.g(gOp) + "）低于毛利额增速（" + AN.g(gGp) + "）即源于此。"
          : "费用率上升叠加毛利率下滑，营业利润增速（" + AN.g(gOp) + "）因此低于营业收入增速（" + AN.g(gRev) + "）。";
      } else {
        p2 += (gOp != null && gRev != null && gOp > gRev)
          ? "费用增速未明显快于收入，经营杠杆对利润偏有利，营业利润增速（" + AN.g(gOp) + "）快于营业收入增速（" + AN.g(gRev) + "）。"
          : "费用端未形成额外拖累，营业利润增速（" + AN.g(gOp) + "）与营业收入增速（" + AN.g(gRev) + "）的差异主要来自毛利变化。";
      }
      paragraphs.push(p2);
    }
    let p3 = "从利润的现金含量看，销售收现比 " + AN.pct(rc) + "（上期 " + AN.pct(rcp) + "），净现比 " + AN.x(ratio) + "（上期 " + AN.x(ratioP) + "）";
    const arG = cg(g("bs", "ar"), g("bs", "ar", "prev"));
    if (arG != null) p3 += "，同期应收账款同比 " + AN.g(arG) + (arG > gRev + 0.01 ? "，快于收入" : "，不快于收入");
    p3 += "。";
    if (ratio != null && ratio < 0.8) p3 += "净现比低于 0.8，利润的现金支撑偏弱，需核查应收与存货的资金占用。";
    else if (ratio != null && ratio >= 1.1) p3 += "净现比高于 1，利润具备现金支撑，但需核查增量是否来自经营性应付增加等时间性差异（见现金流量表分析）。";
    else p3 += "净现比接近 1，利润与现金流大体匹配。";
    paragraphs.push(p3);
    const boundary = [
      gmDown ? "若下期毛利率继续下滑且费用率不降，利润增速会继续承压。" : "若下期毛利率回落或费用率继续上升，营业利润增速可能低于收入增速。",
      "若收现比持续下降、应收账款增速快于收入，需要重新评估收入的现金质量。",
      "信息缺口：分产品/分地区收入与毛利率、原材料价格、销量与价格拆分未接入。"
    ];
    const tracking = [
      "收入增速：" + AN.g(gRev) + "；成本增速：" + AN.g(gCost),
      "毛利率：" + AN.pct(gmC) + "（上期 " + AN.pct(gmP) + "，" + AN.ppw(gmD) + "）",
      erC != null ? "期间费用率：" + AN.pct(erC) + "（上期 " + AN.pct(erP) + "）" : null,
      "营业利润增速：" + AN.g(gOp) + "；收现比：" + AN.pct(rc)
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 经营活动现金流量净额 ---------- */
  function anOcf(c) {
    const v = c.cur, p = c.prev, gv = c.chg, g = c.g, cg = c.cg, r2 = c.r2;
    const np = g("is", "net_profit"), npp = g("is", "net_profit", "prev");
    const ratio = r2(v, np), ratioP = r2(p, npp);
    const cs = g("cf", "cash_sales"), csp = g("cf", "cash_sales", "prev");
    const buy = c.ab("cf", "buy_goods"), buyP = c.ab("cf", "buy_goods", "prev");
    const capex = c.ab("cf", "capex"), capexP = c.ab("cf", "capex", "prev");
    const divp = c.ab("cf", "dividend_pay"), divpP = c.ab("cf", "dividend_pay", "prev");
    const fcfree = (v != null && capex != null) ? v - capex : null;
    const fcfreeP = (p != null && capexP != null) ? p - capexP : null;
    const cni = g("cf", "cash_net_inc"), cniP = g("cf", "cash_net_inc", "prev");
    const icf = g("cf", "icf");
    const finCf = g("cf", "fcf");
    const cfsRows = (c.P.statements && c.P.statements.cfs && c.P.statements.cfs.rows) || [];
    const cv = function (k) { const r = cfsRows.find(function (x) { return x.key === k; }); return r && r.cur != null ? r.cur : null; };
    const adjDefs = [
      ["s_dep", "折旧"], ["s_amort", "摊销"], ["s_lt_prepaid", "长期待摊费用摊销"],
      ["s_impair", "资产减值准备"], ["s_credit", "信用减值损失"], ["s_fv", "公允价值变动"],
      ["s_fin", "财务费用"], ["s_invest", "投资损失"], ["s_dta", "递延所得税资产减少"],
      ["s_dtl", "递延所得税负债增加"], ["s_inv", "存货的减少"], ["s_ar", "经营性应收项目的减少"],
      ["s_ap", "经营性应付项目的增加"], ["s_other", "其他"]
    ];
    const adjs = [];
    adjDefs.forEach(function (d) {
      const x = cv(d[0]);
      if (x != null && Math.abs(x) > 0) adjs.push({ key: d[0], label: d[1], v: x });
    });
    const adjsByAbs = adjs.slice().sort(function (a, b) { return Math.abs(b.v) - Math.abs(a.v); });
    const arAdj = cv("s_ar"), apAdj = cv("s_ap"), invAdj = cv("s_inv"), dep = cv("s_dep"), amort = cv("s_amort");
    const depAll = (dep || 0) + (amort || 0) + (cv("s_lt_prepaid") || 0);
    const metrics = [];
    metrics.push(anRow("经营活动现金流量净额", v, p, "amt", ""));
    metrics.push(anRow("净利润（对照）", np, npp, "amt", ""));
    metrics.push(anRow("净现比（经营现金流/净利润）", ratio, ratioP, "x", ""));
    if (cs != null) metrics.push(anRow("销售商品收到现金", cs, csp, "amt", "收现比 " + AN.pct(r2(cs, c.rev))));
    if (buy != null) metrics.push(anRow("购买商品支付现金", buy, buyP, "amt", "营业成本同比 " + AN.g(c.gCost)));
    if (fcfree != null) metrics.push(anRow("自由现金流（经营现金流−资本开支）", fcfree, fcfreeP, "amt", "资本开支 " + AN.amt(capex)));
    if (divp != null) metrics.push(anRow("分红/付息付现", divp, divpP, "amt", fcfree != null ? ("自由现金流覆盖 " + AN.x(fcfree / divp)) : ""));
    if (apAdj != null) metrics.push(anRow("经营性应付项目增加", apAdj, null, "amt", v ? ("占经营现金流 " + AN.pct(apAdj / Math.abs(v))) : ""));
    if (arAdj != null) metrics.push(anRow("经营性应收项目的减少", arAdj, null, "amt", arAdj < 0 ? "负数代表应收占用现金" : "应收释放现金"));
    let verdict = "stable";
    if (ratio != null && ratio < 0.8) verdict = "watch";
    else if (ratio != null && ratio >= 1.1 && ratioP != null && ratio >= ratioP) verdict = "good";
    else if (ratio != null && ratio >= 1.0) verdict = "good";
    let headline;
    if (ratio != null) {
      headline = "经营现金流 " + AN.g(gv) + " 至 " + AN.amt(v) + "，净现比 " + AN.x(ratio) + "（上期 " + AN.x(ratioP) + "）";
      if (apAdj != null && v && apAdj / Math.abs(v) > 0.3) headline += "；增量高度依赖经营性应付增加 " + AN.amt(apAdj) + "（占 " + AN.pct(apAdj / Math.abs(v)) + "），可持续性要打折";
      else if (depAll > 0 && v && depAll / Math.abs(v) > 0.15) headline += "；折旧摊销 " + AN.amt(depAll) + " 是重要加回项，利润的现金含量需结合营运资金看";
      else if (arAdj != null && arAdj < 0 && v && Math.abs(arAdj) / Math.abs(v) > 0.15) headline += "；经营性应收占用 " + AN.amt(arAdj) + "，部分抵消了利润转化";
      else if (cfsRows.length < 10) headline += "；补充资料只解析出 " + cfsRows.length + " 项，应收/应付等调节项缺失，增量来源无法完整拆解";
      else headline += "；利润与现金流大体匹配";
    } else headline = "经营活动现金流量净额 " + AN.amt(v) + "，净利润数据不足，无法计算净现比";
    const lead = "经营活动现金流量净额 " + AN.amt(v) + "，同比 " + AN.g(gv) + "（" + AN.delta(v - p) + "）；净利润 " + AN.amt(np) + "（同比 " + AN.g(cg(np, npp)) + "），净现比 " + AN.x(ratio) + "（上期 " + AN.x(ratioP) + "）。"
      + (cs != null ? "销售商品收到现金 " + AN.amt(cs) + "（同比 " + AN.g(cg(cs, csp)) + "，收现比 " + AN.pct(r2(cs, c.rev)) + "），" : "")
      + (buy != null ? "购买商品支付现金 " + AN.amt(buy) + "（同比 " + AN.g(cg(buy, buyP)) + "，营业成本同比 " + AN.g(c.gCost) + "）。" : "")
      + (fcfree != null ? "减资本开支 " + AN.amt(capex) + " 后自由现金流 " + AN.amt(fcfree) + "（上期 " + AN.amt(fcfreeP) + "）" + (divp != null ? "，分红付息 " + AN.amt(divp) + "，自由现金流覆盖 " + AN.x(fcfree / divp) + "。" : "。") : "");
    const paragraphs = [];
    paragraphs.push("从利润向现金的转化看，净现比 " + AN.x(ratio) + "（上期 " + AN.x(ratioP) + "）"
      + (ratio != null && ratioP != null ? (ratio > ratioP ? "，较上期改善" : "，较上期下降") : "")
      + "；销售商品收现同比 " + AN.g(cg(cs, csp)) + (c.gRev != null ? (cg(cs, csp) > c.gRev ? "，快于收入" : "，慢于收入") + "（收入 " + AN.g(c.gRev) + "）" : "")
      + (buy != null && c.gCost != null ? "；购买商品付现同比 " + AN.g(cg(buy, buyP)) + "，与营业成本 " + AN.g(c.gCost) + " 相比" + (cg(buy, buyP) > c.gCost ? "付现增长更快，采购端占用更多现金" : "付现增长较慢，采购端释放现金") : "")
      + "。");
    if (adjs.length) {
      let p2 = "按现金流量表补充资料口径拆解，金额最大的调节项为："
        + adjsByAbs.slice(0, 4).map(function (x) { return x.label + (x.v >= 0 ? " +" : " −") + fmtYi(Math.abs(x.v)) + " 亿元"; }).join("、") + "。";
      if (apAdj != null && v && apAdj / Math.abs(v) > 0.3) {
        p2 += "经营性应付项目增加贡献了经营活动现金流量净额的 " + AN.pct(apAdj / Math.abs(v)) + "，是本期现金流改善的主要来源；"
          + (arAdj != null && arAdj < 0 ? "同期经营性应收项目占用 " + AN.amt(arAdj) + "，" : "")
          + "该部分改善来自付款时间差，可持续性较弱。";
      } else if (arAdj != null && arAdj < 0 && v && Math.abs(arAdj) / Math.abs(v) > 0.2) {
        p2 += "经营性应收项目占用现金 " + AN.amt(arAdj) + "，对利润向现金的转化形成拖累；"
          + (apAdj != null && apAdj > 0 ? "经营性应付项目增加 " + AN.amt(apAdj) + " 部分对冲了该占用。" : "未见应付端的大额对冲。");
      } else if (depAll > 0 && v && depAll / Math.abs(v) > 0.15) {
        p2 += "折旧摊销等非付现项目合计 " + AN.amt(depAll) + "，占经营活动现金流量净额 " + AN.pct(depAll / Math.abs(v)) + "，属于利润调节项的正常加回，不构成现金流入。";
      } else {
        p2 += "调节项分布相对均衡，无单一项目主导本期现金流。";
      }
      if (cfsRows.length < 10) p2 += "补充资料仅解析出 " + cfsRows.length + " 项，经营性应收、应付与存货变动缺失，以上拆解不完整，需对照年报补充资料核对。";
      paragraphs.push(p2);
    } else {
      paragraphs.push("补充资料未解析出调整项，无法拆解净利润与经营活动现金流量净额的差额；需对照年报补充资料核对。");
    }
    if (fcfree != null) {
      let p3 = "从资本开支与现金分配看，资本开支 " + AN.amt(capex) + "（同比 " + AN.g(cg(capex, capexP)) + "），自由现金流 " + AN.amt(fcfree) + "（上期 " + AN.amt(fcfreeP) + "）";
      if (divp != null) p3 += "，分红/付息付现 " + AN.amt(divp) + "，自由现金流对分红付息的覆盖 " + AN.x(fcfree / divp) + (fcfree / divp < 1 ? "，不足 1 倍，分红部分依赖存量现金或融资。" : "，覆盖充足。");
      p3 += "现金及现金等价物净增加 " + AN.amt(cni) + "（上期 " + AN.amt(cniP) + "）";
      if (icf != null) p3 += "，其中投资活动净流出 " + AN.amt(icf) + "、筹资活动" + (finCf != null && finCf < 0 ? "净流出 " : "净流入 ") + AN.amt(finCf);
      p3 += "。";
      paragraphs.push(p3);
    }
    let p4 = "综合来看，";
    if (ratio != null && ratio >= 1.1) p4 += "利润具备现金支撑，净现比高于 1；";
    else if (ratio != null && ratio > 0) p4 += "利润的现金含量偏弱，净现比低于 1；";
    else p4 += "经营活动现金流为负，利润未转化为现金；";
    if (apAdj != null && v && apAdj / Math.abs(v) > 0.3) p4 += "但本期改善主要依赖经营性应付项目增加（" + AN.pct(apAdj / Math.abs(v)) + "），剔除该时间性差异后，经营现金流对利润的覆盖将明显下降，不宜将本期高净现比视为常态。";
    else if (arAdj != null && arAdj < 0 && v && Math.abs(arAdj) / Math.abs(v) > 0.2) p4 += "主要拖累为经营性应收项目占用（" + AN.amt(arAdj) + "），说明收入增长尚未完全转化为现金，需跟踪回款进度。";
    else if (depAll > 0 && v && depAll / Math.abs(v) > 0.15) p4 += "折旧摊销等非付现加回占比较高，属于利润与经营现金流的正常差异，重点考察营运资金变动方向。";
    else p4 += "经营现金流与利润方向一致，现金含量尚可。";
    paragraphs.push(p4);
    const boundary = [
      apAdj != null && v && apAdj / Math.abs(v) > 0.3 ? "若下期应付增速回落、经营现金流同步明显下滑，就验证了本期高现金流主要来自付款时间差。" : "若下期净现比跌破 1 且应收/存货占用继续上升，需要重新评估利润的现金质量。",
      "若销售收现增速持续慢于收入、应收账款增速快于收入，现金转化会进一步走弱。",
      "信息缺口：非经常性损益、季节性回款与票据贴现/保理安排未接入。"
    ];
    const tracking = [
      "净现比：" + AN.x(ratio) + "（上期 " + AN.x(ratioP) + "）",
      "经营现金流增速：" + AN.g(gv) + "；净利润增速：" + AN.g(cg(np, npp)),
      apAdj != null ? "经营性应付增加：" + AN.amt(apAdj) + "（占经营现金流 " + AN.pct(v ? apAdj / Math.abs(v) : null) + "）" : null,
      fcfree != null ? "自由现金流：" + AN.amt(fcfree) + "（上期 " + AN.amt(fcfreeP) + "）" : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 固定资产 / 在建工程 / 资本开支 ---------- */
  function anFixed(c) {
    const g = c.g, ab = c.ab, cg = c.cg, r2 = c.r2;
    const fa = g("bs", "fa"), faP = g("bs", "fa", "prev");
    const cip = g("bs", "cip"), cipP = g("bs", "cip", "prev");
    const capex = ab("cf", "capex"), capexP = ab("cf", "capex", "prev");
    const gFa = cg(fa, faP), gCip = cg(cip, cipP), gCapex = cg(capex, capexP);
    const dep = g("cfs", "s_dep"), amort = g("cfs", "s_amort");
    const depAll = (dep || 0) + (amort || 0);
    const ocf = g("cf", "ocf");
    const fcfree = (ocf != null && capex != null) ? ocf - capex : null;
    const capexRatio = (capex != null && fa) ? capex / fa : null;
    const capexDep = (capex != null && depAll > 0) ? capex / depAll : null;
    const faTurn = (c.rev != null && fa != null && faP != null) ? c.rev / ((fa + faP) / 2) : null;
    const capexSuspect = capexDep != null && capexDep < 0.35;
    const metrics = [];
    if (fa != null) metrics.push(anRow("固定资产", fa, faP, "amt", "同比 " + AN.g(gFa)));
    if (cip != null) metrics.push(anRow("在建工程", cip, cipP, "amt", "同比 " + AN.g(gCip)));
    if (capex != null) metrics.push(anRow("购建长期资产支付的现金", capex, capexP, "amt", "相当于期末固定资产 " + AN.pct(capexRatio)));
    if (capexDep != null) metrics.push(anRow("资本开支 / 折旧摊销", capexDep, null, "x", capexDep < 1 ? "低于折旧，偏维持性" : "高于折旧，偏扩张"));
    if (faTurn != null) metrics.push(anRow("固定资产周转率（收入/平均固定资产）", faTurn, null, "x", "两期平均余额口径"));
    if (fcfree != null) metrics.push(anRow("自由现金流（经营现金流−资本开支）", fcfree, null, "amt", ""));
    let verdict = "stable";
    if (capexSuspect) verdict = "limited";
    else if (gCapex != null && gCapex > 0.2 && gFa != null && c.gRev != null && gFa > c.gRev + 0.05) verdict = "watch";
    else if (gCapex != null && gCapex < 0 && gFa != null && c.gRev != null && gFa <= c.gRev) verdict = "good";
    let headline;
    if (capexSuspect) {
      headline = "资本开支 " + AN.amt(capex) + " 仅相当于折旧摊销 " + AN.amt(depAll) + " 的 " + AN.pct(capexDep) + "，数据可能不完整或口径不同，不宜据此判断扩张/收缩";
    } else if (gCapex != null && gCapex > 0.15) {
      headline = "资本开支 " + AN.g(gCapex) + " 至 " + AN.amt(capex) + "，" + (capexDep > 1.1 ? "高于" : capexDep < 0.9 ? "低于" : "接近") + "折旧摊销 " + AN.amt(depAll) + "（" + AN.x(capexDep) + "），" + (capexDep > 1.1 ? "在扩产；收入能否跟上决定后续回报" : "投入节奏平稳");
    } else if (gCapex != null && gCapex < -0.1) {
      headline = "资本开支 " + AN.g(gCapex) + " 至 " + AN.amt(capex) + "，" + (capexDep < 0.9 ? "低于" : capexDep > 1.1 ? "高于" : "接近") + "折旧摊销 " + AN.amt(depAll) + "（" + AN.x(capexDep) + "），" + (capexDep < 0.9 ? "以维持性投入为主" : "投入节奏平稳");
    } else {
      headline = "资本开支 " + AN.amt(capex) + "，与折旧摊销 " + AN.amt(depAll) + " 大体相当（" + AN.x(capexDep) + "），投入节奏平稳";
    }
    const lead = "固定资产期末 " + AN.amt(fa) + "（同比 " + AN.g(gFa) + "），在建工程 " + AN.amt(cip) + "（同比 " + AN.g(gCip) + "）；购建长期资产支付的现金（资本开支）" + AN.amt(capex) + "（同比 " + AN.g(gCapex) + "），相当于期末固定资产的 " + AN.pct(capexRatio) + "、折旧摊销（" + AN.amt(depAll) + "）的 " + AN.x(capexDep) + "。"
      + (ocf != null ? "经营现金流 " + AN.amt(ocf) + "，自由现金流（经营现金流−资本开支）" + AN.amt(fcfree) + "。" : "")
      + (capexSuspect ? "注意：资本开支明显低于折旧摊销，表内数据可能不完整或口径不同，以下判断以资产余额与收入匹配为主。" : verdict === "watch" ? "资本开支与固定资产增长快于收入，需关注新增产能的回报。" : "投入以维持或温和扩张为主，短期折旧压力可控。");
    const paragraphs = [];
    let p1 = "从资本开支强度看，资本开支同比 " + AN.g(gCapex) + "，折旧摊销 " + AN.amt(depAll) + "，资本开支/折旧摊销 " + AN.x(capexDep) + "；"
      + (capexSuspect ? "该比例明显偏低，可能是购建长期资产现金支出未完整解析（例如部分子公司或项目未单列），也可能是公司处于轻资产或维护期，不能直接解读为扩张或收缩。"
        : capexDep > 1.1 ? "资本开支高于折旧摊销，公司处于净扩张阶段，后续折旧将逐步上升。"
          : capexDep < 0.9 ? "资本开支低于折旧摊销，以维持性投入为主，短期新增折旧压力有限。"
            : "资本开支与折旧摊销大体相当，以更新维护为主，尚未明显扩张。")
      + (c.gRev != null ? "同期营业收入同比 " + AN.g(c.gRev) + "。" : "");
    paragraphs.push(p1);
    if (fa != null && cip != null) {
      let p2 = "从资产结构看，固定资产同比 " + AN.g(gFa) + "，在建工程同比 " + AN.g(gCip) + "，在建工程相当于固定资产的 " + AN.pct(r2(cip, fa)) + "（上期 " + AN.pct(r2(cipP, faP)) + "）。";
      if (gCip != null && gFa != null) {
        if (gCip > gFa + 0.05) p2 += "在建工程增长快于固定资产，后续转固将带来新增折旧，利润端压力取决于项目投产后的收入贡献。";
        else if (gCip < gFa - 0.05) p2 += "在建工程增速慢于固定资产，前期项目正在转固，折旧已体现在固定资产增长中。";
        else p2 += "在建与转固节奏大体匹配。";
      }
      paragraphs.push(p2);
    }
    let p3 = "从投入产出匹配看，";
    if (faTurn != null) p3 += "固定资产周转率（营业收入/两期平均固定资产）" + AN.x(faTurn) + "；";
    if (c.gRev != null && gFa != null) p3 += "收入增速（" + AN.g(c.gRev) + "）" + (c.gRev >= gFa ? "快于" : "慢于") + "固定资产增速（" + AN.g(gFa) + "），" + (c.gRev >= gFa ? "资产扩张有收入承接，效率未恶化。" : "资产扩张快于收入，周转率面临下行压力，需观察新增产能的收入贡献。");
    if (fcfree != null && ocf) {
      p3 += capexSuspect
        ? "鉴于资本开支数据可能不完整，按「经营活动现金流量净额 − 资本开支」计算的自由现金流仅供参考，不宜据此判断可分配现金。"
        : "自由现金流 " + AN.amt(fcfree) + "，占经营活动现金流量净额 " + AN.pct(fcfree / ocf) + (fcfree < 0 ? "，资本开支超过经营现金流，需要外部融资或动用存量现金。" : "，经营现金流足以覆盖资本开支。");
    }
    paragraphs.push(p3);
    const boundary = [
      capexSuspect ? "若下期资本开支数据恢复完整，需要重新判断投入强度；当前不宜把低资本开支当成收缩证据。" : (gCapex != null && gCapex > 0.15 ? "若收入增速持续低于固定资产增速、在建工程继续上升，折旧压力会逐步体现。" : "若资本开支明显回升且快于收入，需重新评估折旧压力与回报。"),
      "若在建工程转固后收入没有跟上，固定资产周转率与毛利率会承压。",
      "信息缺口：在建项目明细、预算进度、产能利用率与折旧年限变更未接入。"
    ];
    const tracking = [
      "资本开支增速：" + AN.g(gCapex) + "；资本开支/折旧摊销：" + AN.x(capexDep),
      "固定资产增速：" + AN.g(gFa) + "；在建工程增速：" + AN.g(gCip),
      faTurn != null ? "固定资产周转率：" + AN.x(faTurn) + "（两期平均余额口径）" : null,
      fcfree != null ? "自由现金流：" + AN.amt(fcfree) : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 有息负债（短期借款 / 长期借款 / 一年内到期 / 应付债券 / 租赁负债） ---------- */
  function anDebt(c) {
    const g = c.g, ab = c.ab, cg = c.cg, r2 = c.r2;
    const st = ab("bs", "st_loan"), stP = ab("bs", "st_loan", "prev");
    const cur1 = ab("bs", "noncur_1y_l"), cur1P = ab("bs", "noncur_1y_l", "prev");
    const lt = ab("bs", "lt_loan"), ltP = ab("bs", "lt_loan", "prev");
    const bonds = ab("bs", "bonds"), bondsP = ab("bs", "bonds", "prev");
    const lease = ab("bs", "lease_liab"), leaseP = ab("bs", "lease_liab", "prev");
    const shortC = (st || 0) + (cur1 || 0), shortP = (stP || 0) + (cur1P || 0);
    const totalC = shortC + (lt || 0) + (bonds || 0) + (lease || 0);
    const totalP = shortP + (ltP || 0) + (bondsP || 0) + (leaseP || 0);
    const gTotal = cg(totalC, totalP);
    const cash = g("bs", "cash"), cashP = g("bs", "cash", "prev");
    const cover = r2(cash, shortC), coverP = r2(cashP, shortP);
    const liab = g("bs", "liab_total"), liabP = g("bs", "liab_total", "prev");
    const debtRatio = r2(liab, c.ta), debtRatioP = r2(liabP, c.tap);
    const ocf = g("cf", "ocf");
    const fe = ab("is", "finance_exp"), feP = ab("is", "finance_exp", "prev");
    const ie = ab("is", "interest_exp");
    const metrics = [];
    if (st != null) metrics.push(anRow("短期借款", st, stP, "amt", ""));
    if (cur1 != null) metrics.push(anRow("一年内到期的非流动负债", cur1, cur1P, "amt", ""));
    if (lt != null) metrics.push(anRow("长期借款", lt, ltP, "amt", ""));
    if (bonds != null) metrics.push(anRow("应付债券", bonds, bondsP, "amt", ""));
    metrics.push(anRow("有息负债合计（含租赁）", totalC, totalP, "amt", "同比 " + AN.g(gTotal)));
    if (shortC) metrics.push(anRow("一年内到期占比", shortC / totalC, shortP / totalP, "pct", "短期借款+一年内到期非流动负债"));
    if (cover != null) metrics.push(anRow("现金覆盖短债", cover, coverP, "x", cover >= 1 ? "覆盖充足" : "覆盖不足 1 倍"));
    if (debtRatio != null) metrics.push(anRow("资产负债率", debtRatio, debtRatioP, "pct", "负债合计/资产总计"));
    if (fe != null) metrics.push(anRow("财务费用", fe, feP, "amt", ie != null ? ("其中利息支出 " + AN.amt(ie)) : ""));
    let verdict = "stable";
    if (cover != null && cover < 1) verdict = "watch";
    else if (cover != null && coverP != null && cover < coverP * 0.85 && gTotal != null && gTotal > 0.05) verdict = "watch";
    else if (cover != null && coverP != null && cover > coverP * 1.05 && (gTotal == null || gTotal <= 0.05)) verdict = "good";
    let headline;
    if (shortC && totalC && shortP && totalP && shortC / totalC > shortP / totalP + 0.05) {
      headline = "有息负债 " + AN.g(gTotal) + " 至 " + AN.amt(totalC) + "，一年内到期占比由 " + AN.pct(shortP / totalP) + " 升至 " + AN.pct(shortC / totalC) + "，债务在短期化";
    } else if (cover != null && coverP != null && cover > coverP * 1.05) {
      headline = "有息负债 " + AN.g(gTotal) + " 至 " + AN.amt(totalC) + "，现金覆盖短债由 " + AN.x(coverP) + " 升至 " + AN.x(cover) + "，偿债缓冲改善";
    } else if (cover != null && coverP != null && cover < coverP * 0.85) {
      headline = "有息负债 " + AN.g(gTotal) + " 至 " + AN.amt(totalC) + "，现金覆盖短债由 " + AN.x(coverP) + " 降至 " + AN.x(cover) + "，短期偿付压力上升";
    } else {
      headline = "有息负债 " + AN.g(gTotal) + " 至 " + AN.amt(totalC) + "，一年内到期 " + AN.amt(shortC) + "（占 " + AN.pct(shortC / totalC) + "），现金覆盖 " + AN.x(cover) + "";
    }
    const lead = "有息负债（短期借款 " + AN.amt(st) + " + 一年内到期非流动负债 " + AN.amt(cur1) + " + 长期借款 " + AN.amt(lt) + (bonds != null ? " + 应付债券 " + AN.amt(bonds) : "") + "）合计 " + AN.amt(totalC) + "，同比 " + AN.g(gTotal) + "（" + AN.delta(totalC - totalP) + "）；"
      + "其中一年内到期 " + AN.amt(shortC) + "，占 " + AN.pct(shortC / totalC) + "（上期 " + AN.pct(shortP / totalP) + "）。"
      + (cover != null ? "货币资金 " + AN.amt(cash) + "，覆盖短债 " + AN.x(cover) + "（上期 " + AN.x(coverP) + "）；" : "")
      + (debtRatio != null ? "资产负债率 " + AN.pct(debtRatio) + "（上期 " + AN.pct(debtRatioP) + "）。" : "")
      + (verdict === "watch" ? "短债覆盖下降或偏紧，需要关注滚续与再融资压力。" : "短债覆盖处于合理水平。");
    const paragraphs = [];
    let p1 = "从债务结构看，短期借款同比 " + AN.g(cg(st, stP)) + "，一年内到期非流动负债同比 " + AN.g(cg(cur1, cur1P)) + "，长期借款同比 " + AN.g(cg(lt, ltP)) + "；"
      + "一年内到期有息负债由 " + AN.amt(shortP) + " 变为 " + AN.amt(shortC) + "（" + AN.g(cg(shortC, shortP)) + "），占总有息负债 " + AN.pct(shortC / totalC) + "（上期 " + AN.pct(shortP / totalP) + "）。";
    if (shortC / totalC > shortP / totalP + 0.05) p1 += "债务期限结构短期化，滚续压力上升；但若货币资金同步增加，短期流动性未必紧张。";
    else if (shortC / totalC < shortP / totalP - 0.05) p1 += "债务期限结构长期化，短期偿付压力减轻，但长期利息成本可能上升。";
    else p1 += "长短期结构基本稳定。";
    paragraphs.push(p1);
    let p2 = "从现金覆盖与融资成本看，";
    if (cover != null) p2 += "货币资金 " + AN.amt(cash) + " 覆盖一年内到期有息负债 " + AN.x(cover) + "（上期 " + AN.x(coverP) + "），" + (cover >= 1.5 ? "覆盖较充足。" : cover >= 1 ? "覆盖刚过 1 倍，安全边际偏薄。" : "覆盖不足 1 倍，短期偿付存在缺口。");
    if (ie != null) p2 += "利息支出 " + AN.amt(ie) + (fe != null ? "，财务费用 " + AN.amt(fe) + "（同比 " + AN.g(cg(fe, feP)) + "）" : "") + "。";
    if (ocf != null) p2 += "经营现金流 " + AN.amt(ocf) + "，相当于一年内到期有息负债的 " + AN.x(ocf / shortC) + "。";
    paragraphs.push(p2);
    let p3 = "综合来看，";
    if (verdict === "watch") p3 += "覆盖倍数下降或短期债务占比上升，需核查借款到期分布与再融资安排；若经营现金流能覆盖短期债务，风险更多体现为利息成本而非偿付危机。";
    else p3 += "债务规模与结构未明显恶化，货币资金对短期债务的覆盖仍在 1 倍以上；继续观察短期债务占比与现金覆盖的边际变化。";
    paragraphs.push(p3);
    const boundary = [
      cover != null && cover < 1.5 ? "若现金覆盖跌破 1 倍，或短期借款/一年内到期负债继续上升，需要下调偿债判断。" : "若一年内到期占比继续上升、现金覆盖明显下降，需要重新评估债务结构。",
      "若经营现金流转弱或投资支出继续增加，可能推高后续融资需求。",
      "信息缺口：借款利率区间、担保/抵押结构与到期分布未在本次提取的附注表中。"
    ];
    const tracking = [
      "有息负债合计：" + AN.amt(totalC) + "（同比 " + AN.g(gTotal) + "）",
      "一年内到期占比：" + AN.pct(shortC / totalC) + "（上期 " + AN.pct(shortP / totalP) + "）",
      cover != null ? "现金覆盖短债：" + AN.x(cover) + "（上期 " + AN.x(coverP) + "）" : null,
      debtRatio != null ? "资产负债率：" + AN.pct(debtRatio) + "（上期 " + AN.pct(debtRatioP) + "）" : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 合同负债 ---------- */
  function anContractLiab(c) {
    const g = c.g, cg = c.cg, r2 = c.r2;
    const v = c.cur, p = c.prev, gv = c.chg;
    const ca = g("bs", "contract_asset"), caP = g("bs", "contract_asset", "prev");
    const gRev = c.gRev;
    const dayC = (v != null && c.rev) ? v / c.rev * 365 : null;
    const dayP = (p != null && c.revp) ? p / c.revp * 365 : null;
    const gCa = cg(ca, caP);
    const metrics = [];
    metrics.push(anRow("合同负债余额", v, p, "amt", gRev != null ? ("较收入增速 " + (gv >= gRev ? "快 " : "慢 ") + Math.abs((gv - gRev) * 100).toFixed(2) + "pp") : ""));
    metrics.push(anRow("营业收入（对照）", c.rev, c.revp, "amt", ""));
    if (dayC != null) metrics.push(anRow("合同负债 / 收入 × 365", dayC, dayP, "days", "已收钱、未交货的天数"));
    if (ca != null) metrics.push(anRow("合同资产", ca, caP, "amt", "同比 " + AN.g(gCa)));
    let verdict = "stable";
    if (gv != null && gRev != null && gv > gRev * 1.5 && gv > 0.1) verdict = "good";
    else if (gv != null && gRev != null && gv < gRev - 0.05) verdict = "watch";
    let headline;
    if (verdict === "good") headline = "合同负债 " + AN.g(gv) + "，快于收入 " + AN.g(gRev) + "，预收储备增厚，但需排除渠道压货";
    else if (verdict === "watch") headline = "合同负债 " + AN.g(gv) + (gv < 0 ? "，前期预收结转收入，未来可结转规模下降" : "，慢于收入 " + AN.g(gRev) + "，预收储备减少");
    else headline = "合同负债 " + AN.g(gv) + "，与收入增速接近，预收储备基本稳定";
    const lead = "合同负债期末 " + AN.amt(v) + "，同比 " + AN.g(gv) + "（" + AN.delta(v - p) + "），相当于 " + AN.days(dayC) + " 的营业收入（上期 " + AN.days(dayP) + "）；同期营业收入同比 " + AN.g(gRev) + "。"
      + (ca != null ? "合同资产 " + AN.amt(ca) + "（同比 " + AN.g(gCa) + "），合同资产/合同负债 " + AN.pct(r2(ca, v)) + "（上期 " + AN.pct(r2(caP, p)) + "）。" : "")
      + (verdict === "good" ? "预收增速快于收入，短期收入有预收储备支撑；但渠道压货与返利政策也会造成同样的数字，需结合合同负债账龄判断。"
        : verdict === "watch" ? (gv < 0 ? "预收下降，说明前期预收正在结转收入，未来可结转规模减少。" : "预收增长慢于收入，前期预收正在结转，预收储备减少。")
          : "预收与收入增速大体匹配，无明显异常。");
    const paragraphs = [];
    paragraphs.push("从合同负债与营业收入的匹配看，合同负债同比 " + AN.g(gv) + "，收入同比 " + AN.g(gRev) + "，合同负债相当于 " + AN.days(dayC) + " 收入（上期 " + AN.days(dayP) + "）；"
      + (gv > gRev ? "预收增长快于收入，说明在手订单或预收款增加，但也可能来自渠道压货或返利政策变化。"
        : gv < gRev ? (gv < 0 ? "预收下降、收入增长，前期预收正在结转，未来收入的预收支撑减弱。" : "预收增长慢于收入，前期预收正在结转，未来收入的预收支撑减弱。")
          : "预收与收入同速，合同负债规模稳定。"));
    if (ca != null) paragraphs.push("从合同资产看，合同资产同比 " + AN.g(gCa) + "，合同资产/合同负债由 " + AN.pct(r2(caP, p)) + " 变为 " + AN.pct(r2(ca, v)) + "，"
      + (r2(ca, v) != null && r2(caP, p) != null && r2(ca, v) < r2(caP, p)
        ? (gv != null && gv < 0 ? "合同资产降幅更大，预收下降主要来自前期预收结转，而非结算拖延。" : "说明预收增长并非来自结算减少，而是实际收款增加。")
        : "说明已完工未结算部分同步增加，结算节奏未明显加快。"));
    paragraphs.push("综合来看，" + (verdict === "good" ? "合同负债为短期收入提供预收储备，但需结合账龄与上年预收结转情况确认可持续性。"
      : verdict === "watch" ? (gv < 0 ? "预收下降本身不构成风险信号，但意味着后续收入中「已收款待交付」的缓冲减少。" : "预收增速慢于收入，预收储备减少；需核对合同负债账龄与结转节奏，确认是阶段性结算还是需求走弱。")
        : "预收无明显异常，继续观察其与收入增速的相对变化。"));
    const boundary = [
      verdict === "good" ? "若下期合同负债增速回落到收入以下，说明本期预收增加可能只是阶段性收款或渠道压货。"
        : verdict === "watch" ? "若下期合同负债增速回升到收入以上，说明本期下降只是阶段性结转；若继续下滑，后续收入的预收支撑会进一步减弱。"
          : "若下期合同负债增速反超收入且合同资产没有同步增加，才说明预收蓄水池在增厚。",
      "信息缺口：合同负债账龄、上年预收在本期结转收入的比例未接入。"
    ];
    const tracking = [
      "合同负债增速 vs 收入增速：" + AN.g(gv) + " vs " + AN.g(gRev),
      dayC != null ? "合同负债/收入×365：" + AN.days(dayC) + "（上期 " + AN.days(dayP) + "）" : null,
      ca != null ? "合同资产同比：" + AN.g(gCa) : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 商誉 ---------- */
  function anGoodwill(c) {
    const g = c.g, cg = c.cg, r2 = c.r2;
    const v = c.cur, p = c.prev, gv = c.chg;
    const eq = g("bs", "equity_parent") || g("bs", "equity_total");
    const eqP = g("bs", "equity_parent", "prev") || g("bs", "equity_total", "prev");
    const np = g("is", "np_parent") || g("is", "net_profit");
    const npP = g("is", "np_parent", "prev") || g("is", "net_profit", "prev");
    const ai = c.ab("is", "asset_impair"), aiP = c.ab("is", "asset_impair", "prev");
    const metrics = [];
    metrics.push(anRow("商誉余额", v, p, "amt", "同比 " + AN.g(gv)));
    if (eq != null) metrics.push(anRow("占归母权益", r2(v, eq), r2(p, eqP), "pct", ""));
    if (np != null) metrics.push(anRow("相当于归母净利润", r2(v, np), r2(p, npP), "x", "一次减值可抵减多年利润"));
    if (ai != null) metrics.push(anRow("资产减值损失（合计）", ai, aiP, "amt", "含存货/固定资产/商誉等"));
    let verdict = "stable";
    if (gv != null && gv < -0.01) verdict = "watch";
    else if (eq != null && v / eq > 0.3) verdict = "watch";
    let headline;
    if (gv != null && gv < -0.01) headline = "商誉同比 " + AN.g(gv) + "，本期发生了减值或处置，需核对减值测试假设";
    else if (eq != null && v / eq > 0.3) headline = "商誉 " + AN.amt(v) + "，占归母权益 " + AN.pct(v / eq) + "，规模偏高；减值风险需持续跟踪";
    else if (gv != null && gv > 0.005) headline = "商誉 " + AN.amt(v) + "，同比 " + AN.g(gv) + "，占归母权益 " + AN.pct(r2(v, eq)) + "，账面增加，未见减值迹象";
    else headline = "商誉 " + AN.amt(v) + "，占归母权益 " + AN.pct(r2(v, eq)) + "，本期账面基本未变";
    const lead = "商誉期末 " + AN.amt(v) + "，同比 " + AN.g(gv) + "（" + AN.delta(v - p) + "），占归母权益 " + AN.pct(r2(v, eq)) + "（上期 " + AN.pct(r2(p, eqP)) + "），相当于归母净利润的 " + AN.x(r2(v, np)) + "。"
      + (ai != null ? "利润表资产减值损失合计 " + AN.amt(ai) + "（同比 " + AN.g(cg(ai, aiP)) + "），需对照附注确认其中是否涉及商誉。" : "")
      + "商誉不产生现金，只有减值会进利润，因此对现金流没有直接影响，但会通过权益与利润表冲击账面价值。";
    const paragraphs = [];
    paragraphs.push("从规模与变动看，商誉同比 " + AN.g(gv) + "，" + (Math.abs(gv || 0) < 0.005 ? "本期账面价值未变化，说明无新增并购，也未对商誉计提减值（或减值已在此前年度提足）。" : gv < 0 ? "账面价值下降，通常来自减值或处置子公司。" : "账面价值上升，通常来自新增并购或汇率折算。")
      + "占归母权益 " + AN.pct(r2(v, eq)) + "，相当于 " + AN.x(r2(v, np)) + " 年归母净利润。");
    paragraphs.push("从减值迹象看，资产减值损失合计 " + AN.amt(ai) + "（上期 " + AN.amt(aiP) + "），" + (ai != null && aiP != null && ai > aiP * 1.2 ? "同比增加，可能包含商誉或长期资产减值，需查阅附注拆分。" : "未明显放大；但商誉减值测试依赖增长率、折现率等假设，表内数字无法判断假设是否趋严。")
      + "若被并购资产组收入或利润不达预期，商誉减值将一次性冲击利润。");
    paragraphs.push("综合来看，" + (gv != null && gv < -0.01
      ? "商誉下降说明本期已发生减值或处置；虽然占权益 " + AN.pct(r2(v, eq)) + "，仍要核对减值金额是否已计入本期损益，以及剩余商誉对应资产组是否还有减值压力。"
      : v / eq > 0.2
        ? "商誉占权益 " + AN.pct(r2(v, eq)) + "，不算低；本期没有减值不等于没有风险，被并购资产组的业绩承诺与现金流是核心变量。"
        : "商誉占权益比例不高，短期对报表的冲击有限，但仍需关注被并购资产组的业绩承诺与现金流。"));
    const boundary = [
      "若被并购资产组收入、利润或现金流低于预期，或折现率上升，可能触发商誉减值。",
      "若下期商誉账面价值下降，需核对是减值还是处置，以及对利润的影响金额。",
      "信息缺口：商誉减值测试的增长率、折现率假设与资产组划分未在本次提取的附注表中。"
    ];
    const tracking = [
      "商誉余额：" + AN.amt(v) + "（同比 " + AN.g(gv) + "）",
      "占归母权益：" + AN.pct(r2(v, eq)),
      np != null ? "相当于归母净利润：" + AN.x(r2(v, np)) : null,
      ai != null ? "资产减值损失合计：" + AN.amt(ai) + "（上期 " + AN.amt(aiP) + "）" : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 费用类（销售 / 管理 / 研发） ---------- */
  function anExpense(c) {
    const g = c.g, ab = c.ab, cg = c.cg, r2 = c.r2;
    const v = ab("is", c.key), p = ab("is", c.key, "prev"), gv = cg(v, p);
    const name = (c.row && c.row.name) || c.key;
    const erC = r2(v, c.rev), erP = r2(p, c.revp);
    const erD = (erC != null && erP != null) ? erC - erP : null;
    const cost = c.cost, costp = c.costp;
    const gmC = (c.rev && cost != null) ? 1 - cost / c.rev : null;
    const gmP = (c.revp && costp != null) ? 1 - costp / c.revp : null;
    const gmD = (gmC != null && gmP != null) ? gmC - gmP : null;
    const op = g("is", "op_profit"), opp = g("is", "op_profit", "prev");
    const gOp = cg(op, opp);
    const metrics = [];
    metrics.push(anRow(name + "金额", v, p, "amt", "费用按绝对值列示"));
    metrics.push(anRow("营业收入（对照）", c.rev, c.revp, "amt", ""));
    metrics.push(anRow(name + "率（/营业收入）", erC, erP, "pct", erD != null ? ("较上期 " + AN.ppw(erD)) : ""));
    if (gmC != null) metrics.push(anRow("毛利率（对照）", gmC, gmP, "pct", gmD != null ? ("较上期 " + AN.ppw(gmD)) : ""));
    if (op != null) metrics.push(anRow("营业利润", op, opp, "amt", "同比 " + AN.g(gOp)));
    let verdict = "stable";
    if (erD != null && erD > 0.01 && (c.gRev == null || gv > c.gRev)) verdict = "watch";
    else if (erD != null && erD < -0.005) verdict = "good";
    let headline;
    if (verdict === "watch") headline = name + "同比 " + AN.g(gv) + "，快于收入 " + AN.g(c.gRev) + "，费用率升 " + Math.abs(erD * 100).toFixed(2) + "pp，对利润形成挤压";
    else if (verdict === "good") headline = name + "同比 " + AN.g(gv) + "，慢于收入 " + AN.g(c.gRev) + "，费用率降 " + Math.abs(erD * 100).toFixed(2) + "pp，规模效应在体现";
    else headline = name + "同比 " + AN.g(gv) + "，与收入增速接近，费用率基本稳定";
    const lead = name + "本期 " + AN.amt(v) + "，同比 " + AN.g(gv) + "（" + AN.delta(v - p) + "），占营业收入 " + AN.pct(erC) + "（上期 " + AN.pct(erP) + "，" + AN.ppw(erD) + "）；同期营业收入同比 " + AN.g(c.gRev) + "。"
      + (gmD != null ? "毛利率 " + AN.pct(gmC) + "（上期 " + AN.pct(gmP) + "，" + AN.ppw(gmD) + "），" + (gmD > 0 && erD != null && erD > 0 ? "毛利改善的一部分被费用率上升抵消。" : gmD > 0 ? "毛利改善未被费用率上升明显抵消。" : "毛利承压，费用端需保持克制。") : "")
      + "营业利润同比 " + AN.g(gOp) + "。";
    const paragraphs = [];
    paragraphs.push("从费用率看，费用同比 " + AN.g(gv) + "，收入同比 " + AN.g(c.gRev) + "，" + (gv > c.gRev ? "费用增速快于收入，费用率" + AN.ppw(erD) + "，规模效应未体现。" : "费用增速慢于收入，费用率" + AN.ppw(erD) + "，经营杠杆偏有利。")
      + (gmD != null ? "同期毛利率" + AN.ppw(gmD) + "，"
        + (erD != null && erD > 0
          ? (gmD - erD > 0 ? "毛利改善大于费用率上升，营业利润仍有改善空间。" : "毛利改善被费用率上升抵消，营业利润增速受限。")
          : "费用率未上升，毛利率变化更直接地传导至营业利润。") : ""));
    paragraphs.push("从费用结构看，" + (c.key === "selling" ? "销售费用通常对应渠道、广告与销售人员投入，若费用率持续上升而收入未加速，说明获客成本上升或竞争加剧。"
      : c.key === "admin" ? "管理费用更多是组织与后台成本，费用率上升通常反映组织扩张或一次性费用；若收入同步增长，规模效应应逐步摊薄。"
        : "研发费用属于主动投入，费用率上升短期压制利润，但影响未来产品与竞争力；关键看研发投入能否转化为收入与毛利。")
      + "仅凭利润表无法看清费用明细，增量来自人工、广告还是其他项目，需对照附注的费用明细表。");
    paragraphs.push("综合来看，" + (verdict === "watch" ? "费用率上升对利润形成边际压力；若下期收入加速、费用率回落，则更接近阶段性投入，否则需关注盈利质量。" : verdict === "good" ? "费用控制好于收入增长，费用率下降对利润形成正向贡献。" : "费用与收入同向变动，暂无需特别解读。"));
    const boundary = [
      verdict === "watch" ? "若下期费用率继续上升且收入没有加速，营业利润增速会继续承压。" : "若下期费用增速反超收入、费用率明显上升，需要重新评估投入效率。",
      "信息缺口：费用明细（人工、广告、折旧摊销等）未在本次提取的附注表中。"
    ];
    const tracking = [
      name + "增速 vs 收入增速：" + AN.g(gv) + " vs " + AN.g(c.gRev),
      name + "率：" + AN.pct(erC) + "（上期 " + AN.pct(erP) + "）",
      gmC != null ? "毛利率：" + AN.pct(gmC) + "（上期 " + AN.pct(gmP) + "）" : null,
      op != null ? "营业利润增速：" + AN.g(gOp) : null
    ].filter(Boolean);
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  /* ---------- 投资/筹资净额、现金净增加、汇率影响 ---------- */
  function anCfNet(c) {
    const g = c.g, ab = c.ab, cg = c.cg, r2 = c.r2;
    const name = (c.row && c.row.name) || c.key;
    const v = c.cur, p = c.prev;
    if (v == null) {
      return {
        verdict: "limited", headline: name + " 本期没有可比数字",
        lead: "这一行没有解析出本期金额，无法展开分析；请对照年报原文核对。",
        metrics: [], paragraphs: [], boundary: ["缺少本期与上期两期数字。"], tracking: []
      };
    }
    const dir = function (x) { return x < 0 ? "净流出" : "净流入"; };
    const ocf = g("cf", "ocf"), ocfP = g("cf", "ocf", "prev");
    const icf = g("cf", "icf"), icfP = g("cf", "icf", "prev");
    const fin = g("cf", "fcf"), finP = g("cf", "fcf", "prev");
    const cni = g("cf", "cash_net_inc"), cniP = g("cf", "cash_net_inc", "prev");
    const fx = g("cf", "fx_effect"), fxP = g("cf", "fx_effect", "prev");
    const metrics = [];
    let verdict = "stable", headline = "", lead = "", paragraphs = [], boundary = [], tracking = [];
    if (c.key === "icf") {
      const invIn = ab("cf", "invest_in_total"), invInP = ab("cf", "invest_in_total", "prev");
      const invOut = ab("cf", "invest_out_total"), invOutP = ab("cf", "invest_out_total", "prev");
      const invPay = ab("cf", "invest_pay"), invPayP = ab("cf", "invest_pay", "prev");
      const gIn = cg(invIn, invInP), gOut = cg(invOut, invOutP), gPay = cg(invPay, invPayP);
      let change;
      if (v < 0 && p != null && p < 0) change = Math.abs(v) > Math.abs(p) ? "净流出扩大 " + AN.amt(Math.abs(v) - Math.abs(p)) : "净流出收窄 " + AN.amt(Math.abs(p) - Math.abs(v));
      else if (v < 0 && p != null && p >= 0) change = "由净流入转为净流出";
      else if (v >= 0 && p != null && p < 0) change = "由净流出转为净流入";
      else change = p == null ? "" : (v >= p ? "净流入增加 " + AN.amt(v - p) : "净流入减少 " + AN.amt(p - v));
      const cover = (ocf && v < 0) ? r2(Math.abs(v), Math.abs(ocf)) : null;
      if (v < 0 && ocf && Math.abs(v) > Math.abs(ocf)) verdict = "watch";
      else if (v < 0 && p != null && p < 0 && Math.abs(v) < Math.abs(p) * 0.8) verdict = "good";
      headline = "投资活动" + dir(v) + " " + AN.amt(v) + (p != null ? "（上期" + dir(p) + " " + AN.amt(p) + "）" : "") + (change ? "，" + change : "")
        + (cover != null ? "，相当于经营现金流的 " + AN.pct(cover) : "");
      lead = "投资活动现金流入小计 " + AN.amt(invIn) + "（同比 " + AN.g(gIn) + "），流出小计 " + AN.amt(invOut) + "（同比 " + AN.g(gOut) + "），净额 " + dir(v) + " " + AN.amt(v) + "（上期 " + dir(p || 0) + " " + AN.amt(p) + "）。"
        + (invPay != null ? "流出中「投资支付的现金」" + AN.amt(invPay) + "（同比 " + AN.g(gPay) + "），占流出 " + AN.pct(r2(invPay, invOut)) + "。" : "")
        + (cover != null ? (ocf >= Math.abs(v) ? "经营现金流足以覆盖投资净流出。" : "经营现金流不足以覆盖投资净流出，缺口靠存量现金或筹资补足。") : "");
      metrics.push(anRow("投资活动现金流入小计", invIn, invInP, "amt", "同比 " + AN.g(gIn)));
      metrics.push(anRow("投资活动现金流出小计", invOut, invOutP, "amt", "同比 " + AN.g(gOut)));
      metrics.push(anRow("投资活动现金流净额", v, p, "amt", "负数为净流出"));
      if (invPay != null) metrics.push(anRow("其中：投资支付的现金", invPay, invPayP, "amt", "占流出 " + AN.pct(r2(invPay, invOut))));
      if (cover != null) metrics.push(anRow("投资净流出 / 经营现金流", cover, null, "pct", "覆盖能力"));
      paragraphs.push("从投资活动现金流入与流出看，流入同比 " + AN.g(gIn) + "、流出同比 " + AN.g(gOut) + "，" + (gIn != null && gOut != null ? (gOut > gIn ? "流出增速快于流入，" : "流入增速快于流出，") : "") + (change || "") + "。"
        + (invPay != null ? "流出中占比最大的是「投资支付的现金」" + AN.amt(invPay) + "，占 " + AN.pct(r2(invPay, invOut)) + "，通常对应理财、定期存款或股权类配置，不等同于产能扩张；真实资本投入应看购建长期资产支付的现金。" : ""));
      paragraphs.push("从投资活动与经营活动的现金流匹配看，经营活动现金流量净额 " + AN.amt(ocf) + "，"
        + (v < 0 ? "投资活动现金净流出相当于其 " + AN.pct(cover) + "，" + (ocf >= Math.abs(v) ? "经营活动现金流量净额足以覆盖，投资未迫使公司新增融资。" : "经营活动现金流量净额不足以覆盖，缺口需由存量现金或筹资补足。") : "投资活动本身为净流入，不消耗经营现金。")
        + (invPay != null && invOut ? "另外，投资流出中有 " + AN.pct(r2(invPay, invOut)) + " 为「投资支付的现金」，因此净额波动很可能来自资金配置而非产能变化。" : ""));
      paragraphs.push("综合来看，" + (verdict === "watch" ? "投资净流出超过经营活动现金流量净额，若流出继续扩大，需核查缺口是靠存量现金还是新增借款补足；同时区分理财配置与真实的产能、并购投入。" : verdict === "good" ? "投资净流出收窄，对现金的占用下降；但需确认并非通过压缩必要产能投入实现。" : "投资净流出仍在经营活动现金流量净额可覆盖范围内，单期变化更多反映理财配置与项目节奏，需持续跟踪「投资支付的现金」与资本开支的构成。"));
      boundary = [
        "若下期投资净流出继续扩大并超过经营现金流，需要看缺口是靠存量现金还是新增借款补足。",
        "若「投资支付的现金」占比高，投资净额的波动更多是理财/存款配置，不能直接当产能扩张或收缩。",
        "信息缺口：投资明细（理财、定期存款、股权投资、购建长期资产）未逐项接入。"
      ];
      tracking = [
        "投资活动净额：" + dir(v) + " " + AN.amt(v) + (p != null ? "（上期" + dir(p) + " " + AN.amt(p) + "）" : ""),
        cover != null ? "投资净流出 / 经营现金流：" + AN.pct(cover) : null,
        invPay != null ? "投资支付的现金：" + AN.amt(invPay) + "（占流出 " + AN.pct(r2(invPay, invOut)) + "）" : null
      ].filter(Boolean);
      return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
    }
    if (c.key === "fcf") {
      const finIn = ab("cf", "fin_in_total"), finInP = ab("cf", "fin_in_total", "prev");
      const finOut = ab("cf", "fin_out_total"), finOutP = ab("cf", "fin_out_total", "prev");
      const borrow = ab("cf", "borrow"), borrowP = ab("cf", "borrow", "prev");
      const divp = ab("cf", "dividend_pay"), divpP = ab("cf", "dividend_pay", "prev");
      const gB = cg(borrow, borrowP), gD = cg(divp, divpP), gIn = cg(finIn, finInP), gOut = cg(finOut, finOutP);
      const coverDiv = (ocf != null && divp) ? r2(ocf, divp) : null;
      const divShare = r2(divp, finOut);
      let change;
      if (v < 0 && p != null && p < 0) change = Math.abs(v) > Math.abs(p) ? "净流出扩大 " + AN.amt(Math.abs(v) - Math.abs(p)) : "净流出收窄 " + AN.amt(Math.abs(p) - Math.abs(v));
      else if (v < 0 && p != null && p >= 0) change = "由净流入转为净流出";
      else if (v >= 0 && p != null && p < 0) change = "由净流出转为净流入";
      else change = p == null ? "" : (v >= p ? "净流入增加 " + AN.amt(v - p) : "净流入减少 " + AN.amt(p - v));
      if (v >= 0 && (ocf == null || ocf < 0)) verdict = "watch";
      else if (v < 0 && coverDiv != null && coverDiv < 1) verdict = "watch";
      headline = "筹资活动" + dir(v) + " " + AN.amt(v) + (p != null ? "（上期" + dir(p) + " " + AN.amt(p) + "）" : "") + (change ? "，" + change : "")
        + (v < 0 ? (gB != null ? "；取得借款同比 " + AN.g(gB) : "") + (coverDiv != null ? "，经营现金流对分红付息的覆盖 " + AN.x(coverDiv) : "") : (gB != null ? "；取得借款同比 " + AN.g(gB) : ""));
      lead = "筹资活动现金流入小计 " + AN.amt(finIn) + "（同比 " + AN.g(gIn) + "），其中取得借款 " + AN.amt(borrow) + "（同比 " + AN.g(gB) + "）；流出小计 " + AN.amt(finOut) + "（同比 " + AN.g(gOut) + "），其中分配股利、利润或偿付利息 " + AN.amt(divp) + "（同比 " + AN.g(gD) + "）。净额 " + dir(v) + " " + AN.amt(v) + "（上期 " + dir(p || 0) + " " + AN.amt(p) + "）。";
      metrics.push(anRow("筹资活动现金流入小计", finIn, finInP, "amt", "同比 " + AN.g(gIn)));
      metrics.push(anRow("其中：取得借款收到的现金", borrow, borrowP, "amt", "同比 " + AN.g(gB)));
      metrics.push(anRow("筹资活动现金流出小计", finOut, finOutP, "amt", "同比 " + AN.g(gOut)));
      metrics.push(anRow("其中：分红/付息付现", divp, divpP, "amt", "同比 " + AN.g(gD)));
      metrics.push(anRow("筹资活动现金流净额", v, p, "amt", "负数为净流出"));
      if (coverDiv != null) metrics.push(anRow("经营现金流 / 分红付息", coverDiv, null, "x", coverDiv >= 1 ? "覆盖充足" : "覆盖不足 1 倍"));
      paragraphs.push("从筹资活动现金流入与流出看，取得借款 " + AN.amt(borrow) + "（同比 " + AN.g(gB) + "），筹资活动现金流入小计 " + AN.amt(finIn) + "（同比 " + AN.g(gIn) + "）；流出小计 " + AN.amt(finOut) + "（同比 " + AN.g(gOut) + "），其中分红/付息付现 " + AN.amt(divp) + "（同比 " + AN.g(gD) + "）。净额" + dir(v) + " " + AN.amt(v) + "。");
      paragraphs.push("从筹资净额的构成看，"
        + (v < 0
          ? "筹资净流出主要对应分红付息与债务偿付：" + (divShare != null ? "分红付息占筹资流出的 " + AN.pct(divShare) + "，" : "")
            + (coverDiv != null ? "经营活动现金流量净额对分红付息的覆盖 " + AN.x(coverDiv) + "，" : "")
            + (divShare != null && divShare >= 0.4
              ? (coverDiv != null && coverDiv >= 1 ? "分红付息是净流出的主要构成，且主要由经营活动现金流量净额支撑，属于主动回报股东。" : "分红付息是净流出的主要构成，但经营现金流覆盖不足，将消耗存量现金。")
              : (gB != null && gB < -0.05 ? "取得借款同比 " + AN.g(gB) + "，流出更多对应偿还借款与付息，偏向主动降杠杆而非分红压力。" : "流出更多对应债务偿付与付息安排，需结合借款余额判断是主动降杠杆还是被动滚续。"))
          : "筹资净流入说明本期在补充外部资金：" + (gB != null ? "取得借款同比 " + AN.g(gB) + "，" : "") + (ocf != null ? "经营活动现金流量净额 " + AN.amt(ocf) + "，" + (ocf > 0 ? "经营活动现金流为正，具备内生现金创造能力，筹资流入更可能用于投资或分红安排。" : "经营活动现金流为负，筹资流入可能用于弥补经营资金缺口。") : "需结合经营现金流判断是主动扩张还是弥补缺口。")));
      paragraphs.push("综合来看，" + (verdict === "watch" ? "筹资端转为净流入或经营现金流无法覆盖分红付息，说明现金对融资的依赖上升，需结合货币资金与短期债务覆盖评估滚续压力。" : v < 0 ? "筹资净流出本身不构成风险信号，关键在于经营现金流能否覆盖分红付息与短期债务；本期覆盖" + (coverDiv != null ? "为 " + AN.x(coverDiv) : "数据有限") + "，需持续跟踪借款余额与分红政策的可持续性。" : "筹资净流入需确认用途：用于投资扩张且项目回报可期，还是弥补经营现金流缺口；后者将削弱现金质量。"));
      boundary = [
        "若下期取得借款明显回升、筹资转为净流入，需要看是正常滚续还是经营现金流转弱。",
        "若分红付息超过经营现金流，筹资净流出会消耗存量现金，需结合货币资金与短债覆盖判断。",
        "信息缺口：借款与债券到期结构、利率与分红政策未在本次提取的附注表中。"
      ];
      tracking = [
        "筹资活动净额：" + dir(v) + " " + AN.amt(v) + (p != null ? "（上期" + dir(p) + " " + AN.amt(p) + "）" : ""),
        "取得借款收到现金：" + AN.amt(borrow) + "（同比 " + AN.g(gB) + "）",
        "分红/付息付现：" + AN.amt(divp) + "（同比 " + AN.g(gD) + "）",
        coverDiv != null ? "经营现金流 / 分红付息：" + AN.x(coverDiv) : null
      ].filter(Boolean);
      return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
    }
    if (c.key === "cash_net_inc") {
      const gv = cg(v, p);
      if (v < 0 && (p == null || p >= 0)) verdict = "watch";
      else if (ocf != null && ocf > 0 && icf != null && Math.abs(icf) <= ocf && v > 0 && (p == null || v >= p)) verdict = "good";
      const comp = function (x) { return x == null ? "—" : (x >= 0 ? "+" : "−") + fmtYi(Math.abs(x)) + " 亿元"; };
      headline = "现金及现金等价物" + (v >= 0 ? "净增加 " : "净减少 ") + AN.amt(v) + (p != null ? "（上期" + (p >= 0 ? "净增 " : "净减 ") + AN.amt(p) + "）" : "")
        + "：经营 " + comp(ocf) + "、投资 " + comp(icf) + "、筹资 " + comp(fin) + (fx != null ? "、汇率 " + comp(fx) : "");
      lead = "现金及现金等价物" + (v >= 0 ? "净增加 " : "净减少 ") + AN.amt(v) + "，同比 " + AN.g(gv) + "。拆分来看，经营活动 " + comp(ocf) + "、投资活动 " + comp(icf) + "、筹资活动 " + comp(fin) + (fx != null ? "、汇率影响 " + comp(fx) : "") + "。"
        + (ocf != null && icf != null && v >= 0 ? (ocf >= Math.abs(icf) ? "经营现金流覆盖投资后仍有结余。" : "经营现金流不足以覆盖投资，靠筹资或存量现金补足。") : v < 0 ? "现金净减少，需看是主动配置还是经营/融资收缩。" : "");
      metrics.push(anRow("经营活动现金流净额", ocf, ocfP, "amt", ""));
      metrics.push(anRow("投资活动现金流净额", icf, icfP, "amt", "负数为净流出"));
      metrics.push(anRow("筹资活动现金流净额", fin, finP, "amt", "负数为净流出"));
      if (fx != null) metrics.push(anRow("汇率变动影响", fx, fxP, "amt", ""));
      metrics.push(anRow("现金及现金等价物净增加额", v, p, "amt", ""));
      const cniEnd = g("cf", "cash_end"), cniEndP = g("cf", "cash_end", "prev");
      if (cniEnd != null) metrics.push(anRow("期末现金及现金等价物余额", cniEnd, cniEndP, "amt", ""));
      paragraphs.push("从现金及现金等价物净增加额的构成看，经营活动 " + comp(ocf) + "、投资活动 " + comp(icf) + "、筹资活动 " + comp(fin) + (fx != null ? "、汇率影响 " + comp(fx) : "") + "，合计" + (v >= 0 ? "净增加 " : "净减少 ") + AN.amt(v) + "（上期" + (p != null && p < 0 ? "净减 " : "净增 ") + AN.amt(p) + "）。");
      const finOut2 = (fin != null && fin < 0) ? Math.abs(fin) : 0;
      paragraphs.push("从现金增量的来源质量看，" + (ocf != null && icf != null
        ? (ocf >= Math.abs(icf) + finOut2
          ? "经营活动现金流量净额 " + AN.amt(ocf) + " 足以同时覆盖投资净流出 " + AN.amt(icf) + (finOut2 ? " 与筹资净流出 " + AN.amt(fin) : "") + "，现金增加主要来自经营活动，现金含量较高。"
          : ocf >= Math.abs(icf)
            ? "经营活动现金流量净额 " + AN.amt(ocf) + " 足以覆盖投资净流出 " + AN.amt(icf) + "，但加上筹资净流出 " + AN.amt(fin) + " 后不足，现金" + (v < 0 ? "净减少 " + AN.amt(v) : "净增加收窄至 " + AN.amt(v)) + "，缺口由存量现金或资产变现补足。"
            : "经营活动现金流量净额 " + AN.amt(ocf) + " 不足以覆盖投资净流出 " + AN.amt(icf) + "，缺口靠" + (fin != null && fin > 0 ? "筹资净流入 " + AN.amt(fin) : "存量现金或资产变现") + "补足，现金增量对外部融资或资产处置的依赖较高。")
        : "经营或投资数据不完整，无法判断现金增量的来源。"));
      paragraphs.push("综合来看，" + (verdict === "watch" ? "现金及现金等价物由增转减，需先区分分红、投资等主动支出与经营活动现金流转弱；若经营活动现金流仍能覆盖投资与分红，减少更多属于资金配置，否则需警惕流动性收紧。" : verdict === "good" ? "经营活动现金流覆盖投资后仍有结余，现金实现内生增长，质量较好；下一步观察结余是否用于分红、偿债或再投资。" : "现金净增加需结合来源判断：主要来自经营活动则现金质量较高，主要来自筹资或存量资产变现则可持续性较弱。"));
      boundary = [
        "若下期经营现金流回落、投资支出维持，现金净增加可能转为净减少，需要看筹资补位情况。",
        "若现金净增加主要来自筹资或资产变现，而不是经营现金流，需要下调现金质量判断。",
        "信息缺口：受限资金、现金管理安排与期后大额支出未在本次提取的附注表中。"
      ];
      tracking = [
        "现金及现金等价物净增加额：" + (v >= 0 ? "净增 " : "净减 ") + AN.amt(v) + "（上期 " + (p != null && p < 0 ? "净减 " : "净增 ") + AN.amt(p) + "）",
        ocf != null && icf != null ? "经营现金流 / 投资净流出：" + AN.x(ocf / Math.abs(icf)) : null,
        fin != null ? "筹资活动净额：" + (fin >= 0 ? "净流入 " : "净流出 ") + AN.amt(fin) : null
      ].filter(Boolean);
      return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
    }
    /* fx_effect：汇率变动对现金的影响 */
    const gv = cg(v, p);
    const cni2 = cni;
    const share = (cni2 != null && cni2 !== 0) ? r2(v, cni2) : null;
    headline = "汇率变动对现金的影响 " + (v >= 0 ? "+" : "−") + fmtYi(Math.abs(v)) + " 亿元（上期 " + (p != null ? (p >= 0 ? "+" : "−") + fmtYi(Math.abs(p)) : "—") + " 亿元）"
      + (share != null ? "，相当于现金净增加额的 " + AN.pct(Math.abs(share)) : "") + (Math.abs(v) < 1 ? "，金额很小，对现金影响有限" : "");
    lead = "汇率变动对现金及现金等价物的影响为 " + (v >= 0 ? "+" : "−") + fmtYi(Math.abs(v)) + " 亿元，同比 " + AN.g(gv) + "；这是外币现金折算差额，不来自经营、投资或筹资活动。";
    metrics.push(anRow("汇率变动影响", v, p, "amt", "外币现金折算差额"));
    if (cni2 != null) metrics.push(anRow("现金及现金等价物净增加额", cni2, cniP, "amt", ""));
    paragraphs.push("汇率变动对现金的影响是外币现金按期末汇率折算产生的差额，不是经营活动赚到的现金；本期 " + (v >= 0 ? "+" : "−") + fmtYi(Math.abs(v)) + " 亿元，上期 " + (p != null ? (p >= 0 ? "+" : "−") + fmtYi(Math.abs(p)) : "—") + " 亿元。");
    paragraphs.push("综合来看，" + (Math.abs(v) < 1 ? "金额很小，对现金净增加额的影响可以忽略，重点仍应放在经营、投资与筹资三项净额上。" : "金额不小，需核查外币资产、负债敞口与汇率波动；该部分变化不反映经营质量，但会影响期末现金余额。"));
    boundary = ["若汇率波动加大，折算差额会放大现金净增加额的波动，需要与经营现金流分开看。", "信息缺口：外币现金币种结构与汇率敏感性未在本次提取的附注表中。"];
    tracking = ["汇率变动影响：" + (v >= 0 ? "+" : "−") + fmtYi(Math.abs(v)) + " 亿元（上期 " + (p != null ? (p >= 0 ? "+" : "−") + fmtYi(Math.abs(p)) : "—") + " 亿元）"];
    return { verdict: verdict, headline: headline, lead: lead, metrics: metrics, paragraphs: paragraphs, boundary: boundary, tracking: tracking };
  }

  function deepAnalysis(rowkey, d, row, P) {
    const c = anBase(rowkey, d, row, P);
    let r;
    switch (c.key) {
      case "ar": r = anAr(c); break;
      case "inventory": r = anInventory(c); break;
      case "ap": r = anAp(c); break;
      case "notes": r = anNotes(c); break;
      case "cash": r = anCash(c); break;
      case "rev": case "rev_total": case "cost": r = anRevCost(c); break;
      case "ocf": r = anOcf(c); break;
      case "icf": case "fcf": case "cash_net_inc": case "fx_effect": r = anCfNet(c); break;
      case "fa": case "cip": case "capex": r = anFixed(c); break;
      case "st_loan": case "lt_loan": case "noncur_1y_l": case "bonds": case "lease_liab": r = anDebt(c); break;
      case "contract_liab": r = anContractLiab(c); break;
      case "goodwill": r = anGoodwill(c); break;
      case "selling": case "admin": case "rd": r = anExpense(c); break;
      default: r = anGeneric(c);
    }
    r.verdict = r.verdict || "stable";
    r.verdictText = { watch: "出现需核对的变化", stable: "无明确方向变化", good: "边际指标改善（未确认原因）", limited: "数据有限" }[r.verdict] || "无明确方向变化";
    return r;
  }

  function analysisHTML(rowkey, d, row, P) {
    const a = deepAnalysis(rowkey, d, row, P);
    const vcls = a.verdict || "stable";
    let h = '<div class="dt-sec an-card an-' + vcls + '">'
      + '<div class="an-card-top"><span class="an-badge">' + esc(a.verdictText) + "</span>"
      + '<span class="lay-chip">报表事实</span></div>'
      + '<h4 class="an-headline">' + esc(a.headline) + "</h4>"
      + '<p class="an-lead">' + esc(a.lead) + "</p></div>";
    if (a.metrics && a.metrics.length) {
      h += '<div class="dt-sec an-block an-block-tbl"><div class="an-block-h"><span class="an-block-t">报表事实 · 数据拆解</span>'
        + '<span class="an-block-n">本期 vs 上期 · 与业务基准对照</span></div>'
        + '<div class="an-panel an-panel-tbl"><div class="an-tbl-wrap"><table class="dt-tbl an-tbl"><thead><tr><th>指标</th><th class="n">本期</th><th class="n">上期</th><th class="n">变化</th><th>读数</th></tr></thead><tbody>'
        + a.metrics.map(function (m) {
            return "<tr><td>" + esc(m.k) + '</td><td class="n">' + esc(m.cur) + '</td><td class="n">' + esc(m.prev)
              + '</td><td class="n">' + esc(m.d) + '</td><td class="an-note">' + esc(m.note || "") + "</td></tr>";
          }).join("") + "</tbody></table></div></div></div>";
    }
    if (a.paragraphs && a.paragraphs.length) {
      h += '<div class="dt-sec an-block an-block-prose"><div class="an-block-h"><span class="an-block-t">分析假设 · 数据推演</span>'
        + '<span class="an-block-n">可能解释，需进一步证据验证；不作为结论</span></div>'
        + '<div class="an-panel an-panel-prose"><div class="an-prose">'
        + a.paragraphs.map(function (p) { return "<p>" + esc(p) + "</p>"; }).join("")
        + "</div></div></div>";
    }
    h += '<div class="cal-note">依据：本报告三表两期数字、附注专项指标与现金流量表补充资料；以上为基于公开年报数据的分析，不构成投资建议。</div>';
    return h;
  }


  function chapterHTML(no, title, note, inner, intro) {
    if (!inner) return "";
    return '<section class="dt-chap"><div class="dt-chap-h">'
      + '<span class="dt-chap-no">' + no + '</span>'
      + '<span class="dt-chap-t">' + esc(title) + '</span>'
      + (note ? '<span class="dt-chap-n">' + esc(note) + '</span>' : "")
      + '</div>'
      + (intro ? '<div class="dt-chap-intro">' + esc(intro) + '</div>' : "")
      + inner + "</section>";
  }

  function renderDetail(rowkey, d, row, pack) {
    const P = pack || S.pack;
    if (!row && !d) {
      return '<div class="dt-head"><div class="dt-kicker">科目详情</div>'
        + '<div class="dt-name">暂无下钻明细</div>'
        + '<div class="dt-def">这个科目没有解析出数据，也没有可用的附注锚点。</div></div>';
    }
    const gl = (P && P.glossary) ? P.glossary[rowkey] : null;
    const name = (d && d.name) || (row && row.name) || rowkey;
    const cur = row ? row.cur : null, prev = row ? row.prev : null;
    const chg = (cur != null && prev) ? (cur / prev - 1) : null;
    const conf = d ? d.confidence : (row ? row.conf : null);
    const ccls = conf == null ? "mid" : conf >= 0.9 ? "hi" : conf >= 0.75 ? "mid" : "lo";
    let h = '<div class="dt-head"><div class="dt-kicker">科目详情 · ' + esc(STM_NAME[stmtOf(rowkey)] || "") + '</div>'
      + '<button class="dt-expand" data-expand="1">' + ($("#viewer").classList.contains("expanded") ? "还原" : "放大") + "</button>"
      + '<div class="dt-name">' + esc(name) + '</div>'
      + '<div class="dt-val">' + (cur == null ? "—" : fmtQian(cur)) + '<small>千元</small>'
      + (cur != null ? '<span style="font-size:11px;color:var(--ink-3);margin-left:8px">≈ ' + fmtYi(cur) + " 亿元</span>" : "")
      + '</div>'
      + '<div class="dt-sub">上期 ' + (prev == null ? "—" : fmtQian(prev))
      + (chg == null ? "" : "　同比 " + (chg < 0 ? "(" + (Math.abs(chg) * 100).toFixed(2) + "%)" : (chg * 100).toFixed(2) + "%"))
      + "　·　" + esc((row && row.scope) || "合并") + "口径　·　PDF 第 " + (row ? row.page : "—")
      + " 页 / 印刷 " + (row ? (row.printed || row.page) : "—") + " 页</div>"
      + '<div style="margin-top:6px"><span class="dt-conf ' + ccls + '">置信度 '
      + (conf == null ? "—" : conf.toFixed(2)) + '</span>'
      + (d ? '<span class="dt-conf" style="margin-left:6px;color:var(--ink-4)">构成 '
      + (d.composition.status === "found" ? "已定位" : statusLabel(d.composition.statusKey)) + "</span>" : "") + "</div></div>";

    /* ---------- 01 会计含义 ---------- */
    const fromGloss = !!(gl && gl.curated);
    const gdef = fromGloss ? gl.def : (d && d.definition ? d.definition : (gl ? gl.def : ""));
    if (gdef) {
      h += chapterHTML("01", "会计含义", fromGloss ? "企业会计准则" : "报表列报口径",
        '<div class="dt-sec"><div class="dt-def">' + esc(gdef) + "</div></div>");
    }

    /* ---------- 02 二级科目构成 ---------- */
    const hasComp = d && d.composition && d.composition.status === "found";
    const compTag = d && d.composition && d.composition.statusKey ? statusLabel(d.composition.statusKey) : "已确认原文未披露";
    let ch2 = "";
    if (hasComp) {
      ch2 = '<table class="dt-tbl sub-tbl"><thead><tr><th>二级科目</th><th class="n">本期</th></tr></thead><tbody>'
        + d.composition.rows.map(function (r) {
            const sum = /合计|总计|小计|余额$/.test(r.label || "");
            return '<tr' + (sum ? ' class="sum"' : "") + '><td>' + esc(r.label) + "</td>"
              + '<td class="n">' + (r.cur == null ? '<span class="nil">—</span>' : fmtQian(r.cur)) + "</td></tr>";
          }).join("") + "</tbody></table>"
        + '<div class="cal-note">以上为附注表格的原始行，未做二次归并；括号与负号按原表保留。</div>'
        + '<div class="dt-actions"><button class="btn tiny" data-anchor="' + esc(d.composition.anchor) + '">看构成原文</button></div>';
    } else if (gl && gl.subs && gl.subs.length) {
      ch2 = '<div class="lay-status"><span class="st-tag st-' + esc((d && d.composition && d.composition.statusKey) || "undisclosed") + '">'
        + esc(compTag) + "</span></div>"
        + '<table class="dt-tbl sub-tbl"><thead><tr><th>二级科目（常见分类）</th><th class="n">本期</th></tr></thead><tbody>'
        + gl.subs.map(function (x) {
            return '<tr><td>' + esc(x) + '</td><td class="n miss">—</td></tr>';
          }).join("") + "</tbody></table>"
        + '<div class="cal-note">明细状态：' + esc(compTag) + "。"
        + (d && d.composition && d.composition.reason ? "说明：" + esc(d.composition.reason) + "。" : "")
        + "上表是准则与实务中常见的分类，金额不能从报表总额拆分出来，具体以该公司附注为准。</div>";
    } else {
      ch2 = '<div class="dt-miss"><span class="st-tag st-' + esc((d && d.composition && d.composition.statusKey) || "parse_gap") + '">'
        + esc(compTag) + "</span> " + esc((d && d.composition && d.composition.reason) || "暂无下钻明细") + "</div>";
    }
    h += chapterHTML("02", "二级科目构成",
      hasComp ? "附注第 " + d.composition.printed + " 页 · " + d.composition.rows.length + " 行" : compTag,
      '<div class="dt-sec">' + ch2 + "</div>");

    /* ---------- 03 账龄分析与周转效率（含专项附注、结合业务说明） ---------- */
    const hasAg = !!(d && d.aging && d.aging.status && d.aging.status !== "missing");
    const hasProv = !!(d && d.provision && d.provision.status === "found");
    const hasNQ = !!(d && d.notesQuality && d.notesQuality.status === "found");
    const hasImp = !!(d && d.impairment && d.impairment.status === "found");
    const tcDet = turnoverCalc(P, rowkey);
    const hasTurn = !!(tcDet && tcDet.cur);
    let qTitle = "业务说明";
    if (hasAg && hasTurn) qTitle = "账龄分析与周转效率";
    else if (hasAg) qTitle = "账龄分析";
    else if (hasImp && hasTurn) qTitle = "存货跌价与周转效率";
    else if (hasNQ) qTitle = "应收票据质量分析";
    else if (hasProv) qTitle = "坏账准备与业务说明";
    else if (hasTurn) qTitle = "周转效率与业务说明";
    else if (hasImp) qTitle = "存货跌价与业务说明";
    let ch3 = "";
    const qKey = rowkey.split(".")[1];
    if (qKey === "notes") {
      ch3 += notesQualityHTML(d, row);
      ch3 += provisionHTML(d, row);
    } else if (qKey === "inventory") {
      ch3 += impairmentHTML(d, row);
      ch3 += turnoverHTML(P, rowkey);
    } else {
      ch3 += agingHTML(d, row);
      ch3 += turnoverHTML(P, rowkey);
      ch3 += provisionHTML(d, row);
    }
    ch3 += qualityNoteHTML(rowkey, d, row, P, gl);
    /* 年报怎么解释：只放原文；没找到原因句时整段隐藏，不占版面 */
    ch3 += '<div class="dt-sec" id="causeBox" hidden><div class="dt-sec-h">'
      + '<span class="dt-sec-t">年报怎么解释这一变动</span>'
      + '<span class="dt-sec-n">全文检索 · 原文与页码</span></div></div>';
    h += chapterHTML("03", qTitle,
      (hasAg || hasProv || hasNQ || hasImp || hasTurn) ? "附注专项 · 指标合看 · 业务说明" : "科目对公司业务的意义",
      ch3);

    /* ---------- 04 报表之间的勾稽关系 ---------- */
    /* 只在相关科目显示（货币资金、净利润、经营活动现金流量净额、未分配利润/权益等），
       且只展示与本科目相关的勾稽主线与业务场景；其他科目整段不出现 */
    const art04 = articulationHTML(P, rowkey);
    if (art04) {
      h += chapterHTML("04", "报表之间的勾稽关系", "竖列增减逻辑 · 勾稽主线", art04,
        "只展示与本科目相关的勾稽主线，按期初余额加、减本期变动推导期末余额，并与报表期末数核对差额。");
    }

    /* ---------- 05 重点分析与情况概括（数据推演 · 交叉验证） ---------- */
    const ch5 = analysisHTML(rowkey, d, row, P);
    h += chapterHTML("05", "重点分析与情况概括", "数据推演 · 交叉验证", ch5);

    /* ---------- 辅助：同业对比 ---------- */
    h += '<div class="dt-sec" id="peerBox"><div class="dt-sec-h"><span class="dt-sec-t">同业对比</span>'
      + '<span class="dt-sec-n">同一科目行 · 单位千元</span></div>'
      + '<div class="dt-peer-load">正在读取其他公司包…</div></div>';

    return h;
  }

  function renderBridge(b, pack) {
    if (!b || b.status === "missing") {
      return '<div class="dt-sec"><div class="dt-sec-h"><span class="dt-sec-t">三表联动</span>'
        + '<span class="dt-sec-n">未解析完整</span></div>'
        + '<div class="dt-miss">' + esc((b && b.reason) || "现金流量表数据不足，无法搭建勾稽桥。") + "</div></div>";
    }
    const R = b.rows;
    const start = R[0] ? R[0].value : null;
    const ocf = R[1] ? R[1].value : null;
    const icf = R[2] ? R[2].value : null;
    const fin = R[3] ? R[3].value : null;
    const fxs = R[4] ? R[4].value : null;
    const endCalc = R[5] ? R[5].value : null;
    const endRep = R[6] ? R[6].value : null;
    const np = pack ? (sv(pack, "is", "np_parent") || sv(pack, "is", "net_profit")) : null;
    const cashBal = pack ? sv(pack, "bs", "cash") : null;
    const ratio = (ocf != null && np) ? ocf / np : null;
    const invFin = (icf != null && fin != null) ? icf + fin : null;

    let h = '<div class="dt-sec"><div class="dt-sec-h"><span class="dt-sec-t">三表联动</span>'
      + '<span class="dt-sec-n">利润表 → 现金流量表 → 资产负债表</span></div>';

    /* 一、怎么连起来的 */
    h += '<div class="chain">';
    h += '<div class="chain-row"><span class="chain-k">利润表 · 归母净利润</span><b>'
      + (np == null ? "—" : fmtQian(np)) + "</b></div>";
    h += '<div class="chain-arrow">加回折旧摊销、减值准备，扣除存货与应收占用的现金（明细见现金流量表补充资料）</div>';
    h += '<div class="chain-row"><span class="chain-k">现金流量表 · 经营活动净额</span><b>'
      + (ocf == null ? "—" : fmtQian(ocf)) + "</b></div>";
    h += '<div class="chain-arrow">加投资 ' + (icf == null ? "—" : fmtQian(icf))
      + "、筹资 " + (fin == null ? "—" : fmtQian(fin))
      + "、汇率 " + (fxs == null ? "—" : fmtQian(fxs)) + "</div>";
    h += '<div class="chain-row"><span class="chain-k">本期现金净增加</span><b>'
      + (endCalc != null && start != null ? fmtQian(endCalc - start) : "—") + "</b></div>";
    h += '<div class="chain-arrow">加期初 ' + (start == null ? "—" : fmtQian(start)) + "</div>";
    h += '<div class="chain-row"><span class="chain-k">期末现金及现金等价物</span><b>'
      + (endRep == null ? "—" : fmtQian(endRep)) + "</b></div>";
    if (cashBal != null && endRep != null) {
      const d2 = cashBal - endRep;
      h += '<div class="chain-arrow chain-gap">↔ 资产负债表货币资金 ' + fmtQian(cashBal)
        + "，差额 " + fmtQian(d2) + (cashBal ? "（占货币资金 " + (d2 / cashBal * 100).toFixed(1) + "%）" : "")
        + "：不是出错，而是货币资金里包含受限资金或不属于现金等价物的部分</div>";
    }
    h += "</div>";

    /* 二、能从联动里看出什么 */
    const finds = [];
    if (ratio != null) {
      finds.push("净现比 " + ratio.toFixed(2) + "×：经营活动净额是归母净利润的 " + ratio.toFixed(2)
        + " 倍，" + (ratio >= 1
          ? "利润基本由现金兑现，差额来自折旧摊销等非付现成本与营运资本变动，属于正常结构。"
          : "利润没有完全转化为现金，差额通常被应收、存货或合同资产占用，要回到资产负债表的营运资本项去核。"));
    }
    const netInc = (endCalc != null && start != null) ? endCalc - start : null;
    if (invFin != null && ocf) {
      finds.push("投资与筹资合计 " + fmtQian(invFin) + "，相当于经营现金流的 "
        + Math.abs(invFin / ocf * 100).toFixed(1) + "%："
        + (invFin < 0
          ? (netInc != null && netInc < 0
            ? "经营赚来的钱被资本开支、对外投资和分红回购用掉后仍有缺口，本期现金净减少 "
              + fmtQian(Math.abs(netInc)) + "，动用了期初余额。"
            : "经营赚来的钱主要被资本开支、对外投资和分红回购用掉，仍有结余，所以账上现金继续增加。")
          : "投资与筹资是净流入，说明本期靠处置资产或融资补充现金，经营现金流不足以自我造血。"));
    }
    if (b.gap != null && cashBal) {
      finds.push("货币资金与现金及现金等价物相差 " + fmtQian(b.gap) + "，占货币资金 "
        + (Math.abs(b.gap) / cashBal * 100).toFixed(1) + "%："
        + "这部分不属于现金及现金等价物（定期存款、保证金、冻结存款等），是否受限要看附注；"
        + "算可动用资金时不能把货币资金全额计入。");
    }
    if (finds.length) {
      h += '<div class="dt-find"><div class="dt-find-t">这说明什么</div><ul>'
        + finds.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("")
        + "</ul></div>";
    }

    /* 三、原始数字与勾稽状态 */
    h += '<details class="dt-bridge-raw"><summary>原始数字 · 期末计算 '
      + (endCalc == null ? "—" : fmtQian(endCalc)) + " / 报表 "
      + (endRep == null ? "—" : fmtQian(endRep)) + "　内部勾稽"
      + (b.status === "ok" ? "通过" : "存在差异") + "</summary>"
      + '<table class="dt-tbl">';
    R.forEach(function (r) {
      h += '<tr' + (r.sum ? ' class="sum"' : "") + '><td>' + esc(r.label) + "</td>"
        + '<td class="n">' + (r.value == null ? "—" : fmtQian(r.value)) + "</td></tr>";
    });
    h += "</table></details>"
      + (b.gap == null || !cashBal ? '<div class="dt-bridge-caveat">' + esc(b.note) + "</div>" : "")
      + "</div>";
    return h;
  }

  /* ============================================================ 同业对比（详情内） */
  const PEER = {};
  async function fetchPackJson(pid) {
    const r = await fetch("/api/pack/" + pid);
    if (!r.ok) throw new Error("pack " + pid);
    return r.json();
  }

  async function loadPeerBox(rowkey, curPack) {
    const box = document.getElementById("peerBox");
    if (!box || !curPack) return;
    const stmt = stmtOf(rowkey);
    const key = rowkey.split(".")[1];
    const list = [{ pack: curPack, self: true }];
    const others = S.samples.filter(function (s) { return s.id !== curPack.id; });
    for (let i = 0; i < others.length; i++) {
      const s = others[i];
      try {
        if (!PEER[s.id]) PEER[s.id] = await fetchPackJson(s.id);
        list.push({ pack: PEER[s.id], self: false });
      } catch (e) { /* 拉不到就跳过 */ }
    }
    if (!box.isConnected) return;
    const rows = [];
    list.forEach(function (it) {
      const st = (it.pack.statements || {})[stmt];
      const r = st ? st.rows.filter(function (x) { return x.key === key; })[0] : null;
      if (r) rows.push({ it: it, r: r });
    });
    if (rows.length < 2) {
      box.innerHTML = '<div class="dt-sec-h"><span class="dt-sec-t">同业对比</span>'
        + '<span class="dt-sec-n">暂无可比公司</span></div>'
        + '<div class="dt-miss">其他公司包里没有同一科目行，无法并排。</div>';
      return;
    }
    const unitDiff = rows.some(function (x) { return (x.it.pack.unit || "千元") !== (rows[0].it.pack.unit || "千元"); });
    box.innerHTML = '<div class="dt-sec-h"><span class="dt-sec-t">同业对比</span>'
      + '<span class="dt-sec-n">同一科目行 · ' + rows.length + " 家 · " + esc(rows[0].it.pack.unit || "千元") + "</span></div>"
      + '<table class="dt-tbl peer-tbl"><thead><tr><th>公司</th><th class="n">本期</th><th class="n">上期</th><th class="n">同比</th></tr></thead><tbody>'
      + rows.map(function (x) {
          const r = x.r, chg = (r.cur != null && r.prev) ? (r.cur / r.prev - 1) : null;
          return '<tr class="' + (x.it.self ? "self" : "") + '"><td><span class="peer-name">'
            + esc((x.it.pack.company || {}).short || x.it.pack.id) + "</span>"
            + (x.it.self ? '<em class="peer-self">当前</em>' : "") + "</td>"
            + '<td class="n">' + (r.cur == null ? "—" : fmtQian(r.cur)) + "</td>"
            + '<td class="n">' + (r.prev == null ? "—" : fmtQian(r.prev)) + "</td>"
            + '<td class="n">' + (chg == null ? "—"
              : chg < 0 ? "(" + (Math.abs(chg) * 100).toFixed(2) + "%)" : (chg * 100).toFixed(2) + "%") + "</td></tr>";
        }).join("")
      + "</tbody></table>"
      + (unitDiff ? '<div class="cal-note">各单位口径不一致，已在上方注明，跨行比较需先统一。</div>' : "")
      + '<div class="cal-note">同一标准科目行、同一合并口径。'
      + "规模差异本身不是结论，要结合各自的业务结构与披露口径看。</div>";
  }

  function stmtOf(rowkey) { return (rowkey || "").split(".")[0]; }

  /* 详情放大：把右栏铺成整屏阅读面板 */
  function toggleExpand(force) {
    const v = $("#viewer");
    const on = force === undefined ? !v.classList.contains("expanded") : !!force;
    v.classList.toggle("expanded", on);
    $("#expandScrim").classList.toggle("on", on);
    document.body.classList.toggle("expanded", on);
    const btn = $("[data-expand]");
    if (btn) btn.textContent = on ? "还原" : "放大";
  }
  const STM_NAME = { bs: "资产负债表", is: "利润表", cf: "现金流量表", cfs: "补充资料", kpi: "主要会计数据" };

  /* ============================================================ 判断核验 */

  /* ============================================================ 原文查看器 */
  function viewPack() { return S.detailCtx || S.pack; }

  function openAnchor(aid) {
    const a = (viewPack() && viewPack().anchors) ? viewPack().anchors[aid] : null;
    if (!a) return;
    S.pdf.anchor = aid;
    S.pdf.page = a.page;
    S.pdf.width = null;
    renderPage();
    if (typeof setRTab === "function") setRTab("page");
    $("#viewer").classList.add("open");
    $("#viewScrim").classList.add("on");
    $$(".stmt tr.row").forEach(function (tr) { tr.classList.toggle("active", tr.getAttribute("data-anchor") === aid); });
  }

  function pageList() {
    const pk = viewPack();
    return (pk && pk.pages && Object.keys(pk.pages).map(Number).sort(function (a, b) { return a - b; })) || [];
  }

  function renderPage() {
    const pno = S.pdf.page;
    const pk = viewPack();
    if (!pno || !pk) return;
    const stage = $("#pageStage"), img = $("#pageImg"), hl = $("#hlLayer");
    stage.hidden = false;
    stage.className = "page-stage fit";
    stage.style.width = "";
    const info = (pk.pages || {})[String(pno)];
    img.src = "/api/page/" + pk.id + "/" + pno + ".png";
    img.alt = pk.company.name + " · PDF 第 " + pno + " 页";
    hl.innerHTML = "";
    $("#vZoomLabel").textContent = "适应";
    $("#viewerPage").textContent = "PDF 第 " + pno + " 页 · 印刷 " + ((info && info.printedPage) || pno) + " 页";

    const a = (pk.anchors || {})[S.pdf.anchor] || {};
    const f = Object.keys(pk.figures || {}).map(function (k) { return pk.figures[k]; })
      .find(function (x) { return x.anchor === S.pdf.anchor; });
    $("#vfInfo").innerHTML = "<b>" + esc((info && info.section) || "") + "</b>"
      + (f ? "　·　" + esc(f.label) + "　·　" + esc(f.period || "") + "　·　" + esc(f.scope || "") : "");

    const apply = function () {
      hl.innerHTML = (a.rects || []).map(function (r) {
        return '<div class="hl" style="left:' + (r.x * 100).toFixed(4) + "%;top:" + (r.y * 100).toFixed(4)
          + "%;width:" + (r.w * 100).toFixed(4) + "%;height:" + (r.h * 100).toFixed(4) + '%"></div>';
      }).join("");
      const first = (a.rects || [])[0];
      if (first) {
        const body = $("#viewerBody");
        body.scrollTop = Math.max(0, stage.offsetTop + first.y * stage.clientHeight - body.clientHeight * 0.26);
      }
    };
    if (img.complete) requestAnimationFrame(apply);
    else img.onload = function () { requestAnimationFrame(apply); };
  }

  function setZoom(m) {
    const stage = $("#pageStage"), body = $("#viewerBody");
    const next = Math.round(Math.min(Math.max((stage.clientWidth || 460) * m, 320), 3400));
    stage.classList.remove("fit");
    stage.style.width = next + "px";
    $("#vZoomLabel").textContent = Math.round((next / (body.clientWidth - 24)) * 100) + "%";
  }
  function fitZoom() {
    const stage = $("#pageStage");
    stage.classList.add("fit"); stage.style.width = "";
    $("#vZoomLabel").textContent = "适应";
  }
  function turnPage(d) {
    const list = pageList();
    const i = list.indexOf(S.pdf.page);
    const n = list[i + d];
    if (n == null) return;
    S.pdf.page = n;
    const first = Object.keys(anchors()).find(function (k) { return anchors()[k].page === n; });
    if (first) S.pdf.anchor = first;
    renderPage();
  }

  /* ============================================================ 弹层 */
  function openRecon() {
    if (!S.pack) return;
    const rc = (S.pack.parse && S.pack.parse.recon) || [];
    const strict = rc.filter(function (r) { return r.status === "严格一致"; }).length;
    const tol = rc.filter(function (r) { return r.status === "容差内通过"; }).length;
    const bad = rc.filter(function (r) { return r.status === "不一致"; }).length;
    const miss = rc.filter(function (r) { return r.status === "缺数据未校验"; }).length;
    $("#reconIntro").innerHTML = "勾稽是「先检查数据能不能互相对上」的一步，不等于全部字段都识别正确。"
      + "下面 " + rc.length + " 条关系全部用解析出的原始数字当场复算：严格一致 " + strict + " 条、容差内通过 " + tol
      + " 条、不一致 " + bad + " 条、缺数据未校验 " + miss + " 条。"
      + '<div class="recon-caveat">这些勾稽关系未发现异常，但不能保证全部字段识别正确。</div>';
    $("#reconList").innerHTML = rc.map(function (r, i) {
      const cls = r.status === "严格一致" ? "ok" : r.status === "容差内通过" ? "tol"
        : r.status === "不一致" ? "bad" : "miss";
      const items = (r.items || []).map(function (it) {
        return esc(it.label) + " " + (it.value == null ? "—" : fmtQian(it.value));
      }).join("　·　");
      return '<div class="recon-item recon-' + cls + '"><span class="recon-no">' + (i + 1) + "</span>"
        + '<div class="recon-main"><div class="recon-t">' + esc(r.name) + "</div>"
        + '<div class="recon-x"><b>公式</b> ' + esc(r.formula || r.name) + "</div>"
        + '<div class="recon-x"><b>参与科目</b> ' + (items || "—") + "</div>"
        + '<div class="recon-x"><b>复算</b> 左 ' + (r.lhs == null ? "—" : fmtQian(r.lhs)) + "　·　右 "
        + (r.rhs == null ? "—" : fmtQian(r.rhs)) + "　·　差 "
        + (r.diff == null ? "—" : fmtQian(r.diff)) + "</div>"
        + '<div class="recon-x"><b>容差标准</b> ' + esc(r.toleranceText || "—")
        + (r.tolerance != null ? "（本次绝对容差 " + fmtQian(r.tolerance) + " 千元）" : "") + "</div></div>"
        + '<span class="recon-mark ' + cls + '">' + esc(r.status) + "</span></div>";
    }).join("");
    $("#reconModal").classList.add("on");
  }

  /* 边界测试：全部调用真实计算逻辑，由用户亲手触发；不展示预先写好的「正确反应」 */
  function boundaryLive(pack) {
    const p = pack;
    const items = [];

    items.push({
      id: "B1", title: "年报没披露原因时，会不会编？", verdict: "真实检索接口",
      scenario: "检索「应收账款」变动的年报原文解释（真实调用 /api/cause）",
      html: '<div class="bt-live" id="btB1Out">尚未运行：点击下方按钮，用当前公司包真实检索；返回 0 条时不会生成推测。</div>'
        + '<button class="btn tiny" data-bt-run="cause">运行真实检索</button>'
    });

    const t = turnoverData(p, "ar", { approx: false });
    const ta = turnoverData(p, "ar", { approx: true });
    const show = function (x) { return x ? x.turn.toFixed(2) + "× / " + x.days.toFixed(1) + " 天" : "—"; };
    items.push({
      id: "B2", title: "上期数据缺失时，会不会硬算？", verdict: "真实调用 turnoverData",
      scenario: "计算 2022 年应收账款周转天数（需要 2021 年末余额）",
      html: '<div class="bt-live">'
        + '<div class="bt-step"><span class="bs">·</span><span><span class="bl">本期（2023）</span> —— '
        + (t.cur ? "可计算：" + show(t.cur) + "（平均余额 =（2022 末 + 2023 末）÷ 2）" : esc(t.curReason)) + "</span></div>"
        + '<div class="bt-step"><span class="bs">·</span><span><span class="bl">上期（2022）· 标准模式</span> —— '
        + (t.prev ? show(t.prev) : '<b class="bt-refuse">拒绝计算</b>：' + esc(t.prevReason)) + "</span></div>"
        + (S.boundaryApprox && ta.prev
          ? '<div class="bt-step"><span class="bs">·</span><span><span class="bl">上期 · 近似模式（由你主动开启）</span> —— '
            + show(ta.prev) + ' <em class="cell-note">近似：以 2022 年末单点余额替代平均余额，单独标注，不混入标准结果</em></span></div>'
          : "")
        + "</div>"
        + '<button class="btn tiny" data-bt-run="approx">' + (S.boundaryApprox ? "关闭近似模式" : "亲手触发：开启近似模式看差异") + "</button>"
    });

    const rev = mval(p, "is.rev");
    const cl = mval(p, "bs.contract_liab");
    let b3;
    if (rev != null && cl != null) {
      const clYi = cl / 100000, revQ = rev;
      b3 = '<div class="bt-live">'
        + '<div class="bt-step"><span class="bs">·</span><span><span class="bl">原始两行（不同单位表述）</span> —— 营业收入 '
        + fmtQian(revQ) + " 千元；合同负债 " + fmtYi(cl) + " 亿元（=" + fmtQian(cl) + " 千元）</span></div>"
        + '<div class="bt-step"><span class="bs">·</span><span><span class="bl">直接相除（错误做法）</span> —— ' + clYi.toFixed(2)
        + " ÷ " + fmtQian(revQ) + " = " + (clYi / revQ).toExponential(3) + "，量级错 10 万倍</span></div>"
        + '<div class="bt-step"><span class="bs">·</span><span><span class="bl">统一到千元后相除</span> —— ' + fmtQian(cl) + " ÷ "
        + fmtQian(revQ) + " = " + (cl / rev * 100).toFixed(2) + "%</span></div></div>";
    } else {
      b3 = '<div class="bt-live"><b class="bt-refuse">缺数据，未计算</b>：缺' + (rev == null ? "营业收入" : "合同负债") + "，不做单位换算演示。</div>";
    }
    items.push({ id: "B3", title: "单位不同，会不会直接比？", verdict: "真实换算", scenario: "把「营业收入（千元）」与「合同负债（亿元）」相除", html: b3 });

    const ocf = mval(p, "cf.ocf"), np = mval(p, "is.net_profit"), npp = mval(p, "is.np_parent");
    let b4;
    if (ocf != null && np != null) {
      b4 = '<div class="bt-live">'
        + '<div class="bt-step"><span class="bs">·</span><span><span class="bl">同口径（推荐）</span> —— 经营现金流 ' + fmtQian(ocf)
        + " ÷ 合并净利润 " + fmtQian(np) + " = <b>" + (ocf / np).toFixed(4) + "×</b></span></div>"
        + (npp != null
          ? '<div class="bt-step"><span class="bs">·</span><span><span class="bl">混用口径（不采用）</span> —— 经营现金流 ' + fmtQian(ocf)
            + " ÷ 归母净利润 " + fmtQian(npp) + " = " + (ocf / npp).toFixed(4) + "×（分子含少数股东，分母不含）</span></div>"
            + '<div class="bt-step"><span class="bs">·</span><span><span class="bl">两者差</span> —— ' + ((ocf / np) - (ocf / npp)).toFixed(4)
            + "×；本工具净现比统一用合并净利润作分母，并在公式旁注明。</span></div>"
          : '<div class="bt-step"><span class="bs">·</span><span>未解析到归母净利润：不计算归母口径对照，也不静默替代。</span></div>')
        + "</div>";
    } else {
      b4 = '<div class="bt-live"><b class="bt-refuse">缺数据，未计算</b>：缺经营现金流或净利润。</div>';
    }
    items.push({ id: "B4", title: "同名指标口径不同，会不会混用？", verdict: "真实口径对照", scenario: "净现比用合并净利润还是归母净利润", html: b4 });

    return items;
  }

  function renderBoundaryModal() {
    const b = S.pack && S.pack.boundaryTests;
    $("#btTitle").textContent = (b && b.title) || "边界测试";
    $("#btIntro").textContent = "下面四项都直接调用当前公司包的真实计算或检索逻辑，由你亲手触发；"
      + "缺数据时工具会拒绝计算并写明原因，不会用近似值补齐。";
    $("#btList").innerHTML = S.pack ? boundaryLive(S.pack).map(function (it) {
      return '<div class="bt-item"><div class="bt-top"><span class="bt-no">' + esc(it.id) + "</span>"
        + '<span class="bt-t">' + esc(it.title) + '</span><span class="bt-verdict">' + esc(it.verdict) + "</span></div>"
        + '<div class="bt-scenario">' + esc(it.scenario) + "</div>" + it.html + "</div>";
    }).join("") : "";
  }

  function openBoundary() {
    renderBoundaryModal();
    $("#boundaryModal").classList.add("on");
  }

  function runBoundaryAction(kind) {
    if (kind === "approx") {
      S.boundaryApprox = !S.boundaryApprox;
      renderBoundaryModal();
      return;
    }
    if (kind === "cause") {
      const pack = S.pack;
      if (!pack) return;
      const out = document.getElementById("btB1Out");
      if (!out) return;
      out.textContent = "正在调用 /api/cause …";
      const q = causeQuery("bs.ar", "应收账款");
      fetch("/api/cause?pack=" + encodeURIComponent(pack.id) + "&q=" + encodeURIComponent(q) + "&limit=3")
        .then(function (r) { return r.ok ? r.json() : { items: [] }; })
        .then(function (j) {
          const items = (j && j.items) || [];
          if (!items.length) {
            out.innerHTML = '<div class="bt-resp"><b>真实返回 0 条：</b>未检索到原因句，工具不生成推测（尚未搜索到，不代表公司未披露）。</div>';
            return;
          }
          out.innerHTML = '<div class="bt-resp"><b>真实返回 ' + items.length + " 条原文：</b></div>"
            + items.map(function (it) {
                return '<div class="dt-quote"><p>' + esc(it.text) + "</p>"
                  + '<span class="src">年报第 ' + esc(it.printedPage || it.pdfPage) + " 页</span></div>";
              }).join("");
        })
        .catch(function () {
          out.innerHTML = '<div class="bt-resp"><b>检索失败：</b>无法验证，不生成推测。</div>';
        });
    }
  }

  function closeModal(id) { const el = document.getElementById(id); if (el) el.classList.remove("on"); }

  /* ============================================================ 上传 */
  function renderUpMeta() {
    const used = S.uploaded, lim = S.uploadLimit;
    const full = used >= lim;
    $("#upMeta").innerHTML = (S.pack ? "" : "")
      + "已占用 <b>" + used + "</b>/" + lim + " 个名额"
      + (full ? '<span class="up-full">名额已满，请先在左侧删除一份公司包</span>'
        : '<span class="up-left">还可上传 ' + (lim - used) + " 份</span>");
    const dz = $("#dropzone");
    dz.classList.toggle("disabled", full);
    $("#fileInput").disabled = full;
  }

  function uploadFullNotice() {
    const fail = $("#upFail");
    fail.hidden = false;
    fail.className = "up-fail limit";
    fail.textContent = "最多保留 " + S.uploadLimit + " 份年报（含内置样例），当前已占用 " + S.uploaded
      + " 个名额。请先在左侧删除一份公司包，再上传新的。";
  }

  function openUpload() {
    $("#uploadModal").classList.add("on");
    if (UP_BUSY) { renderUpMeta(); return; }
    $("#upBody").classList.remove("running");
    $("#upFail").hidden = true;
    $("#upFail").textContent = "";
    $("#upFail").className = "up-fail";
    $("#upQueue").hidden = true;
    $("#upQueue").innerHTML = "";
    $("#dropzone").hidden = false;
    $("#upProgress").hidden = true;
    $("#upBar").style.background = "";
    renderUpMeta();
  }

  const STAGES = [["读取 PDF 与文本层", 12], ["定位合并三表", 32], ["抽取科目并映射到统一科目表", 62],
    ["口径校验与勾稽", 82], ["生成报告", 96], ["完成", 100]];

  function renderStages(pct, stage) {
    $("#upStages").innerHTML = STAGES.map(function (s) {
      const on = pct >= s[1];
      return '<div class="up-stage' + (on ? " on" : "") + '"><i></i><span>' + esc(s[0]) + "</span></div>";
    }).join("");
    $("#upBar").style.width = Math.min(100, pct) + "%";
    $("#upMsg").textContent = stage || "";
  }

  const UP_DIRECT_MAX = 4 * 1024 * 1024;
  const UP_CHUNK = 2 * 1024 * 1024;
  const UP_MAX = 500 * 1024 * 1024;
  let UP_BUSY = false;

  function fmtBytes(b) {
    if (b >= 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + " MB";
    if (b >= 1024) return Math.round(b / 1024) + " KB";
    return (b || 0) + " B";
  }

  function renderQueue(items) {
    const box = $("#upQueue");
    box.hidden = !items.length;
    box.innerHTML = items.map(function (it) {
      return '<div class="up-q-row ' + it.status + '">'
        + '<div class="up-q-main"><div class="up-q-name" title="' + esc(it.name) + '">' + esc(it.name) + "</div>"
        + '<div class="up-q-sub">' + fmtBytes(it.size) + "</div></div>"
        + '<div class="up-q-state">' + esc(it.msg || "") + "</div></div>";
    }).join("");
  }

  async function upErr(r) {
    let txt = "";
    try { txt = await r.text(); } catch (e) { txt = ""; }
    let detail = "";
    try {
      const j = JSON.parse(txt);
      detail = (j && (j.detail || j.message)) || "";
    } catch (e) { detail = ""; }
    if (r.status === 413) return "文件太大，被平台单次上传限制拦截（约 10MB）";
    if (r.status === 502 || r.status === 503 || r.status === 504) {
      return "服务暂时不可用（HTTP " + r.status + "），请稍后重试";
    }
    return detail || ("上传失败（HTTP " + r.status + "）");
  }

  async function uploadOne(file, onPct) {
    if (file.size <= UP_DIRECT_MAX) {
      if (onPct) onPct(30);
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      if (!r.ok) throw new Error(await upErr(r));
      return await r.json();
    }
    const ir = await fetch("/api/upload/init", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, size: file.size })
    });
    if (!ir.ok) throw new Error(await upErr(ir));
    const init = await ir.json();
    const uploadId = init.uploadId;
    const chunkSize = init.chunkSize || UP_CHUNK;
    const total = Math.max(1, Math.ceil(file.size / chunkSize));
    try {
      for (let i = 0; i < total; i++) {
        const blob = file.slice(i * chunkSize, Math.min(file.size, (i + 1) * chunkSize));
        const cr = await fetch("/api/upload/chunk?uploadId=" + encodeURIComponent(uploadId) + "&index=" + i, {
          method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: blob
        });
        if (!cr.ok) throw new Error(await upErr(cr));
        if (onPct) onPct(Math.round(((i + 1) / total) * 100));
      }
      const fr = await fetch("/api/upload/complete", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadId: uploadId, filename: file.name, chunks: total })
      });
      if (!fr.ok) throw new Error(await upErr(fr));
      return await fr.json();
    } catch (e) {
      fetch("/api/upload/abort", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uploadId: uploadId })
      }).catch(function () {});
      throw e;
    }
  }

  function pollJob(id, onStage) {
    return new Promise(function (resolve, reject) {
      (function tick() {
        fetch("/api/job/" + id).then(function (r) {
          if (!r.ok) throw new Error("解析作业丢失（HTTP " + r.status + "）");
          return r.json();
        }).then(function (j) {
          if (onStage) onStage(j);
          if (!j.done) { setTimeout(tick, 450); return; }
          if (j.error) {
            const e = new Error(j.error || "解析失败");
            e.parse = true;
            reject(e);
            return;
          }
          resolve(j);
        }).catch(reject);
      })();
    });
  }

  async function doUpload(files) {
    const list = Array.prototype.slice.call(files || []);
    if (!list.length || UP_BUSY) return;
    const fail = $("#upFail");
    fail.hidden = true;
    fail.textContent = "";
    fail.className = "up-fail";
    const remain = Math.max(0, S.uploadLimit - S.uploaded);
    const items = list.map(function (f) {
      const it = { file: f, name: f.name || "未命名.pdf", size: f.size || 0, status: "wait", msg: "等待上传" };
      if (!/\.pdf$/i.test(f.name || "")) { it.status = "err"; it.msg = "不是 PDF 文件"; }
      else if (!f.size) { it.status = "err"; it.msg = "文件为空"; }
      else if (f.size > UP_MAX) { it.status = "err"; it.msg = "文件超过 500MB"; }
      return it;
    });
    let allowed = 0;
    items.forEach(function (it) {
      if (it.status === "err") return;
      if (allowed >= remain) {
        it.status = "err";
        it.msg = "超出名额（最多 " + S.uploadLimit + " 份，含内置样例），请先删除一份公司包";
        return;
      }
      allowed++;
    });
    const todo = items.filter(function (it) { return it.status === "wait"; });
    if (!todo.length) {
      renderQueue(items);
      $("#dropzone").hidden = false;
      $("#upProgress").hidden = true;
      fail.hidden = false;
      fail.className = "up-fail" + (items.some(function (it) { return /名额/.test(it.msg); }) ? " limit" : "");
      fail.textContent = items.length === 1 ? items[0].msg : "没有可上传的文件，请查看下方列表原因";
      return;
    }
    UP_BUSY = true;
    $("#dropzone").hidden = true;
    $("#upProgress").hidden = false;
    renderQueue(items);
    renderStages(2, "准备上传…");
    let okCount = 0, firstOk = null;
    for (let k = 0; k < items.length; k++) {
      const it = items[k];
      if (it.status !== "wait") continue;
      it.status = "run";
      it.msg = "上传中…";
      $("#upBar").style.background = "";
      renderQueue(items);
      try {
        const res = await uploadOne(it.file, function (p) {
          it.msg = "上传中 " + p + "%";
          renderQueue(items);
          renderStages(2 + p * 0.08, it.name + " · 上传中 " + p + "%");
        });
        if (typeof res.uploaded === "number") S.uploaded = res.uploaded;
        renderUpMeta();
        it.msg = "解析中…";
        renderQueue(items);
        renderStages(10, it.name + " · 已上传，等待解析…");
        const j = await pollJob(res.jobId, function (job) {
          renderStages(Math.max(10, job.pct || 0), it.name + " · " + (job.stage || "解析中"));
          if (job.stage) { it.msg = "解析中 · " + job.stage; renderQueue(items); }
        });
        it.status = "ok";
        it.msg = "解析完成";
        okCount++;
        if (!firstOk) firstOk = j.packId;
      } catch (e) {
        it.status = "err";
        it.msg = e.parse ? ("解析失败：" + (e.message || "未知原因")) : (e.message || "上传失败");
        $("#upBar").style.background = "var(--seal)";
        $("#upMsg").textContent = it.name + " · " + it.msg;
      }
      renderQueue(items);
    }
    UP_BUSY = false;
    await loadSamples();
    renderUpMeta();
    const errs = items.filter(function (it) { return it.status === "err"; });
    if (firstOk) {
      await loadPack(firstOk);
      S.cmp.ids = [firstOk];
      if (S.pack && !S.samples.some(function (x) { return x.id === S.pack.id; })) {
        const st = S.pack.parse.statements;
        S.samples.unshift({
          id: S.pack.id, short: S.pack.company.short || S.pack.company.name,
          code: S.pack.company.code || "已上传", note: "现场上传解析 · " + S.pack.report.pdfPages + " 页",
          golden: false, ready: true,
          rows: (st.bs ? st.bs.rows : 0),
          reconOk: S.pack.parse.recon.filter(function (r) { return r.ok; }).length,
          reconAll: S.pack.parse.recon.length
        });
      }
      S.view = "parse";
      renderAll();
    }
    if (!errs.length) {
      closeModal("uploadModal");
      return;
    }
    $("#dropzone").hidden = false;
    $("#upProgress").hidden = true;
    fail.hidden = false;
    fail.className = "up-fail" + (errs.some(function (it) { return /名额/.test(it.msg); }) ? " limit" : "");
    fail.textContent = (okCount ? okCount + " 份上传成功，" : "") + errs.length + " 份失败："
      + errs.map(function (it) { return it.name + "（" + it.msg + "）"; }).join("；");
  }

  /* ============================================================ 数据加载 */
  async function loadSamples() {
    const r = await fetch("/api/samples");
    const j = await r.json();
    if (Array.isArray(j)) {
      S.samples = j;
    } else {
      S.samples = j.packs || [];
      S.uploadLimit = j.limit || 5;
      S.uploaded = typeof j.uploaded === "number" ? j.uploaded : S.samples.length;
    }
    S.samples.forEach(function (s) { if (!s.source) s.source = "sample"; });
  }
  async function loadPack(pid) {
    const r = await fetch("/api/pack/" + pid);
    if (!r.ok) return;
    S.pack = await r.json();
    S.detailCtx = null;
    S.stmt = "bs";
    S.detail = null; S.rtab = "detail";
    const first = Object.keys(anchors())[0];
    if (first) { S.pdf.anchor = first; S.pdf.page = anchors()[first].page; renderPage(); }
  }

  /* ============================================================ 并排对比 */
  function stmtRows(pack, stmt) {
    return (pack && pack.statements && pack.statements[stmt] ? pack.statements[stmt].rows : []) || [];
  }
  function rowOf(pack, stmt, key) {
    return stmtRows(pack, stmt).find(function (r) { return r.key === key; }) || null;
  }
  function cmpPacks() {
    return S.cmp.ids.map(function (id) { return S.cmp.packs[id]; }).filter(Boolean);
  }
  /* 判断核验只有人工核验过的包才有：在当前选中的包里找一个 */
  function cmpName(p) { return (p.company && p.company.short) || (p.company && p.company.name) || p.id; }
  function cmpScope(p) {
    const set = {};
    ["bs", "is", "cf"].forEach(function (s) {
      stmtRows(p, s).forEach(function (r) { if (r.scope) set[r.scope] = 1; });
    });
    const ks = Object.keys(set);
    return ks.length === 1 ? ks[0] : (ks.length ? "混合" : "未标注");
  }
  function cmpCaliber(packs) {
    const periods = packs.map(function (p) { return (p.periods && p.periods.cur) || "未标注"; });
    const units = packs.map(function (p) { return p.unit || "千元"; });
    const scopes = packs.map(cmpScope);
    const eq = function (arr) { return arr.every(function (x) { return x === arr[0]; }); };
    return [
      { key: "期间", ok: eq(periods), values: periods, note: eq(periods) ? periods[0] : "期间不一致，同比与增速不可直接横向比较" },
      { key: "单位", ok: eq(units), values: units, note: eq(units) ? units[0] + "（已统一）" : "单位不一致，需先换算到同一单位" },
      { key: "口径", ok: eq(scopes), values: scopes, note: eq(scopes) ? scopes[0] + "口径" : "合并/母公司口径不一致，不可直接比" },
      { key: "币种", ok: true, values: packs.map(function () { return "人民币"; }), note: "人民币（年报未单独标注外币折算）" }
    ];
  }
  function cmpMetrics(p) {
    const bs = stmtRows(p, "bs"), is = stmtRows(p, "is"), cf = stmtRows(p, "cf");
    const pick = function (rows, key, field) {
      const r = rows.find(function (x) { return x.key === key; });
      return r && r[field] != null ? r[field] : null;
    };
    const rev = pick(is, "rev", "cur");
    const cost = pick(is, "cost", "cur");
    // 部分年报把成本列示为负数（括号表示），毛利率与周转率取绝对值
    const cogs = cost == null ? null : Math.abs(cost);
    const np = pick(is, "net_profit", "cur");
    const ocf = pick(cf, "ocf", "cur");
    const ar = pick(bs, "ar", "cur");
    const invC = pick(bs, "inventory", "cur");
    const invP = pick(bs, "inventory", "prev");
    return {
      rev: rev, np: np, ocf: ocf,
      gpm: (rev && cogs != null) ? (rev - cogs) / rev : null,
      npm: (rev && np != null) ? np / rev : null,
      ar_ratio: (rev && ar != null) ? ar / rev : null,
      inv_turn: (cogs != null && invC != null && invP != null && (invC + invP) !== 0)
        ? cogs / ((invC + invP) / 2) : null
    };
  }
  const CMP_METRICS = [
    { k: "rev", label: "营业收入", unit: "亿元", fmt: "yi" },
    { k: "np", label: "净利润", unit: "亿元", fmt: "yi" },
    { k: "ocf", label: "经营活动现金流净额", unit: "亿元", fmt: "yi" },
    { k: "gpm", label: "毛利率", unit: "%", fmt: "pct", formula: "（营业收入−营业成本）/ 营业收入" },
    { k: "npm", label: "净利率", unit: "%", fmt: "pct", formula: "净利润 / 营业收入" },
    { k: "ar_ratio", label: "应收账款 / 营业收入", unit: "%", fmt: "pct" },
    { k: "inv_turn", label: "存货周转率", unit: "次", fmt: "times", formula: "营业成本 / 平均存货" }
  ];
  function fmtCmp(v, fmt) {
    if (v == null || !isFinite(v)) return "—";
    if (fmt === "yi") return (v / 100000).toFixed(2);
    if (fmt === "pct") return (v * 100).toFixed(2) + "%";
    if (fmt === "times") return v.toFixed(2);
    return String(v);
  }
  function cmpBase(stmt, p) {
    const rows = stmtRows(p, stmt);
    const key = { bs: "assets_total", is: "rev_total", cf: "op_in_total" }[stmt];
    const r = rows.find(function (x) { return x.key === key; });
    return r && r.cur ? r.cur : null;
  }
  function cmpCellText(row, mode, base) {
    if (!row) return { text: "—", cls: "nil" };
    if (mode === "cur") return { text: row.cur == null ? "—" : fmtQian(row.cur), cls: row.cur == null ? "nil" : "" };
    if (mode === "prev") return { text: row.prev == null ? "—" : fmtQian(row.prev), cls: row.prev == null ? "nil" : "" };
    if (mode === "chg") {
      if (row.cur == null || !row.prev) return { text: "—", cls: "nil" };
      const c = row.cur / row.prev - 1;
      const p = Math.abs(c * 100).toFixed(2) + "%";
      return { text: c < 0 ? "(" + p + ")" : p, cls: c < 0 ? "down" : "up" };
    }
    if (mode === "share") {
      if (row.cur == null || !base) return { text: "—", cls: "nil" };
      return { text: (row.cur / base * 100).toFixed(1) + "%", cls: "muted" };
    }
    return { text: "—", cls: "nil" };
  }

  /* vs 列：①减②。金额给差额，同比与占比给 pp */
  function cmpVsCell(r1, r2, mode, b1, b2) {
    if (!r1 || !r2) return { text: "—", cls: "nil" };
    if (mode === "cur" || mode === "prev") {
      if (r1[mode] == null || r2[mode] == null) return { text: "—", cls: "nil" };
      return { text: fmtQian(r1[mode] - r2[mode]), cls: "vs-amt" };
    }
    if (mode === "chg") {
      if (r1.cur == null || !r1.prev || r2.cur == null || !r2.prev) return { text: "—", cls: "nil" };
      const d = (r1.cur / r1.prev - r2.cur / r2.prev) * 100;
      return { text: (d >= 0 ? "+" : "(") + Math.abs(d).toFixed(2) + (d >= 0 ? "pp" : "pp)"), cls: d >= 0 ? "up" : "down" };
    }
    if (mode === "share") {
      if (r1.cur == null || !b1 || r2.cur == null || !b2) return { text: "—", cls: "nil" };
      const d = (r1.cur / b1 - r2.cur / b2) * 100;
      return { text: (d >= 0 ? "+" : "(") + Math.abs(d).toFixed(2) + (d >= 0 ? "pp" : "pp)"), cls: d >= 0 ? "up" : "down" };
    }
    return { text: "—", cls: "nil" };
  }

  function fmtCmpDiff(v, fmt) {
    if (v == null || !isFinite(v)) return "—";
    if (fmt === "yi") { const x = v / 100000; return (x >= 0 ? "+" : "(") + Math.abs(x).toFixed(2) + (x >= 0 ? "" : ")"); }
    if (fmt === "pct") return (v >= 0 ? "+" : "(") + Math.abs(v * 100).toFixed(2) + (v >= 0 ? "pp" : "pp)");
    if (fmt === "times") return (v >= 0 ? "+" : "(") + Math.abs(v).toFixed(2) + (v >= 0 ? "×" : "×)");
    return "—";
  }

  function renderCompare() {
    if (!S.samples.length) { renderUploadHero(); return; }
    const packs = cmpPacks();
    if (!packs.length) { renderParse(); return; }
    if (S.cmp.loading || packs.length < S.cmp.ids.length) {
      $("#center").innerHTML = '<div class="hero cmp-hero"><div class="hero-kicker">解析台 · 标准三表</div>'
        + '<h1 class="hero-t">正在读取公司包…</h1>'
        + '<p class="hero-p">需要把每家的三表与附注一起载入，稍等。</p></div>';
      return;
    }
    const cal = cmpCaliber(packs);
    const comparable = cal.every(function (c) { return c.ok; });
    const metrics = {};
    packs.forEach(function (p) { metrics[p.id] = cmpMetrics(p); });
    const concl = cmpConclusion(packs, cal, metrics, comparable);

    let h = '<div class="task-head cmp-head">'
      + '<div class="th-meta"><span class="th-no">解析台 · 标准三表 · 并排</span>'
      + '<span class="th-sub">' + packs.length + " 份公司包 · 同一科目行，每家一列</span></div>"
      + '<h1 class="th-q">' + packs.map(function (p) { return esc(cmpName(p)); }).join("　·　") + "</h1>"
      + '<div class="th-why">金额统一为人民币千元。点任意单元格 → 右侧打开该公司的科目详情与原文页；'
      + "再点左侧已选的公司包可取消选择，只剩一家时回到单家三表。</div>"
      + '<div class="cmp-chips">' + cal.map(function (c) {
          return '<span class="cmp-chip ' + (c.ok ? "ok" : "bad") + '">' + esc(c.key) + " · "
            + (c.ok ? esc(c.values[0]) : "不一致") + "</span>";
        }).join("") + "</div>"
      + (S.cmp.note ? '<div class="cmp-note warn">' + esc(S.cmp.note) + "</div>" : "")
      + "</div>";

    if (!comparable) {
      h += '<div class="cmp-banner">'
        + '<b>不可比 / 需统一口径</b>'
        + cal.filter(function (c) { return !c.ok; }).map(function (c) {
            return "<span>" + esc(c.key) + "：" + esc(c.values.join(" / ")) + "</span>";
          }).join("")
        + "</div>";
    }

    h += '<div class="step-body cmp-body">';
    /* 报表对比：沿用单家三表的表头与切表方式，只是每家一列 */
    const NAV = [["bs", "资产负债表"], ["is", "利润表"], ["cf", "现金流量表"]];
    h += '<div class="step-nav stmt-nav">' + NAV.map(function (x) {
        return '<button class="snav' + (S.stmt === x[0] ? " active" : "") + '" data-stmt="' + x[0] + '">'
          + "<span>" + x[1] + "</span></button>";
      }).join("") + "</div>";

    h += '<section class="cmp-sec"><div class="cmp-sec-h"><span class="cmp-sec-t">'
      + esc((NAV.find(function (x) { return x[0] === S.stmt; }) || NAV[0])[1]) + '</span>'
      + '<span class="cmp-sec-n">同一科目行 · 每家公司一列 · 末列 vs 为 ①−② · '
      + ({ cur: "本期", prev: "上期", chg: "同比", share: "占比" }[S.cmp.mode] || "本期") + "</span></div>"
      + '<div class="cmp-toolbar"><div class="cmp-tabs cmp-modes">' + [["cur", "本期"], ["prev", "上期"], ["chg", "同比"], ["share", "占比"]].map(function (m) {
          return '<button class="cmp-tab' + (S.cmp.mode === m[0] ? " active" : "") + '" data-cmpmode="' + m[0] + '">' + m[1] + "</button>";
        }).join("") + "</div></div>";

    h += '<div class="cmp-scroll"><table class="cmp"><thead><tr><th class="c-name">科目（标准名）</th>'
      + packs.map(function (p, i) {
          return '<th><div class="cmp-hd"><span class="cmp-no">' + (i + 1) + "</span>"
            + '<span class="cmp-hn">' + esc(cmpName(p)) + "</span></div>"
            + "<em>" + esc((p.company && p.company.code) || "") + "</em></th>";
        }).join("")
      + (packs.length >= 2 ? '<th class="cmp-vs-th"><div class="cmp-hd"><span class="cmp-hn">vs</span></div>'
        + "<em>① − ②</em></th>" : "")
      + "</tr></thead><tbody>";

    const keys = [], seen = {};
    packs.forEach(function (p) {
      stmtRows(p, S.stmt).forEach(function (r) {
        if (!seen[r.key]) { seen[r.key] = 1; keys.push(r.key); }
      });
    });
    let lastGroup = null;
    keys.forEach(function (key) {
      const first = packs.map(function (p) { return rowOf(p, S.stmt, key); }).find(Boolean);
      if (!first) return;
      if (first.group && first.group !== lastGroup) {
        h += '<tr class="grp"><td colspan="' + (packs.length + 1 + (packs.length >= 2 ? 1 : 0)) + '">' + esc(first.group) + "</td></tr>";
        lastGroup = first.group;
      }
      const cellRows = packs.map(function (p) { return rowOf(p, S.stmt, key); });
      h += '<tr class="cmp-row" data-cmp-row="' + esc(S.stmt + "." + key) + '"><td class="c-name">' + esc(first.name) + "</td>";
      packs.forEach(function (p, pi) {
        const r = cellRows[pi];
        const c = cmpCellText(r, S.cmp.mode, cmpBase(S.stmt, p));
        if (!r) { h += '<td class="cmp-cell nil">—</td>'; return; }
        h += '<td class="cmp-cell ' + c.cls + '" title="对比 ' + esc(cmpName(p)) + " · " + esc(r.name) + '">'
          + c.text + "</td>";
      });
      if (packs.length >= 2) {
        const vc = cmpVsCell(cellRows[0], cellRows[1], S.cmp.mode, cmpBase(S.stmt, packs[0]), cmpBase(S.stmt, packs[1]));
        h += '<td class="cmp-cell cmp-vs-cell ' + vc.cls + '">' + vc.text + "</td>";
      }
      h += "</tr>";
    });
    h += "</tbody></table></div>"
      + '<div class="cal-note">点击单元格 → 右侧「科目详情」；切换「原文」可看该页高亮。'
      + "末尾 vs 列为 ① 减 ②（" + (packs.length > 2 ? "只对比前两家" : "两家相减") + "）；"
      + "金额给差额，同比与占比给百分点。占比分母：资产负债表取资产总计，利润表取营业总收入，现金流量表取经营流入小计。</div></section>";

    // 关键指标
    h += '<section class="cmp-sec"><div class="cmp-sec-h"><span class="cmp-sec-t">关键指标</span>'
      + '<span class="cmp-sec-n">' + (comparable ? "区间与差值" : "口径不一致，仅列事实值") + "</span></div>"
      + '<div class="cmp-scroll"><table class="cmp-metrics"><thead><tr><th class="c-name">指标</th>'
      + packs.map(function (p) { return "<th>" + esc(cmpName(p)) + "</th>"; }).join("")
      + (packs.length >= 2 ? '<th class="cmp-vs-th">vs<em>① − ②</em></th>' : "")
      + "</tr></thead><tbody>";
    CMP_METRICS.forEach(function (m) {
      h += '<tr><td class="c-name"><b>' + esc(m.label) + '</b><em>' + esc(m.unit) + "</em></td>";
      packs.forEach(function (p) {
        const v = metrics[p.id][m.k];
        h += '<td class="n' + (v == null ? " nil" : "") + '">' + fmtCmp(v, m.fmt) + "</td>";
      });
      if (packs.length >= 2) {
        const a = metrics[packs[0].id][m.k], b = metrics[packs[1].id][m.k];
        h += '<td class="n vs-amt">' + fmtCmpDiff(a == null || b == null ? null : a - b, m.fmt) + "</td>";
      }
      h += "</tr>";
    });
    h += "</tbody></table></div>"
      + '<div class="cal-note">毛利率 =（营业收入−营业成本）/ 营业收入；存货周转率 = 营业成本 / 平均存货。'
      + "营业成本在部分年报中以负数列示，这里按绝对值计算。指标缺失时标 —，不用估算值补齐。</div></section>";

    // 结论
    h += '<section class="cmp-sec"><div class="cmp-sec-h"><span class="cmp-sec-t">对比结论</span>'
      + '<span class="cmp-sec-n">相同点 / 差异点 / 不可比项 / 已复算</span></div>'
      + '<div class="cmp-concl">'
      + cmpCol("ok", "相同点", concl.same)
      + cmpCol("diff", "差异点", concl.diff)
      + cmpCol("skip", "不可比项", concl.skip)
      + cmpCol("next", "我替你核了", concl.next)
      + "</div></section></div>";
    $("#center").innerHTML = h;
  }

  function cmpCol(kind, title, items) {
    return '<div class="cmp-col ' + kind + '"><div class="cmp-col-h">' + esc(title) + "</div><ul>"
      + (items.length ? items.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") : '<li class="none">（无）</li>')
      + "</ul></div>";
  }

  function cmpConclusion(packs, cal, metrics, comparable) {
    const same = [], diff = [], skip = [], next = [];
    const names = packs.map(cmpName);
    same.push("均按统一科目表重排，金额统一到人民币千元。");
    if (comparable) {
      same.push("期间、单位、口径一致：" + cal[0].values[0] + " · " + cal[1].values[0] + " · " + cal[2].values[0] + "。");
    }
    const revChg = packs.map(function (p) {
      const r = rowOf(p, "is", "rev");
      return r && r.cur != null && r.prev ? r.cur / r.prev - 1 : null;
    });
    if (revChg.every(function (v) { return v != null && v > 0; })) same.push("营业收入同比均为正增长。");
    else if (revChg.every(function (v) { return v != null && v < 0; })) same.push("营业收入同比均为负增长。");

    if (comparable) {
      const ratioDefs = [
        { k: "gpm", label: "毛利率", pct: true },
        { k: "npm", label: "净利率", pct: true },
        { k: "ar_ratio", label: "应收账款 / 营业收入", pct: true }
      ];
      ratioDefs.forEach(function (d) {
        const vals = packs.map(function (p) { return metrics[p.id][d.k]; }).filter(function (v) { return v != null; });
        if (vals.length < 2) return;
        const min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
        if (max - min >= 0.005) {
          diff.push(d.label + " 区间 " + (min * 100).toFixed(2) + "%–" + (max * 100).toFixed(2)
            + "%，相差 " + ((max - min) * 100).toFixed(2) + " 个百分点。");
        }
      });
      const amtDefs = [{ k: "rev", label: "营业收入" }, { k: "ocf", label: "经营活动现金流净额" }];
      amtDefs.forEach(function (d) {
        const vals = packs.map(function (p) { return metrics[p.id][d.k]; }).filter(function (v) { return v != null; });
        if (vals.length < 2) return;
        const min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
        if (max > 0 && (max - min) / max >= 0.2) {
          diff.push(d.label + " 区间 " + (min / 100000).toFixed(2) + " 亿–" + (max / 100000).toFixed(2)
            + " 亿元，相差 " + ((max - min) / 100000).toFixed(2) + " 亿元。");
        }
      });
      const vals = packs.map(function (p) { return metrics[p.id].inv_turn; }).filter(function (v) { return v != null; });
      if (vals.length >= 2) {
        const min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
        if (max - min >= 0.2) diff.push("存货周转率 区间 " + min.toFixed(2) + "–" + max.toFixed(2) + " 次，相差 " + (max - min).toFixed(2) + " 次。");
      }
    } else {
      diff.push("口径未对齐，本轮不生成差异结论；先统一期间/单位/口径。");
    }

    cal.filter(function (c) { return !c.ok; }).forEach(function (c) {
      skip.push(c.key + "不一致：" + c.values.join(" / ") + "。" + c.note);
    });
    let missing = 0;
    ["bs", "is", "cf"].forEach(function (s) {
      const keys = {};
      packs.forEach(function (p) { stmtRows(p, s).forEach(function (r) { keys[r.key] = 1; }); });
      Object.keys(keys).forEach(function (k) {
        if (packs.some(function (p) { return !rowOf(p, s, k); })) missing += 1;
      });
    });
    if (missing) skip.push("有 " + missing + " 个科目并非每家公司都解析出（表中以 — 标出），不参与横向比较。");

    /* 复核：把「该去看什么」换成已经算完的横向差异 */
    if (comparable && packs.length >= 2) {
      let best = null;
      const mixed = [];
      ["bs", "is"].forEach(function (stmt) {
        const seen = {};
        packs.forEach(function (p) {
          stmtRows(p, stmt).forEach(function (r) {
            if (!r.key || seen[r.key]) return;
            seen[r.key] = 1;
            const rows2 = packs.map(function (q) { return rowOf(q, stmt, r.key); });
            if (rows2.some(function (x) { return !x || x.cur == null; })) return;
            /* 同一科目在两家符号相反（如现金流出：一家负数、一家正数），差额无意义，跳过 */
            if ((rows2[0].cur < 0) !== (rows2[1].cur < 0)) return;
            const bases = packs.map(function (q) { return cmpBase(stmt, q); });
            const shares = rows2.map(function (x, i) { return bases[i] ? Math.abs(x.cur) / bases[i] : null; });
            if (shares.some(function (x) { return x == null; })) return;
            const d0 = Math.abs(shares[0] - shares[1]);
            if (!best || d0 > best.d) best = { name: rows2[0].name, shares: shares, d: d0 };
            const gs = rows2.map(function (x) {
              return (!x.prev || Math.abs(x.prev) < 1) ? null : Math.abs(x.cur) / Math.abs(x.prev) - 1;
            });
            if (gs[0] != null && gs[1] != null && gs[0] * gs[1] < 0) mixed.push(rows2[0].name);
          });
        });
      });
      if (best) {
        next.push("结构差异最大的是「" + best.name + "」："
          + best.shares.map(function (x, i) { return cmpName(packs[i]) + " 占 " + (x * 100).toFixed(2) + "%"; }).join("，")
          + "，相差 " + (best.d * 100).toFixed(2) + "pp。");
      }
      next.push(mixed.length
        ? "有 " + mixed.length + " 项两家同比方向相反（" + mixed.slice(0, 4).join("、") + "），增减不能直接横向比。"
        : "共有的标准科目里，没有出现两家同比方向相反的项目。");
      next.push("以上按同一期间、同一单位、同一合并口径复算；未对齐的项已列在「不可比项」。");
    } else {
      next.push("口径未对齐，只核对事实值，不做差额与结构比较。");
    }
    return { same: same, diff: diff, skip: skip, next: next };
  }

/* ============ 待插入：并排科目对比 + 观点核验 ============ */
  /* 并排时点科目：主要数据 → 明细构成 → 原因 */
  function openCmpDetail(rowkey) {
    const packs = cmpPacks();
    if (!packs.length) return;
    const [stmt, key] = rowkey.split(".");
    const first = rowOf(packs[0], stmt, key);
    S.detail = rowkey;
    S.cmpRow = rowkey;
    S.detailCtx = packs[0];
    if (first) { S.pdf.anchor = first.anchor; S.pdf.page = first.page; }
    $("#detailPane").innerHTML = cmpDetailHTML(rowkey, packs);
    fillCmpCause(rowkey, packs);
    renderPage();
    $("#viewer").classList.add("open", "mode-detail");
    $("#viewScrim").classList.add("on");
    setRTab("detail");
    $$("table.cmp tr").forEach(function (tr) {
      tr.classList.toggle("active", tr.getAttribute("data-cmp-row") === rowkey);
    });
  }

  function cmpDetailHTML(rowkey, packs) {
    const [stmt, key] = rowkey.split(".");
    const items = packs.map(function (p) {
      return { p: p, r: rowOf(p, stmt, key), d: (p.drilldowns || {})[rowkey] || null };
    });
    const head = (items.find(function (x) { return x.r; }) || {}).r;
    const title = head ? head.name : key;
    const two = items.length === 2;
    const cur = function (x) { return x.r && x.r.cur != null ? x.r.cur : null; };
    const prev = function (x) { return x.r && x.r.prev != null ? x.r.prev : null; };
    const growth = function (x) { const c = cur(x), q = prev(x); return (c == null || !q) ? null : c / q - 1; };
    const num = function (v) { return v == null ? "—" : fmtQian(v); };
    const sg = function (v) { return v == null ? "—" : (v >= 0 ? "+" : "(") + (Math.abs(v) * 100).toFixed(2) + (v >= 0 ? "%" : "%)"); };
    const leaf = function (x) { return (x.p.company && (x.p.company.short || x.p.company.name)) || x.p.id; };
    const diam = function (v) { return v == null ? "—" : (v >= 0 ? "+" : "(") + nf.format(Math.round(Math.abs(v))) + (v >= 0 ? "" : ")"); };

    let h = '<div class="cmpd"><div class="cmpd-top">'
      + '<div class="cmpd-k">科目对比 · ' + esc(STATEMENT_NAME[stmt] || stmt) + " · " + items.length + " 家</div>"
      + '<h2 class="cmpd-t">' + esc(title) + "</h2>"
      + '<div class="cmpd-chips">' + items.map(function (x, i) {
          return '<span class="cmpd-chip"><b>' + (i + 1) + "</b>" + esc(leaf(x)) + "</span>";
        }).join("") + "</div></div>";

    /* 主要数据 */
    h += '<div class="cmpd-sec"><div class="cmpd-h"><span>主要数据对比</span><em>千元</em></div>'
      + '<table class="cmpd-tbl"><thead><tr><th>项目</th>'
      + items.map(function (x) { return '<th class="n">' + esc(leaf(x)) + "</th>"; }).join("")
      + (two ? "<th class=\"n\">差（①−②）</th>" : "") + "</tr></thead><tbody>";
    h += '<tr><td>本期</td>' + items.map(function (x) { return '<td class="n">' + num(cur(x)) + "</td>"; }).join("")
      + (two ? '<td class="n">' + diam(cur(items[0]) == null || cur(items[1]) == null ? null : cur(items[0]) - cur(items[1])) + "</td>" : "") + "</tr>";
    h += '<tr><td>上期</td>' + items.map(function (x) { return '<td class="n">' + num(prev(x)) + "</td>"; }).join("")
      + (two ? '<td class="n">' + diam(prev(items[0]) == null || prev(items[1]) == null ? null : prev(items[0]) - prev(items[1])) + "</td>" : "") + "</tr>";
    h += "<tr><td>同比</td>" + items.map(function (x) {
        const g = growth(x);
        return '<td class="n ' + (g == null ? "" : g >= 0 ? "rise" : "fall") + '">' + sg(g) + "</td>";
      }).join("")
      + (two ? '<td class="n">' + (growth(items[0]) == null || growth(items[1]) == null ? "—"
        : (growth(items[0]) - growth(items[1]) >= 0 ? "+" : "(") + (Math.abs(growth(items[0]) - growth(items[1])) * 100).toFixed(2) + "pp" + (growth(items[0]) - growth(items[1]) >= 0 ? "" : ")")) + "</td>" : "") + "</tr>";
    h += "<tr><td>占比</td>" + items.map(function (x) {
        const b = cmpBase(stmt, x.p), v = cur(x);
        return '<td class="n">' + ((v == null || !b) ? "—" : (v / b * 100).toFixed(2) + "%") + "</td>";
      }).join("") + (two ? "<td class=\"n\">—</td>" : "") + "</tr>";
    h += "</tbody></table>"
      + '<div class="cmpd-note">占比分母：资产负债表取资产总计，利润表取营业总收入，现金流量表取经营流入小计。'
      + "差额为①减②，负值用括号表示。</div></div>";

    /* 会计上怎么定义 */
    const defRows = items.map(function (x) {
      const g2 = (x.p.glossary || {})[rowkey] || null;
      return { who: leaf(x), text: (x.d && x.d.definition) || (g2 && g2.def) || "" };
    });
    const defGroups = [];
    defRows.forEach(function (x) {
      if (!x.text) return;
      const hit = defGroups.find(function (g3) { return g3.text === x.text; });
      if (hit) hit.who.push(x.who); else defGroups.push({ text: x.text, who: [x.who] });
    });
    if (defGroups.length) {
      h += '<div class="cmpd-sec"><div class="cmpd-h"><span>会计上怎么定义</span><em>准则口径 · 年报表述</em></div>'
        + defGroups.map(function (g3) {
            return '<div class="cmpd-def"><p>' + esc(g3.text) + "</p>"
              + '<div class="cmpd-def-s">适用：' + esc(g3.who.join(" · "))
              + (defGroups.length === 1 ? "；两家采用同一表述" : "") + "</div></div>";
          }).join("")
        + '<div class="cmpd-note">定义相同不代表金额可比：还要看合并范围、计量方法与列报口径。</div></div>';
    }

    /* 对业务的含义：按各家本期方向各自筛选同一段解读 */
    const meanRows = items.map(function (x) {
      const g2 = (x.p.glossary || {})[rowkey] || null;
      const g3 = growth(x);
      return { who: leaf(x), chg: g3, text: g2 && g2.meaning ? fitMeaningBy(g2.meaning, g3) : "" };
    }).filter(function (x) { return x.text; });
    if (meanRows.length) {
      h += '<div class="cmpd-sec"><div class="cmpd-h"><span>对业务的含义</span><em>按各自方向筛选</em></div>'
        + '<div class="cmpd-why">' + meanRows.map(function (x) {
            return '<div class="cmpd-why-col"><div class="cmpd-col-h">' + esc(x.who) + "</div>"
              + '<div class="cmpd-def"><p>' + esc(x.text) + "</p></div>"
              + '<div class="cmpd-def-s">' + (x.chg == null ? "同比 —" : "同比 " + sg(x.chg)) + "</div></div>";
          }).join("") + "</div>"
        + '<div class="cmpd-note">同一段通用解读，在一家上涨、一家下降时会被筛成不同版本；'
        + "年报没写原因的，这里也不会替它编。</div></div>";
    }

    /* 明细科目对比 */
    const withComp = items.filter(function (x) { return x.d && x.d.composition && x.d.composition.status === "found"; });
    h += '<div class="cmpd-sec"><div class="cmpd-h"><span>明细科目对比</span><em>年报附注原文</em></div>';
    if (!withComp.length) {
      h += '<div class="dt-miss">两家都没有单独披露「' + esc(title) + '」的二级科目，无法比较构成；这一项只能回到报表总额与关联科目看。</div>';
    } else {
      h += '<div class="cmpd-grid">' + items.map(function (x) {
        const comp = x.d && x.d.composition;
        const ok = comp && comp.status === "found";
        let c = '<div class="cmpd-col"><div class="cmpd-col-h">' + esc(leaf(x))
          + (ok ? '<span>附注第 ' + comp.printed + " 页</span>" : '<span>' + esc(statusLabel(comp && comp.statusKey)) + "</span>") + "</div>";
        if (!ok) {
          c += '<div class="cmpd-miss">' + esc(statusLabel(comp && comp.statusKey)) + '：这份年报未提取到二级科目明细。</div>';
        } else {
          const selfRow = comp.rows.find(function (r) {
            return String(r.label || "").replace(/\s/g, "") === String(title).replace(/\s/g, "");
          });
          const base = (selfRow && selfRow.cur) ? selfRow.cur : cur(x);
          c += '<table class="cmpd-sub"><thead><tr><th>二级科目</th><th class="n">本期</th><th class="n">占比</th></tr></thead><tbody>'
            + comp.rows.map(function (r) {
                return "<tr><td>" + esc(r.label) + '</td><td class="n">'
                  + (r.cur == null ? '<span class="nil">—</span>' : fmtQian(r.cur)) + '</td><td class="n muted">'
                  + ((r.cur == null || !base) ? "—" : (r.cur / base * 100).toFixed(1) + "%") + "</td></tr>";
              }).join("") + "</tbody></table>";
        }
        c += '<button class="btn tiny" data-cmp-anchor="' + esc(x.p.id + "|" + (ok ? comp.anchor : "")) + '">看这家原文</button></div>';
        return c;
      }).join("") + "</div>";
    }
    h += "</div>";

    /* 年报原文怎么解释：每家一列，检索结果异步填 */
    h += '<div class="cmpd-sec"><div class="cmpd-h"><span>年报怎么解释</span><em>原文检索 · 带页码</em></div>'
      + '<div class="cmpd-lead" id="cmpCauseSame"></div>'
      + '<div class="cmpd-why">' + items.map(function (x, i) {
          return '<div class="cmpd-why-col"><div class="cmpd-col-h">' + esc(leaf(x)) + "</div>"
            + '<div id="cmpCause' + i + '"><div class="dt-cause-load">正在翻这家年报…</div></div></div>';
        }).join("") + "</div>"
      + '<div class="cmpd-note">只引各家年报原文；没写原因的，直接标未解释，不替它编。</div></div>';

    /* 原因 */
    h += '<div class="cmpd-sec"><div class="cmpd-h"><span>为什么会这样</span><em>由两期报表与附注算出</em></div>';
    const lead = [];
    if (two && head) {
      const gs = items.map(growth);
      if (gs[0] != null && gs[1] != null) {
        const gap = gs[0] - gs[1];
        lead.push("① 同比 " + sg(gs[0]) + "，② " + sg(gs[1]) + "，相差 " + (gap >= 0 ? "+" : "(") + (Math.abs(gap) * 100).toFixed(2) + "pp"
          + (Math.abs(gap) < 0.01 ? "，增速几乎一致。" : gap > 0 ? "，① 的扩张更快。" : "，② 的扩张更快。"));
      }
      const tops = items.map(function (x) {
        const comp = x.d && x.d.composition;
        if (!comp || comp.status !== "found" || !comp.rows.length) return null;
        const b = cur(x);
        const top = comp.rows.slice()
          .filter(function (r) {
            return r.cur != null && r.cur > 0 && b &&
              !/合计|小计|总计|余额|原值/.test(r.label || "") && r.cur / b < 0.995;
          })
          .sort(function (a, b2) { return b2.cur - a.cur; })[0];
        return top && b ? "「" + top.label + "」" + (top.cur / b * 100).toFixed(1) + "%" : null;
      });
      if (tops[0] || tops[1]) {
        lead.push("构成上 " + (tops[0] ? "①最大项是" + tops[0] : "①未披露明细")
          + "，" + (tops[1] ? "②最大项是" + tops[1] : "②未披露明细") + "。");
      }
    }
    if (lead.length) h += '<div class="cmpd-lead">' + lead.map(function (t) { return "<p>" + esc(t) + "</p>"; }).join("") + "</div>";
    h += '<div class="cmpd-why">' + items.map(function (x) {
      const f = findings(rowkey, x.d, x.p);
      const list = f.list.slice(0, 4);
      return '<div class="cmpd-why-col"><div class="cmpd-col-h">' + esc(leaf(x)) + "</div>"
        + (list.length ? "<ul>" + list.map(function (t) { return "<li>" + esc(t) + "</li>"; }).join("") + "</ul>"
          : '<div class="cmpd-miss">这份年报没有足够的两期数据来解释。</div>')
        + (f.gap ? '<div class="cmpd-gap">' + esc(f.gap) + "</div>" : "") + "</div>";
    }).join("") + "</div>";
    h += '<div class="cmpd-note">以上不用估算值补齐：口径不同或只有一期数据时，直接写「—」或少写一条。</div></div>';

    return h + "</div>";
  }

  /* ============ 观点核验：先拆命题，再找证据 ============
     纪律：否定句按否定后的方向核验；复合句逐分句核验；因果/必然句拆出独立命题并标「超出核验范围」。
     结果只分四类：支持 / 反驳 / 证据不足 / 超出核验范围。 */
  const CLAIM_VERDICT = {
    support: "支持",
    refute: "反驳",
    insufficient: "证据不足",
    out_of_scope: "超出核验范围"
  };

  function sg(v) { return (v >= 0 ? "+" : "(") + (Math.abs(v) * 100).toFixed(2) + (v >= 0 ? "%" : "%)"); }

  function snapRow(pack, id) {
    const r = mrow(pack, id), d = mdef(id);
    if (!r || r.cur == null || r.prev == null || r.prev === 0) return null;
    const cur = r.cur, prev = r.prev, delta = cur / prev - 1;
    return {
      packId: pack.id, company: cmpName(pack), label: d.label, field: d.field,
      metricId: id, metricId2: null, cur: cur, prev: prev, delta: delta, deltaKind: "growth",
      deltaText: sg(delta), text: d.label + " " + fmtQian(cur) + " 千元（上期 " + fmtQian(prev) + " 千元），同比 " + sg(delta),
      formula: "（本期 − 上期）÷ 上期；本期取" + d.field,
      anchor: r.anchor, page: r.printed || r.page, rawName: r.name
    };
  }

  function snapComputed(pack, kind) {
    const A = function (v) { return v == null ? null : Math.abs(v); };
    const base = { packId: pack.id, company: cmpName(pack), deltaKind: "pp" };
    if (kind === "gm") {
      const r1 = mrow(pack, "is.rev"), r2 = mrow(pack, "is.cost");
      if (!r1 || !r2 || r1.cur == null || r1.prev == null || r2.cur == null || r2.prev == null) return null;
      const cur = (r1.cur - A(r2.cur)) / r1.cur, prev = (r1.prev - A(r2.prev)) / r1.prev;
      return Object.assign(base, {
        label: "毛利率", field: "利润表「营业收入」「营业成本」行", metricId: "is.rev", metricId2: "is.cost",
        cur: cur, prev: prev, delta: cur - prev,
        formula: "（营业收入 − 营业成本）÷ 营业收入；成本取绝对值",
        anchor: r1.anchor, page: r1.printed || r1.page
      });
    }
    if (kind === "nm") {
      const r1 = mrow(pack, "is.net_profit"), r2 = mrow(pack, "is.rev");
      if (!r1 || !r2 || r1.cur == null || r1.prev == null || r2.cur == null || r2.prev == null) return null;
      const cur = r1.cur / r2.cur, prev = r1.prev / r2.prev;
      return Object.assign(base, {
        label: "净利率（合并口径）", field: "利润表「净利润」「营业收入」行", metricId: "is.net_profit", metricId2: "is.rev",
        cur: cur, prev: prev, delta: cur - prev,
        formula: "净利润 ÷ 营业收入",
        anchor: r1.anchor, page: r1.printed || r1.page
      });
    }
    if (kind === "roe") {
      const d = dupont(pack);
      if (!d || !d.cur || d.cur.missing || !d.prev || d.prev.missing) return null;
      const r1 = mrow(pack, "is.np_parent") || mrow(pack, "is.net_profit");
      return Object.assign(base, {
        label: d.cur.substituted ? "期末权益口径 ROE（替代口径）" : "期末权益口径 ROE（归母）",
        field: "利润表「归属于母公司股东的净利润」行 / 资产负债表「归属于母公司股东权益合计」行",
        metricId: "is.np_parent", metricId2: "bs.equity_parent",
        cur: d.cur.roe, prev: d.prev.roe, delta: d.cur.roe - d.prev.roe,
        formula: "归母净利润 ÷ 期末归母权益（分子分母成对取数）",
        anchor: r1 ? r1.anchor : null, page: r1 ? (r1.printed || r1.page) : null
      });
    }
    if (kind === "lev") {
      const l = mrow(pack, "bs.liab_total"), a = mrow(pack, "bs.assets_total");
      if (!l || !a || l.cur == null || l.prev == null || a.cur == null || a.prev == null) return null;
      const cur = l.cur / a.cur, prev = l.prev / a.prev;
      return Object.assign(base, {
        label: "资产负债率", field: "资产负债表「负债合计」「资产总计」行", metricId: "bs.liab_total", metricId2: "bs.assets_total",
        cur: cur, prev: prev, delta: cur - prev, formula: "负债合计 ÷ 资产总计",
        anchor: l.anchor, page: l.printed || l.page
      });
    }
    if (kind === "cash_ratio") {
      const cs = mrow(pack, "cf.cash_sales"), rev = mrow(pack, "is.rev");
      if (!cs || !rev || cs.cur == null || cs.prev == null || rev.cur == null || rev.prev == null) return null;
      const cur = cs.cur / rev.cur, prev = cs.prev / rev.prev;
      return Object.assign(base, {
        label: "收现比", field: "现金流量表「销售商品、提供劳务收到的现金」行 / 利润表「营业收入」行",
        metricId: "cf.cash_sales", metricId2: "is.rev",
        cur: cur, prev: prev, delta: cur - prev, formula: "销售商品、提供劳务收到的现金 ÷ 营业收入",
        anchor: cs.anchor, page: cs.printed || cs.page
      });
    }
    return null;
  }

  function snapMetric(pack, id) {
    if (id.indexOf("computed:") === 0) return snapComputed(pack, id.slice(9));
    return snapRow(pack, id);
  }
  function snapPhrase(sn) {
    if (sn.deltaKind === "pp") {
      return sn.label + " " + pct(sn.cur) + "（上期 " + pct(sn.prev) + "，"
        + (sn.delta >= 0 ? "+" : "") + (sn.delta * 100).toFixed(2) + "pp）";
    }
    return sn.text;
  }
  function snapEvidence(sn) {
    return {
      company: sn.company, packId: sn.packId, label: sn.label, text: snapPhrase(sn),
      field: sn.field, formula: sn.formula,
      anchor: sn.anchor, page: sn.page, metricId: sn.metricId, metricId2: sn.metricId2
    };
  }

  /* 科目词 → 绑定字段；「利润」未指明口径时同时核验归母与合并两个字段 */
  const CLAIM_TERMS = [
    { re: /营业总收入/, ids: ["is.rev_total"] },
    { re: /营业收入|营收/, ids: ["is.rev"] },
    { re: /归母净利润|归属于母公司股东的净利润|归母净利/, ids: ["is.np_parent"] },
    { re: /净利润/, ids: ["is.net_profit"] },
    { re: /利润总额/, ids: ["is.total_profit"] },
    { re: /营业利润/, ids: ["is.op_profit"] },
    { re: /毛利率|毛利/, ids: ["computed:gm"] },
    { re: /净利率/, ids: ["computed:nm"] },
    { re: /ROE|净资产收益率/i, ids: ["computed:roe"] },
    { re: /资产负债率|负债率/, ids: ["computed:lev"] },
    { re: /收现比/, ids: ["computed:cash_ratio"] },
    { re: /经营现金流|经营活动.{0,8}现金流量净额|经营现金/, ids: ["cf.ocf"] },
    { re: /应收账款|应收款|应收/, ids: ["bs.ar"] },
    { re: /存货|库存/, ids: ["bs.inventory"] },
    { re: /合同负债|预收款|预收/, ids: ["bs.contract_liab"] },
    { re: /研发费用|研发投入|研发/, ids: ["is.rd"] },
    { re: /营业成本|成本/, ids: ["is.cost"] },
    { re: /销售费用/, ids: ["is.selling"] },
    { re: /管理费用/, ids: ["is.admin"] },
    { re: /现金流|现金/, ids: ["cf.ocf"] },
    { re: /利润/, ids: ["is.np_parent", "is.net_profit"], ambiguous: "「利润」未指明口径，按归母净利润与合并净利润分别核验" },
    { re: /收入/, ids: ["is.rev"] }
  ];
  function findMetrics(text) {
    const s = String(text || "");
    for (let i = 0; i < CLAIM_TERMS.length; i++) {
      if (CLAIM_TERMS[i].re.test(s)) return CLAIM_TERMS[i];
    }
    return null;
  }

  const POS_RE = /(增长|上升|提高|提升|增加|扩大|改善|走强|变好)/;
  const NEG_RE = /(下降|下滑|减少|降低|收窄|萎缩|恶化|变差|走弱|承压)/;
  function parseDirection(clause) {
    const pm = clause.match(POS_RE), nm = clause.match(NEG_RE);
    let dir = 0, m = null;
    if (pm && (!nm || pm.index <= nm.index)) { dir = 1; m = pm; }
    else if (nm) { dir = -1; m = nm; }
    if (!dir) return null;
    const before = clause.slice(Math.max(0, m.index - 8), m.index);
    const neg = /(没有|没|未|不|无|并未|尚未|并非|不再|不会|不能)(?:出现|能|会|明显|继续|同步|再)?\s*$/.test(before);
    const certain = /(一定|必然|肯定|必定|必然导致|一定会|必然会)/.test(clause);
    return { dir: dir, neg: neg, certain: certain };
  }

  function evalSnapDirection(sn, dir, neg) {
    const g = sn.delta;
    const th = sn.deltaKind === "pp" ? 0.0005 : 0.005;
    let v;
    if (neg) v = dir > 0 ? (g <= th ? "support" : "refute") : (g >= -th ? "support" : "refute");
    else v = dir > 0 ? (g > th ? "support" : g < -th ? "refute" : "insufficient")
      : (g < -th ? "support" : g > th ? "refute" : "insufficient");
    let why;
    if (sn.deltaKind === "pp") {
      const d = (sn.delta * 100).toFixed(2) + "pp";
      if (neg) why = dir > 0 ? (v === "support" ? "较上期 " + d + "，没有上升，与说法一致。" : "较上期 " + d + "，并非没有上升，与说法相反。")
        : (v === "support" ? "较上期 " + d + "，没有下降，与说法一致。" : "较上期 " + d + "，并非没有下降，与说法相反。");
      else why = v === "support" ? "较上期 " + d + "，方向一致。" : v === "refute" ? "较上期 " + d + "，方向相反。" : "较上期变化接近持平（" + d + "），证据不足。";
    } else {
      const gs = sg(g);
      if (neg) why = dir > 0 ? (v === "support" ? "实际同比 " + gs + "，没有增长，与说法一致。" : "实际同比 " + gs + "，并非没有增长，与说法相反。")
        : (v === "support" ? "实际同比 " + gs + "，没有下降，与说法一致。" : "实际同比 " + gs + "，并非没有下降，与说法相反。");
      else why = v === "support" ? "实际同比 " + gs + "，方向一致。" : v === "refute" ? "实际同比 " + gs + "，方向相反。" : "实际同比 " + gs + "，接近持平（±0.5% 以内），证据不足。";
    }
    return { verdict: v, why: why };
  }

  function evalDirectionProp(text, term, d, packs) {
    const evidences = [];
    const notes = [];
    const packVerdicts = [];
    packs.forEach(function (p) {
      const vs = [];
      term.ids.forEach(function (id) {
        const sn = snapMetric(p, id);
        if (!sn) {
          evidences.push({ company: cmpName(p), packId: p.id, label: mdef(id).label, text: "缺本期或上期字段，无法计算", field: mdef(id).field, formula: "", anchor: null, page: null, metricId: id, metricId2: null });
          vs.push("insufficient");
          notes.push("缺" + mdef(id).label + "本期或上期字段，无法计算");
          return;
        }
        const r = evalSnapDirection(sn, d.dir, d.neg);
        vs.push(r.verdict);
        evidences.push(snapEvidence(sn));
        notes.push(sn.label + "：" + r.why);
      });
      let pv = "insufficient";
      if (vs.every(function (x) { return x === "support"; })) pv = "support";
      else if (vs.every(function (x) { return x === "refute"; })) pv = "refute";
      else if (vs.some(function (x) { return x === "refute"; }) && vs.some(function (x) { return x === "support"; })) {
        pv = "insufficient";
        notes.push("两个口径方向不一致，不能合并为同一结论");
      }
      packVerdicts.push(pv);
    });
    let verdict = "insufficient";
    if (packVerdicts.length && packVerdicts.every(function (x) { return x === "support"; })) verdict = "support";
    else if (packVerdicts.length && packVerdicts.every(function (x) { return x === "refute"; })) verdict = "refute";
    else if (packVerdicts.length > 1) notes.push("不同公司方向不一致，见分项证据");
    const clean = d.certain ? text.replace(/一定(会|能|要)?|必然(会|能|要)?|肯定(会|能|要)?|必定(会|能|要)?/g, "").trim() : text;
    return {
      raw: text,
      text: d.certain ? clean + "（方向命题；「一定/必然」另列）" : text,
      type: "metric", verdict: verdict,
      explain: (term.ambiguous ? term.ambiguous + "。" : "") + notes.map(function (x) { return String(x).replace(/[。；]+$/, ""); }).join("；") + "。"
        + (d.neg ? "（已识别否定词，按否定后的方向核验）" : "")
        + (d.certain ? "；「一定/必然」等必然性表述不能由单期数据证明，已单列为超出核验范围的命题" : ""),
      evidence: evidences
    };
  }

  function evalCompareProp(text, termA, termB, op, packs) {
    const faster = /快于|高于|超过|大于|领先于/.test(op);
    const growthMode = /快于|慢于/.test(op) || /增长|增速|涨幅/.test(text);
    const evidences = [];
    const notes = [];
    const vs = [];
    packs.forEach(function (p) {
      const a = snapMetric(p, termA.ids[0]), b = snapMetric(p, termB.ids[0]);
      if (!a || !b) {
        notes.push("缺" + mdef(termA.ids[0]).label + "或" + mdef(termB.ids[0]).label + "本期/上期字段，无法比较");
        vs.push("insufficient");
        return;
      }
      evidences.push(snapEvidence(a), snapEvidence(b));
      const va = growthMode ? a.delta : a.cur;
      const vb = growthMode ? b.delta : b.cur;
      const diff = va - vb;
      const th = (a.deltaKind === "pp" || b.deltaKind === "pp") && !growthMode ? 0.0005 : 0.001;
      if (Math.abs(diff) <= th) {
        vs.push("insufficient");
        notes.push(a.label + "与" + b.label + "基本持平，无法判断" + op);
        return;
      }
      const ok = faster ? diff > 0 : diff < 0;
      vs.push(ok ? "support" : "refute");
      const dTxt = growthMode
        ? (a.label + "同比 " + sg(a.delta) + "，" + b.label + "同比 " + sg(b.delta) + "，" + (diff >= 0 ? "快 " : "慢 ") + Math.abs(diff * 100).toFixed(2) + " 个百分点")
        : (a.label + " " + pct(a.cur) + "，" + b.label + " " + pct(b.cur) + "，相差 " + Math.abs(diff * 100).toFixed(2) + " 个百分点");
      notes.push(dTxt + "；与「" + op + "」" + (ok ? "一致" : "相反"));
    });
    let verdict = "insufficient";
    if (vs.length && vs.every(function (x) { return x === "support"; })) verdict = "support";
    else if (vs.length && vs.every(function (x) { return x === "refute"; })) verdict = "refute";
    return { text: text, type: "compare", verdict: verdict, explain: notes.join("；") + "。", evidence: evidences };
  }

  function evalProposition(clause, packs) {
    const txt = String(clause || "").trim().replace(/[？?。！!]+$/, "");
    if (!txt) return null;
    const cmp = txt.match(/^(.+?)(快于|慢于|高于|低于|超过|小于|大于|领先于|落后于)(.+)$/);
    if (cmp) {
      const A = findMetrics(cmp[1]), B = findMetrics(cmp[3]);
      if (A && B) return evalCompareProp(txt, A, B, cmp[2], packs);
    }
    const d = parseDirection(txt);
    const M = findMetrics(txt);
    if (d && M) return evalDirectionProp(txt, M, d, packs);
    if (M && !d) {
      return {
        text: txt, type: "metric", verdict: "insufficient",
        explain: "这句话提到了「" + mdef(M.ids[0]).label + "」，但没有给出可核验的方向（增长/下降/快于等），无法判断支持或反驳。",
        evidence: []
      };
    }
    if (/改善|向好|强劲|稳健|优秀|领先|充裕|健康|良性|扎实|恶化|承压|乏力|变差|紧张|虚高|全面|显著/.test(txt)) {
      return {
        text: txt, type: "qualitative", verdict: "out_of_scope",
        explain: "这是评价性表述，没有可复算的字段或方向；本报告只核验可计算的财务事实。",
        evidence: []
      };
    }
    return {
      text: txt, type: "unparsed", verdict: "insufficient",
      explain: "未能把这句话对应到三表字段；可换成含具体科目与方向的说法，或点下方结构化问题。",
      evidence: []
    };
  }

  function verifyClaim(raw, packs) {
    const text = String(raw || "").trim();
    const clauses = text.split(/[，,；;。！？!?]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    const out = [];
    const CAUSAL_HEAD = /^(?:这|那|能|可以|是否|就|可见)?(说明|意味着|证明|表明|可见|因此|所以|从而|导致|使得|必然导致)(.*)$/;
    const CAUSAL_MID = /^(.+?)(说明|意味着|证明|表明|导致|使得|必然导致|因此|所以|从而)(.+)$/;

    clauses.forEach(function (c) {
      const head = c.match(CAUSAL_HEAD);
      if (head && out.length && out[out.length - 1].type !== "causal") {
        const prev = out.pop();
        const conclText = head[2].trim();
        const concl = evalProposition(conclText, packs) || {
          text: conclText, type: "unparsed", verdict: "insufficient",
          explain: "结论部分无法对应到可核验字段。", evidence: []
        };
        out.push(prev, concl, {
          text: (prev.raw || prev.text) + " " + head[1] + " " + conclText,
          type: "causal", verdict: "out_of_scope",
          explain: "「" + head[1] + "」表达的是因果或必然关系。本报告只核验报表数字的方向与同期关系："
            + "即使两项本期同向变动，也不能证明因果，更不能证明「一定」；需要业务机制、分项拆解与跨期检验等额外证据。",
          evidence: [].concat(prev.evidence || [], concl.evidence || [])
        });
        return;
      }
      const mid = c.match(CAUSAL_MID);
      if (mid && findMetrics(mid[1]) && (findMetrics(mid[3]) || /一定|必然|肯定|必定/.test(mid[3]))) {
        const p1 = evalProposition(mid[1], packs);
        const p2 = evalProposition(mid[3], packs);
        if (p1 && p2) {
          out.push(p1, p2, {
            text: mid[1].trim() + " " + mid[2] + " " + mid[3].trim(),
            type: "causal", verdict: "out_of_scope",
            explain: "「" + mid[2] + "」表达的是因果或必然关系。本报告只核验报表数字的方向与同期关系："
              + "即使两项本期同向变动，也不能证明因果，更不能证明「一定」；需要业务机制、分项拆解与跨期检验等额外证据。",
            evidence: [].concat(p1.evidence || [], p2.evidence || [])
          });
          return;
        }
      }
      const p = evalProposition(c, packs);
      if (p) out.push(p);
    });

    out.forEach(function (p, i) { p.id = "P" + (i + 1); });
    const counts = { support: 0, refute: 0, insufficient: 0, out_of_scope: 0 };
    out.forEach(function (p) { counts[p.verdict] = (counts[p.verdict] || 0) + 1; });
    return { claim: text, props: out, counts: counts };
  }

  function openClaim(claim) {
    const packs = cmpPacks().length ? cmpPacks() : (S.pack ? [S.pack] : []);
    $("#claimTitle").textContent = "「" + claim + "」";
    const chips = [
      "营业收入没有增长",
      "净利润下降，经营现金流增长",
      "利润增长，说明经营现金流一定增长",
      "应收账款增速快于营业收入"
    ];
    const chipHtml = '<div class="cl-chips"><span>结构化问题（点一下直接核验）：</span>'
      + chips.map(function (c) {
          return '<button class="cl-chip" data-claim-chip="' + esc(c) + '">' + esc(c) + "</button>";
        }).join("") + "</div>";
    if (!packs.length) {
      $("#claimIntro").innerHTML = "先在左侧选一个公司包，再来核验观点。" + chipHtml;
      $("#claimBody").innerHTML = "";
      $("#claimModal").classList.add("on");
      return;
    }
    const ev = verifyClaim(claim, packs);
    S.claimResult = { claim: claim, result: ev, packs: packs.map(function (p) { return p.id; }) };
    $("#claimIntro").innerHTML = "先拆命题，再找证据：在 " + packs.map(function (p) {
      return esc((p.company && (p.company.short || p.company.name)) || p.id);
    }).join(" / ") + " 的年报数字里逐条核验。结果分四类：支持 / 反驳 / 证据不足 / 超出核验范围。"
      + '<div class="cl-counts">'
      + Object.keys(CLAIM_VERDICT).map(function (k) {
          return '<span class="cl-count ' + k + '">' + CLAIM_VERDICT[k] + " " + (ev.counts[k] || 0) + "</span>";
        }).join("") + "</div>" + chipHtml;

    let body = "";
    if (!ev.props.length) {
      body = '<div class="cl-empty"><b>没有识别出可核验的命题。</b>请换成含具体科目与方向的说法，或点上方结构化问题。</div>';
    } else {
      body += ev.props.map(function (p) {
        const vk = p.verdict;
        let h = '<div class="cl-prop cl-' + vk + '"><div class="cl-prop-h">'
          + '<span class="cl-pid">' + esc(p.id) + '</span>'
          + '<span class="cl-verdict cl-v-' + vk + '">' + esc(CLAIM_VERDICT[vk]) + "</span>"
          + '<b class="cl-ptext">' + esc(p.text) + "</b></div>"
          + '<div class="cl-explain">' + esc(p.explain || "") + "</div>";
        if (p.evidence && p.evidence.length) {
          h += '<div class="cl-ev">' + (p.type === "causal" ? '<div class="cl-ev-k">相关数据（仅作同期对照，不构成因果证据）</div>' : "") 
            + p.evidence.map(function (e) {
                const metricBtn = e.metricId && e.formula
                  ? '<button class="cl-a" data-metric="' + esc(e.metricId) + '"'
                    + (e.metricId2 ? ' data-metric2="' + esc(e.metricId2) + '"' : "")
                    + ' data-formula="' + esc(e.formula) + '">怎么算</button>'
                  : "";
                const anchorBtn = e.anchor
                  ? '<button class="cl-a" data-anchor="' + esc(e.anchor) + '">看原文' + (e.page ? " · 第 " + esc(e.page) + " 页" : "") + "</button>"
                  : "";
                return '<div class="cl-item"><div class="cl-t"><b>' + esc(e.company) + " · " + esc(e.label) + "</b></div>"
                  + '<div class="cl-x">' + esc(e.text) + "</div>"
                  + (e.field ? '<div class="cl-field">字段：' + esc(e.field) + "</div>" : "")
                  + (e.formula ? '<div class="cl-formula">公式：' + esc(e.formula) + "</div>" : "")
                  + '<div class="cl-acts">' + anchorBtn + metricBtn + "</div></div>";
              }).join("") + "</div>";
        } else {
          h += '<div class="cl-noev">' + (p.type === "unparsed" ? "未匹配到可核验字段。" : "没有可列示的字段证据。") + "</div>";
        }
        h += "</div>";
        return h;
      }).join("");
      body += '<div class="cl-note">证据只取年报三表与附注原文的两期数字，不做行业比较、不引用外部资料；'
        + "方向由本期对上期算出，金额单位为人民币千元。每个字段都写明「怎么算」与「取了哪一行」。</div>";
      body += '<div class="cl-save"><button class="btn tiny" data-save-claim="1">保存为证据卡</button>'
        + '<span>把问题、判断、数据、公式、原文页码与信息缺口一起保存</span>'
        + '<span id="clSaveMsg" class="cl-save-msg"></span></div>';
    }
    $("#claimBody").innerHTML = body;
    $("#claimModal").classList.add("on");
  }

  async function deletePack(pid) {
    const s = S.samples.find(function (x) { return x.id === pid; });
    if (!s) return;
    if (!window.confirm("删除「" + (s.short || pid) + "」？该报告将从左侧列表移除，解析结果与页面缓存一并清理。")) return;
    const r = await fetch("/api/pack/" + pid, { method: "DELETE" });
    if (!r.ok) {
      const t = await r.json().catch(function () { return {}; });
      window.alert(t.detail || "删除失败");
      return;
    }
    const ci = S.cmp.ids.indexOf(pid);
    if (ci >= 0) S.cmp.ids.splice(ci, 1);
    delete S.cmp.packs[pid];
    await loadSamples();
    if (S.pack && S.pack.id === pid) {
      S.pack = null;
      S.detail = null;
      S.detailCtx = null;
      const first = S.samples.find(function (x) { return x.ready; });
      if (first) { S.cmp.ids = [first.id]; await loadPack(first.id); }
    }
    if (!S.cmp.ids.length) {
      const first = S.samples.find(function (x) { return x.ready; });
      if (first) S.cmp.ids = [first.id];
    }
    renderAll();
  }

  /* ============================================================ 跟着证据读（P1 引导任务 + 证据卡） */
  const CARD_KEY = "fin_evidence_cards_v1";
  function loadCards() {
    try { return JSON.parse(localStorage.getItem(CARD_KEY) || "[]") || []; } catch (e) { return []; }
  }
  function persistCards() {
    try { localStorage.setItem(CARD_KEY, JSON.stringify(S.cards || [])); } catch (e) { /* 本地存储不可用时仅保留内存 */ }
  }
  function saveCard(card) {
    S.cards = S.cards || [];
    S.cards.unshift(card);
    persistCards();
  }
  function deleteCard(id) {
    S.cards = (S.cards || []).filter(function (c) { return c.id !== id; });
    persistCards();
  }
  function cardSnap(sn) {
    if (!sn) return { text: "—（缺字段，无法计算）" };
    return { label: sn.label, text: snapPhrase(sn), anchor: sn.anchor, page: sn.page };
  }
  function readTasks(pack) {
    if (!pack) return [];
    const rev = snapMetric(pack, "is.rev"), npp = snapMetric(pack, "is.np_parent");
    const np = snapMetric(pack, "is.net_profit"), ocf = snapMetric(pack, "cf.ocf");
    const ar = snapMetric(pack, "bs.ar");
    const d = dupont(pack);
    const tAr = turnoverData(pack, "ar", {});
    const cr = snapComputed(pack, "cash_ratio");
    const prov = pack.drilldowns && pack.drilldowns["bs.ar"] && pack.drilldowns["bs.ar"].provision;
    const rateC = prov && prov.cur && prov.cur.total ? prov.cur.total.rate : null;
    const rateP = prov && prov.prev && prov.prev.total ? prov.prev.total.rate : null;
    const ratio = (ocf && np && np.cur) ? ocf.cur / np.cur : null;

    const t1 = {
      id: "T1", title: "利润增长，经营现金流也一定增长吗？", sub: "先分清「一定」与「同期同向」",
      question: "利润增长，经营现金流也一定增长吗？",
      options: [
        { id: "yes", label: "一定增长：利润好，现金流自然好" },
        { id: "no", label: "不一定：同期同向不能证明必然" },
        { id: "unsure", label: "不确定，需要看数据与调节项" }
      ],
      data: [
        { k: "归母净利润（同比）", v: npp ? fmtQian(npp.cur) + " 千元（" + sg(npp.delta) + "）" : "—", note: "利润表「归属于母公司股东的净利润」行", anchor: npp && npp.anchor, page: npp && npp.page },
        { k: "净利润（合并口径，同比）", v: np ? fmtQian(np.cur) + " 千元（" + sg(np.delta) + "）" : "—", note: "利润表「净利润」行", anchor: np && np.anchor, page: np && np.page },
        { k: "经营活动现金流量净额（同比）", v: ocf ? fmtQian(ocf.cur) + " 千元（" + sg(ocf.delta) + "）" : "—", note: "现金流量表「经营活动产生的现金流量净额」行", anchor: ocf && ocf.anchor, page: ocf && ocf.page },
        { k: "净现比（经营净额 ÷ 合并净利润）", v: ratio == null ? "—" : ratio.toFixed(2) + "×", note: "分母用合并净利润，不用归母净利润" }
      ],
      formula: "净利润增速 =（本期 − 上期）÷ 上期；经营现金流增速同理；净现比 = 经营活动现金流量净额 ÷ 净利润（合并口径）",
      metrics: ["is.np_parent", "is.net_profit", "cf.ocf"],
      model: "不一定。本期归母净利润同比 " + (npp ? sg(npp.delta) : "—") + "，合并净利润同比 " + (np ? sg(np.delta) : "—")
        + "，经营活动现金流量净额同比 " + (ocf ? sg(ocf.delta) : "—") + "，两者同期同向增长。"
        + "但同期同向不能证明因果，更不能证明「一定」：利润与现金流的差额由折旧摊销、减值、应收应付、存货等调节项决定，"
        + "本期现金流增长也可能来自应付项目增加等时间差。要判断「利润增长是否带来现金流增长」，需看现金流量表补充资料并做跨期检验。",
      boundary: [
        "同期同向增长不能证明因果关系，也不能证明「一定」。",
        "信息缺口：现金流量表补充资料各调节项、跨期（三年以上）数据；公告与业绩说明会未接入。"
      ],
      sources: [
        npp && npp.anchor ? { label: "合并利润表「归属于母公司股东的净利润」", anchor: npp.anchor, page: npp.page } : null,
        np && np.anchor ? { label: "合并利润表「净利润」", anchor: np.anchor, page: np.page } : null,
        ocf && ocf.anchor ? { label: "合并现金流量表「经营活动产生的现金流量净额」", anchor: ocf.anchor, page: ocf.page } : null
      ].filter(Boolean)
    };

    const arGap = (ar && rev) ? ar.delta - rev.delta : null;
    const t2 = {
      id: "T2", title: "应收增长快于收入，能说明信用政策放宽吗？", sub: "相关不等于因果，先看数据再点原文",
      question: "应收增长快于收入，能说明信用政策放宽吗？",
      options: [
        { id: "yes", label: "能：应收比收入涨得快，就是放宽赊销" },
        { id: "no", label: "不能：只能提示检查信用政策与结算节奏" },
        { id: "unsure", label: "不确定，需要看账龄、收现比与原文" }
      ],
      data: [
        { k: "应收账款（同比）", v: ar ? fmtQian(ar.cur) + " 千元（" + sg(ar.delta) + "）" : "—", note: "资产负债表「应收账款」行", anchor: ar && ar.anchor, page: ar && ar.page },
        { k: "营业收入（同比）", v: rev ? fmtQian(rev.cur) + " 千元（" + sg(rev.delta) + "）" : "—", note: "利润表「营业收入」行（不是营业总收入）", anchor: rev && rev.anchor, page: rev && rev.page },
        { k: "应收增速 − 营业收入增速", v: arGap == null ? "—" : (arGap >= 0 ? "+" : "") + (arGap * 100).toFixed(2) + "pp", note: "仅描述增速差，不直接说明原因" },
        { k: "应收账款周转天数（本期）", v: tAr && tAr.cur ? tAr.cur.days.toFixed(1) + " 天" : "—", note: "两期平均余额口径；上期缺 2021 年末余额，标准模式不计算" },
        { k: "收现比", v: cr ? pct(cr.cur) + "（上期 " + pct(cr.prev) + "）" : "—", note: "销售商品、提供劳务收到的现金 ÷ 营业收入" },
        { k: "坏账计提比例", v: rateC == null ? "—" : pct(rateC) + (rateP != null ? "（上期 " + pct(rateP) + "）" : ""), note: "附注坏账准备合计 ÷ 应收账款原值" }
      ],
      formula: "应收增速 =（本期 − 上期）÷ 上期；收现比 = 销售商品、提供劳务收到的现金 ÷ 营业收入；周转天数 = 365 ÷（营业收入 ÷ 平均应收账款）",
      metrics: ["bs.ar", "is.rev", "cf.cash_sales"],
      model: "不能直接说明。本期应收账款同比 " + (ar ? sg(ar.delta) : "—") + "，营业收入同比 " + (rev ? sg(rev.delta) : "—")
        + (arGap != null ? "，应收增速" + (arGap >= 0 ? "快 " : "慢 ") + Math.abs(arGap * 100).toFixed(2) + " 个百分点" : "")
        + "；收现比 " + (cr ? pct(cr.cur) + "（上期 " + pct(cr.prev) + "）" : "—") + "。"
        + "应收增长快于收入，提示需要检查信用政策和结算节奏；现有证据不能确认公司通过放宽赊销推动增长，"
        + "也不能确认坏账风险上升——还需要前五名客户集中度、逾期账龄明细、期后回款与信用政策原文。",
      boundary: [
        "应收增速快于收入只提示需要检查信用政策与结算节奏，不能单独证明信用政策放宽。",
        "信息缺口：前五名客户集中度、逾期账龄明细、期后回款、信用政策原文；附注未披露的业务解释不写成事实。"
      ],
      sources: [
        ar && ar.anchor ? { label: "合并资产负债表「应收账款」", anchor: ar.anchor, page: ar.page } : null,
        rev && rev.anchor ? { label: "合并利润表「营业收入」", anchor: rev.anchor, page: rev.page } : null
      ].filter(Boolean)
    };

    let t3Data, t3Model, t3Sources;
    if (d && d.cur && !d.cur.missing) {
      const c = d.cur, q = (d.prev && !d.prev.missing) ? d.prev : null;
      const eff = q ? [(c.m - q.m) * q.t * q.l, c.m * (c.t - q.t) * q.l, c.m * c.t * (c.l - q.l)] : null;
      const parts = eff ? [
        { k: "净利率变化对 ROE 的影响", v: pp(eff[0]) },
        { k: "总资产周转率变化对 ROE 的影响", v: pp(eff[1]) },
        { k: "权益乘数变化对 ROE 的影响", v: pp(eff[2]) }
      ] : [];
      const maxPart = eff ? parts.slice().sort(function (a, b) { return Math.abs(parseFloat(b.v)) - Math.abs(parseFloat(a.v)); })[0] : null;
      t3Data = [
        { k: "期末权益口径 ROE", v: pct(c.roe) + (q ? "（上期 " + pct(q.roe) + "，" + pp(c.roe - q.roe) + "）" : ""), note: "归母净利润 ÷ 期末归母权益" },
        { k: "净利率（归母）", v: pct(c.m) + (q ? "（上期 " + pct(q.m) + "）" : ""), note: "归母净利润 ÷ 营业收入" },
        { k: "总资产周转率", v: c.t.toFixed(2) + "×" + (q ? "（上期 " + q.t.toFixed(2) + "×）" : ""), note: "营业收入 ÷ 期末总资产" },
        { k: "权益乘数", v: c.l.toFixed(2) + "×" + (q ? "（上期 " + q.l.toFixed(2) + "×）" : ""), note: "期末总资产 ÷ 期末归母权益" }
      ].concat(parts);
      t3Model = "本期" + c.roeLabel + " " + pct(c.roe) + (q ? "，上期 " + pct(q.roe) + "，变化 " + pp(c.roe - q.roe) : "") + "。"
        + (eff ? "按三因子拆开：净利率变化贡献 " + pp(eff[0]) + "，总资产周转率变化贡献 " + pp(eff[1]) + "，权益乘数变化贡献 " + pp(eff[2])
          + "；影响最大的是「" + (maxPart ? maxPart.k.replace("变化对 ROE 的影响", "") : "—") + "」。" : "")
        + "ROE 是期末权益口径（分子分母成对取数），与券商常用的加权平均 ROE 口径不同；单期变化不能直接外推。"
        + (c.substituted ? "（注意：" + c.notes.join("；") + "）" : "");
      t3Sources = [
        c.npKey === "is.np_parent" && mrow(pack, "is.np_parent") ? { label: "合并利润表「归属于母公司股东的净利润」", anchor: mrow(pack, "is.np_parent").anchor, page: mrow(pack, "is.np_parent").printed || mrow(pack, "is.np_parent").page } : null,
        mrow(pack, "bs.equity_parent") ? { label: "合并资产负债表「归属于母公司股东权益合计」", anchor: mrow(pack, "bs.equity_parent").anchor, page: mrow(pack, "bs.equity_parent").printed || mrow(pack, "bs.equity_parent").page } : null,
        rev ? { label: "合并利润表「营业收入」", anchor: rev.anchor, page: rev.page } : null
      ].filter(Boolean);
    } else {
      t3Data = [{ k: "杜邦分解", v: "—（" + dupontMissingText((d && (d.cur || d.prev)) || {}) + "）" }];
      t3Model = "缺少归母净利润、期末归母权益、营业收入或资产总计，无法计算期末权益口径 ROE；不会用其他字段静默替代。";
      t3Sources = [];
    }
    const t3 = {
      id: "T3", title: "ROE 变化，究竟是哪项因素在影响？", sub: "用杜邦分解把回报率拆成三因子",
      question: "ROE 变化，究竟是哪项因素在影响？",
      options: [
        { id: "profit", label: "净利率变化" },
        { id: "turn", label: "总资产周转率变化" },
        { id: "lev", label: "权益乘数（杠杆）变化" },
        { id: "unsure", label: "不确定，需要拆开算" }
      ],
      data: t3Data,
      formula: "期末权益口径 ROE = 净利率（归母净利润 ÷ 营业收入）× 总资产周转率（营业收入 ÷ 期末总资产）× 权益乘数（期末总资产 ÷ 期末归母权益）",
      metrics: ["is.np_parent", "is.rev", "bs.equity_parent", "bs.assets_total"],
      model: t3Model,
      boundary: [
        "ROE 为期末权益口径，年报只给两期，取不到平均权益，与加权平均 ROE 会有差异。",
        "信息缺口：加权平均净资产收益率（年报可能披露于主要会计数据）、分红与回购对权益的影响、三年以上趋势数据。"
      ],
      sources: t3Sources
    };
    return [t1, t2, t3];
  }

  function readStepLabels() {
    return ["先作判断", "看数据", "点原文", "查公式", "修正判断", "保存证据卡"];
  }
  function readTaskOf(pack) {
    const tasks = readTasks(pack);
    return tasks.find(function (t) { return t.id === S.read.taskId; }) || null;
  }
  function readChoiceLabel(task, id) {
    const o = (task.options || []).find(function (x) { return x.id === id; });
    return o ? o.label : "未选择";
  }
  function readCardPreview(pack, task) {
    const initial = readChoiceLabel(task, S.read.initChoice);
    const finalC = readChoiceLabel(task, S.read.finalChoice);
    return {
      id: "card-" + Date.now(),
      kind: "task", packId: pack.id, company: cmpName(pack), report: pack.report && pack.report.title,
      taskId: task.id, question: task.question,
      initialChoice: initial, finalChoice: finalC,
      judgment: "初始判断：" + initial + "；修正后判断：" + finalC,
      modelAnswer: task.model,
      data: (task.data || []).map(function (x) { return x.k + "：" + x.v + (x.note ? "（" + x.note + "）" : ""); }),
      formula: task.formula,
      sources: task.sources || [],
      boundary: task.boundary || [],
      createdAt: new Date().toLocaleString("zh-CN")
    };
  }

  function saveTaskCard() {
    const pack = S.pack;
    const task = readTaskOf(pack);
    if (!pack || !task) return;
    if (!S.read.initChoice || !S.read.finalChoice) {
      window.alert("请先完成「先作判断」与「修正判断」两步，再保存证据卡。");
      return;
    }
    saveCard(readCardPreview(pack, task));
    S.read.step = 6;
    renderRead();
  }

  function saveClaimCard() {
    const cr = S.claimResult;
    if (!cr) return;
    const ev = cr.result;
    const pack = S.pack || cmpPacks()[0] || null;
    const data = [];
    const sources = [];
    const boundary = [];
    ev.props.forEach(function (p) {
      data.push(p.id + " " + p.text + " → " + CLAIM_VERDICT[p.verdict] + "：" + p.explain);
      if (p.verdict === "out_of_scope") boundary.push(p.id + "：" + p.explain);
      (p.evidence || []).forEach(function (e) {
        data.push(e.label + "：" + e.text + (e.field ? "（" + e.field + "）" : ""));
        if (e.anchor) {
          if (!sources.some(function (s) { return s.anchor === e.anchor && s.company === e.company; })) {
            sources.push({ label: e.company + " · " + e.label, anchor: e.anchor, page: e.page, company: e.company });
          }
        }
      });
    });
    if (!boundary.length) boundary.push("证据只覆盖年报三表与附注两期数字；行业数据、公告与业绩说明会未接入。");
    saveCard({
      id: "card-" + Date.now(), kind: "claim",
      packId: pack ? pack.id : "", company: pack ? cmpName(pack) : "", report: pack && pack.report ? pack.report.title : "",
      question: cr.claim,
      judgment: "核验结果：" + Object.keys(CLAIM_VERDICT).filter(function (k) { return ev.counts[k]; })
        .map(function (k) { return CLAIM_VERDICT[k] + " " + ev.counts[k]; }).join(" / "),
      modelAnswer: "",
      data: data, formula: (ev.props.find(function (p) { return p.evidence && p.evidence.length; }) || {}).evidence
        ? ev.props.filter(function (p) { return p.evidence && p.evidence.length; }).map(function (p) {
            return p.text + "：" + (p.evidence[0].formula || "");
          }).join("；") : "见各命题证据字段与公式",
      sources: sources, boundary: boundary,
      createdAt: new Date().toLocaleString("zh-CN")
    });
    const msg = document.getElementById("clSaveMsg");
    if (msg) msg.textContent = "已保存证据卡（共 " + (S.cards || []).length + " 张），可点顶部「导出证据卡」导出。";
  }

  function cardsHTML() {
    const cards = S.cards || [];
    let h = '<section class="fin-card read-cards"><div class="fin-h"><h2>已保存的证据卡</h2>'
      + '<span>' + cards.length + ' 张 · 保存在本机浏览器</span></div>';
    if (!cards.length) {
      h += '<div class="dt-miss">还没有保存的证据卡。走完任一任务的第 6 步，或在观点核验里点「保存为证据卡」。</div></section>';
      return h;
    }
    h += '<div class="card-list">' + cards.map(function (c) {
      return '<div class="ecard"><div class="ecard-h"><span class="ecard-kind">' + (c.kind === "claim" ? "观点核验" : "阅读任务") + "</span>"
        + '<b>' + esc(c.question) + "</b>"
        + '<button class="btn tiny" data-delcard="' + esc(c.id) + '">删除</button></div>'
        + '<div class="ecard-meta">' + esc(c.company || "") + (c.report ? " · " + esc(c.report) : "") + " · " + esc(c.createdAt || "") + "</div>"
        + '<div class="ecard-sec"><span>判断</span><p>' + esc(c.judgment || "") + "</p></div>"
        + (c.modelAnswer ? '<div class="ecard-sec"><span>参考结论</span><p>' + esc(c.modelAnswer) + "</p></div>" : "")
        + '<div class="ecard-sec"><span>数据</span><ul>' + (c.data || []).slice(0, 8).map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div>"
        + '<div class="ecard-sec"><span>公式</span><p>' + esc(c.formula || "") + "</p></div>"
        + '<div class="ecard-sec"><span>原文页码</span><div class="ecard-src">' + ((c.sources || []).length
          ? c.sources.map(function (s) {
              return '<button class="btn tiny" data-anchor="' + esc(s.anchor) + '">' + esc(s.label || "原文") + " · 第 " + esc(s.page || "") + " 页</button>";
            }).join("")
          : "—") + "</div></div>"
        + '<div class="ecard-sec"><span>信息缺口 / 边界</span><ul>' + (c.boundary || []).map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div>"
        + "</div>";
    }).join("") + "</div>"
      + '<div class="read-cards-foot"><button class="btn solid" data-export-cards="1">导出证据卡（含问题→判断→数据→公式→原文页码→信息缺口）</button></div>'
      + "</section>";
    return h;
  }

  function renderRead() {
    const pack = S.pack;
    if (!pack) {
      $("#center").innerHTML = '<div class="hero"><div class="hero-kicker">跟着证据读</div>'
        + '<h1 class="hero-t">看懂财报，<br>更要查得回去。</h1>'
        + '<p class="hero-p">用报表、附注和可复算公式，验证你的财务判断。先在左侧选一份公司包。</p></div>';
      return;
    }
    const tasks = readTasks(pack);
    const task = readTaskOf(pack);
    let h = '<div class="task-head read-head">'
      + '<div class="th-meta"><span class="th-no">跟着证据读</span>'
      + '<span class="th-sub">' + esc(cmpName(pack)) + " · " + esc(pack.report.title) + "</span></div>"
      + '<h1 class="th-q">看懂财报，更要查得回去。</h1>'
      + '<p class="th-why">用报表、附注和可复算公式，验证你的财务判断。'
      + (task ? "当前任务：" + esc(task.title) : "选一个任务，按六步走完：先作判断 → 看数据 → 点原文 → 查公式 → 修正判断 → 保存证据卡。") + "</p>"
      + '<div class="th-scope">◈ ' + (pack.periods ? pack.periods.cur + " / " + pack.periods.prev : "本期 / 上期")
      + "　·　合并口径　·　人民币千元　·　解析台与财务数据分析保留为支撑工具</div></div>";

    if (!task) {
      h += '<div class="read-tasks">' + tasks.map(function (t, i) {
        return '<button class="read-task" data-read-task="' + esc(t.id) + '">'
          + '<span class="rt-no">0' + (i + 1) + '</span><span class="rt-body"><b>' + esc(t.title) + "</b>"
          + '<em>' + esc(t.sub) + '</em><span class="rt-path">先作判断 → 看数据 → 点原文 → 查公式 → 修正判断 → 保存证据卡</span></span></button>';
      }).join("") + "</div>"
        + '<div class="fin-note read-note">每个任务只有一条路径，走完会把「问题、判断、数据、公式、原文页码、信息缺口」保存成一张证据卡。'
        + "不想从任务开始？顶部观点检索框可以直接输入一句话核验；解析台与财务数据分析在顶部切换。</div>";
    } else {
      const labels = readStepLabels();
      const step = S.read.step || 1;
      h += '<div class="read-run"><div class="read-run-top"><button class="btn tiny" data-read-back="1">← 返回三个任务</button>'
        + '<b>' + esc(task.title) + '</b></div>'
        + '<div class="read-steps">' + labels.map(function (lb, i) {
          const n = i + 1;
          return '<div class="rstep' + (n === step ? " on" : n < step ? " done" : "") + '">'
            + '<span>' + n + '</span><em>' + esc(lb) + "</em></div>";
        }).join("") + "</div>";

      h += '<div class="read-panel">';
      if (step === 1) {
        h += '<div class="rp-k">第 1 步 · 先作判断</div><p class="rp-q">' + esc(task.question) + "</p>"
          + '<div class="rp-opts">' + task.options.map(function (o) {
            return '<button class="rp-opt' + (S.read.initChoice === o.id ? " on" : "") + '" data-read-opt="init" data-opt="' + esc(o.id) + '">' + esc(o.label) + "</button>";
          }).join("") + "</div>"
          + (S.read.initChoice ? '<div class="rp-note">已记录你的初步判断：' + esc(readChoiceLabel(task, S.read.initChoice)) + "。下一步用报表数字核对。</div>" : '<div class="rp-note">先凭直觉选一个，后面可以修正。</div>');
      } else if (step === 2) {
        h += '<div class="rp-k">第 2 步 · 看数据</div><p class="rp-q">以下数字全部来自这份年报的三表与附注，可直接复算。</p>'
          + '<table class="dt-tbl an-tbl"><thead><tr><th>指标</th><th>本期 / 数值</th><th>取数与说明</th></tr></thead><tbody>'
          + task.data.map(function (x) {
              return "<tr><td>" + esc(x.k) + '</td><td class="n"><b>' + esc(x.v) + "</b></td><td class=\"an-note\">" + esc(x.note || "")
                + (x.anchor ? ' <button class="btn tiny" data-anchor="' + esc(x.anchor) + '">看原文</button>' : "") + "</td></tr>";
            }).join("") + "</tbody></table>"
          + '<div class="rp-note">看到数字先别下结论：注意哪些是同期同向、哪些只是相关。下一步去原文核对。</div>';
      } else if (step === 3) {
        h += '<div class="rp-k">第 3 步 · 点原文</div><p class="rp-q">打开年报对应页，核对字段与金额是否一致。</p>'
          + '<div class="rp-srcs">' + (task.sources.length ? task.sources.map(function (s) {
              return '<div class="rp-src"><span>' + esc(s.label) + " · 第 " + esc(s.page || "") + " 页</span>"
                + '<button class="btn tiny" data-anchor="' + esc(s.anchor) + '">点开原文</button></div>';
            }).join("") : '<div class="dt-miss">这一任务涉及的行未解析到锚点，无法打开原文；请人工核对。</div>') + "</div>"
          + '<div class="rp-note">右侧会打开原文页并高亮到具体行；PDF 页序与印刷页码都会标出。</div>';
      } else if (step === 4) {
        h += '<div class="rp-k">第 4 步 · 查公式</div><p class="rp-q">公式与取数字段如下，点指标可看「怎么算」和「取了哪一行」。</p>'
          + '<div class="rp-formula">' + esc(task.formula) + "</div>"
          + '<div class="fin-cal">' + (task.metrics || []).map(function (id) { return metricChip(pack, id); }).join("") + "</div>"
          + '<div class="rp-note">同一指标在所有页面绑定同一个字段：营业收入取「营业收入」行，营业总收入取「营业总收入」行；归母净利润取「归属于母公司股东的净利润」行，缺字段不静默替代。</div>';
      } else if (step === 5) {
        h += '<div class="rp-k">第 5 步 · 修正判断</div><p class="rp-q">看完数据、原文与公式后，再选一次。</p>'
          + '<div class="rp-opts">' + task.options.map(function (o) {
            return '<button class="rp-opt' + (S.read.finalChoice === o.id ? " on" : "") + '" data-read-opt="final" data-opt="' + esc(o.id) + '">' + esc(o.label) + "</button>";
          }).join("") + "</div>";
        if (S.read.finalChoice) {
          h += '<div class="rp-compare"><div><span>初始判断</span><b>' + esc(readChoiceLabel(task, S.read.initChoice)) + "</b></div>"
            + '<div><span>修正后判断</span><b>' + esc(readChoiceLabel(task, S.read.finalChoice)) + "</b></div></div>"
            + '<div class="rp-model"><div class="rp-k">参考结论（有证据与边界）</div><p>' + esc(task.model) + "</p>"
            + '<div class="rp-bound"><b>信息缺口 / 判断边界</b><ul>' + task.boundary.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div></div>";
        } else {
          h += '<div class="rp-note">选完后会显示参考结论与信息缺口，你可以对照自己的判断。</div>';
        }
      } else {
        const card = readCardPreview(pack, task);
        const saved = (S.cards || []).some(function (c) {
          return c.kind === "task" && c.packId === card.packId && c.taskId === card.taskId && c.initialChoice === card.initialChoice && c.finalChoice === card.finalChoice;
        });
        h += '<div class="rp-k">第 6 步 · 保存证据卡</div><p class="rp-q">这张卡会保存：问题 → 判断 → 数据 → 公式 → 原文页码 → 信息缺口。</p>'
          + '<div class="ecard ecard-preview"><div class="ecard-h"><span class="ecard-kind">阅读任务</span><b>' + esc(card.question) + "</b></div>"
          + '<div class="ecard-sec"><span>判断</span><p>' + esc(card.judgment) + "</p></div>"
          + '<div class="ecard-sec"><span>数据</span><ul>' + card.data.slice(0, 8).map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div>"
          + '<div class="ecard-sec"><span>公式</span><p>' + esc(card.formula) + "</p></div>"
          + '<div class="ecard-sec"><span>原文页码</span><div class="ecard-src">' + card.sources.map(function (s) {
              return '<button class="btn tiny" data-anchor="' + esc(s.anchor) + '">' + esc(s.label) + " · 第 " + esc(s.page || "") + " 页</button>";
            }).join("") + "</div></div>"
          + '<div class="ecard-sec"><span>信息缺口 / 边界</span><ul>' + card.boundary.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div></div>"
          + '<div class="rp-actions"><button class="btn solid" data-save-taskcard="1">' + (saved ? "已保存 · 再存一张" : "保存证据卡") + "</button>"
          + (saved ? '<span class="rp-saved">已保存到下方「已保存的证据卡」。</span>' : "") + "</div>";
      }
      h += "</div>";
      h += '<div class="read-nav">'
        + '<button class="btn ghost" data-read-step="-1"' + (step <= 1 ? " disabled" : "") + ">上一步</button>"
        + (step < 6
          ? '<button class="btn solid" data-read-step="1"' + ((step === 1 && !S.read.initChoice) || (step === 5 && !S.read.finalChoice) ? " disabled" : "") + ">下一步</button>"
          : '<button class="btn ghost" data-read-back="1">完成，返回任务列表</button>')
        + "</div></div>";
    }
    h += cardsHTML();
    $("#center").innerHTML = h;
  }

  /* ============================================================ 导出 */
  function exportEvidenceCards() {
    const cards = S.cards || [];
    if (!cards.length) {
      window.alert("还没有保存证据卡。请先在观点核验里点「保存为证据卡」，再导出。");
      return;
    }
    const ts = new Date().toLocaleString("zh-CN");
    let h = '<div class="p-cover"><div class="p-eyebrow">财报证据阅读器 · 证据卡</div>'
      + '<div class="p-title">证据链：问题 → 判断 → 数据 → 公式 → 原文页码 → 信息缺口</div>'
      + '<div class="p-meta"><div>证据卡数量：<b>' + cards.length + "</b></div>"
      + '<div>导出时间：<b>' + ts + "</b></div>"
      + '<div>说明：<b>只引用年报三表、附注原文与可复算公式；不构成投资建议</b></div></div></div>';
    cards.forEach(function (c, i) {
      h += '<div class="p-section"><div class="p-section-title">证据卡 ' + (i + 1) + " · " + esc(c.kind === "claim" ? "观点核验" : "阅读任务") + "</div>"
        + '<div class="p-card">'
        + '<div class="p-row"><span>公司 / 报告</span><span class="p-v">' + esc(c.company || "") + (c.report ? " · " + esc(c.report) : "") + "</span></div>"
        + '<div class="p-row"><span>问题</span><span class="p-v">' + esc(c.question || "") + "</span></div>"
        + '<div class="p-row"><span>判断</span><span class="p-v">' + esc(c.judgment || "") + "</span></div>"
        + (c.modelAnswer ? '<div class="p-row"><span>参考结论</span><span class="p-v">' + esc(c.modelAnswer) + "</span></div>" : "")
        + '<div class="p-row"><span>数据</span><span class="p-v">' + (c.data || []).map(esc).join("<br>") + "</span></div>"
        + '<div class="p-row"><span>公式</span><span class="p-v">' + esc(c.formula || "") + "</span></div>"
        + '<div class="p-row"><span>原文页码</span><span class="p-v">' + ((c.sources || []).length
          ? c.sources.map(function (s) { return esc(s.label || "") + " · 第 " + esc(s.page || "") + " 页"; }).join("<br>") : "—") + "</span></div>"
        + '<div class="p-row"><span>信息缺口 / 边界</span><span class="p-v">' + (c.boundary || []).map(esc).join("<br>") + "</span></div>"
        + '<div class="p-row"><span>保存时间</span><span class="p-v">' + esc(c.createdAt || "") + "</span></div>"
        + "</div></div>";
    });
    h += '<div class="p-foot"><b>说明</b><br>1. 证据卡由用户在本机保存，导出内容与保存内容一致。<br>'
      + "2. 金额单位为人民币千元；公式与字段绑定关系以卡内记录为准。<br>"
      + "3. 解析与 OCR 结果均需人工复核；勾稽通过不等于全部字段识别正确。<br>"
      + "4. 本工具仅用于公开信息核验与学习，不构成投资建议。生成时间 " + esc(ts) + "。</div>";
    $("#printSheet").innerHTML = h;
    setTimeout(function () { window.print(); }, 60);
  }

  /* ============================================================ 渲染入口 */
  function renderAll() {
    renderShell();
    renderLeft();
    renderTabs();
    if (S.view === "finance") renderFinance();
    else if (S.view === "read") renderRead();
    else if (S.cmp.ids.length >= 2) renderCompare();
    else renderParse();
    if (typeof setRTab === "function") setRTab(S.rtab);
    if (S.pdf.page) renderPage();
    if (S.view === "parse" && S.mode === "" && S.cmp.ids.length < 2 && S.detail) openDetail(S.detail, true);
  }

  function switchView(v) {
    if (v !== S.view) {
      if (S.detailCtx) { S.pdf.anchor = null; S.pdf.page = null; }
      S.detailCtx = null;
      S.detail = null;
      $("#viewer").classList.remove("open", "expanded");
      $("#viewScrim").classList.remove("on");
      $("#expandScrim").classList.remove("on");
      document.body.classList.remove("expanded");
    }
    S.view = v;
    S.mode = "";
    renderAll();
    $("#center").scrollTop = 0;
  }
  function switchPack(pid) {
    return loadPack(pid).then(function () {
      S.read = { taskId: null, step: 1, initChoice: null, finalChoice: null };
      renderAll();
      $("#center").scrollTop = 0;
    });
  }

  /* 左栏点公司包：选中/取消；两家以上自动进入并排三表 */
  async function pickPack(pid) {
    const i = S.cmp.ids.indexOf(pid);
    if (i >= 0) {
      if (S.cmp.ids.length === 1) return;
      S.cmp.ids.splice(i, 1);
    } else {
      if (S.cmp.ids.length >= 5) { S.cmp.note = "最多同时选 5 份，先取消一份再选。"; renderAll(); return; }
      S.cmp.ids.push(pid);
    }
    S.cmp.note = "";
    const primary = S.cmp.ids[S.cmp.ids.length - 1];
    if (S.cmp.ids.length >= 2) {
      S.detail = null; S.detailCtx = null;
      $("#viewer").classList.remove("open", "expanded");
      $("#viewScrim").classList.remove("on");
      $("#expandScrim").classList.remove("on");
      document.body.classList.remove("expanded");
      await Promise.all(S.cmp.ids.map(async function (id) {
        if (S.cmp.packs[id]) return;
        try {
          const r = await fetch("/api/pack/" + id);
          if (r.ok) S.cmp.packs[id] = await r.json();
        } catch (e) { /* 单个包失败时表内显示 — */ }
      }));
      if (S.cmp.packs[primary]) S.pack = S.cmp.packs[primary];
      const loaded = S.cmp.ids.filter(function (id) { return !!S.cmp.packs[id]; });
      if (loaded.length < S.cmp.ids.length) S.cmp.ids = loaded;
      if (!S.pack || S.pack.id !== primary) S.pack = S.cmp.packs[S.cmp.ids[0]] || S.pack;
      renderAll();
      $("#center").scrollTop = 0;
    } else {
      await switchPack(primary);
    }
  }

  /* ============================================================ 事件 */
  function bind() {
    document.addEventListener("click", function (ev) {
      const t = ev.target;
      const v = t.closest("[data-view]");
      if (v) { switchView(v.getAttribute("data-view")); return; }
      const md = t.closest("[data-mode]");
      if (md) {
        S.mode = md.getAttribute("data-mode");
        S.detail = null; S.detailCtx = null;
        renderAll(); $("#center").scrollTop = 0; return;
      }
      const cgo = t.closest("[data-cmp-row]");
      if (cgo) { openCmpDetail(cgo.getAttribute("data-cmp-row")); return; }
      const cmd = t.closest("[data-cmpmode]");
      if (cmd) { S.cmp.mode = cmd.getAttribute("data-cmpmode"); renderCompare(); return; }
      const dpk = t.closest("[data-delpack]");
      if (dpk) { deletePack(dpk.getAttribute("data-delpack")); return; }
      const pk = t.closest("[data-pack]");
      if (pk) { pickPack(pk.getAttribute("data-pack")); return; }
      if (t.closest("#btnUpload") || t.closest("#btnUpload2")) { openUpload(); return; }
      const st = t.closest("[data-stmt]");
      if (st) {
        S.stmt = st.getAttribute("data-stmt");
        if (S.cmp.ids.length >= 2) renderCompare(); else renderParse();
        return;
      }
      const rel = t.closest("[data-related]");
      if (rel) {
        const rk = rel.getAttribute("data-related");
        if (S.pack.drilldowns && S.pack.drilldowns[rk]) { openDetail(rk); return; }
        openAnchor(rel.getAttribute("data-anchor")); return;
      }
      if (t.closest("[data-expand]")) { toggleExpand(); return; }
      if (t.id === "expandScrim") { toggleExpand(false); return; }
      if (t.closest("[data-closeview]")) {
        toggleExpand(false);
        $("#viewer").classList.remove("open");
        $("#viewer").style.setProperty("--vd-top", "0px");
        $("#viewer").style.setProperty("--vd-right", "0px");
        $("#viewScrim").classList.remove("on"); return;
      }
      if (t.id === "viewScrim") { $("#viewer").classList.remove("open"); $("#viewScrim").classList.remove("on"); return; }
      if (t.closest("#railToggle")) { $(".rail-left").classList.toggle("open"); return; }
      const vt = t.closest("[data-rtab]");
      if (vt) { setRTab(vt.getAttribute("data-rtab")); if (S.rtab === "page") renderPage(); return; }
      if (t.closest("[data-rtab2]")) { setRTab("page"); renderPage(); return; }
      const rw = t.closest("[data-row]");
      if (rw) { S.detailCtx = null; openDetail(rw.getAttribute("data-row")); return; }
      const an = t.closest("[data-anchor]");
      if (an) {
        const cm = $("#claimModal"); if (cm) cm.classList.remove("on");
        openAnchor(an.getAttribute("data-anchor")); return;
      }
      const ca = t.closest("[data-cmp-anchor]");
      if (ca) {
        const parts = ca.getAttribute("data-cmp-anchor").split("|");
        const pk = S.cmp.packs[parts[0]] || (S.pack && S.pack.id === parts[0] ? S.pack : null);
        if (pk && parts[1]) { S.detailCtx = pk; openAnchor(parts[1]); }
        return;
      }
      const cq = t.closest("[data-causepage]");
      if (cq) {
        openCausePage(cq.getAttribute("data-causepack"), +cq.getAttribute("data-causepage"));
        return;
      }
      const rtask = t.closest("[data-read-task]");
      if (rtask) { S.read = { taskId: rtask.getAttribute("data-read-task"), step: 1, initChoice: null, finalChoice: null }; renderRead(); $("#center").scrollTop = 0; return; }
      const rback = t.closest("[data-read-back]");
      if (rback) { S.read = { taskId: null, step: 1, initChoice: null, finalChoice: null }; renderRead(); $("#center").scrollTop = 0; return; }
      const rstep = t.closest("[data-read-step]");
      if (rstep) {
        if (rstep.disabled) return;
        S.read.step = Math.min(6, Math.max(1, (S.read.step || 1) + (+rstep.getAttribute("data-read-step"))));
        renderRead(); $("#center").scrollTop = 0; return;
      }
      const ropt = t.closest("[data-read-opt]");
      if (ropt) {
        const kind = ropt.getAttribute("data-read-opt");
        S.read[kind === "init" ? "initChoice" : "finalChoice"] = ropt.getAttribute("data-opt");
        renderRead(); return;
      }
      if (t.closest("[data-save-taskcard]")) { saveTaskCard(); return; }
      const dcd = t.closest("[data-delcard]");
      if (dcd) { deleteCard(dcd.getAttribute("data-delcard")); renderRead(); return; }
      if (t.closest("[data-export-cards]")) { exportEvidenceCards(); return; }
      const apx = t.closest("[data-approx]");
      if (apx) { S.approx = !S.approx; renderAll(); return; }
      const expS = t.closest("[data-export]");
      if (expS) { exportPrint(); return; }
      const mtr = t.closest("[data-metric]");
      if (mtr) { openMetric(mtr.getAttribute("data-metric"), mtr.getAttribute("data-formula"), mtr.getAttribute("data-metric2")); return; }
      const cl = t.closest("[data-close]");
      if (cl) { closeModal(cl.getAttribute("data-close")); return; }
    });

    bindViewerDrag();
    $("#vZoomIn").addEventListener("click", function () { setZoom(1.28); });
    $("#vZoomOut").addEventListener("click", function () { setZoom(1 / 1.28); });
    $("#vPrev").addEventListener("click", function () { turnPage(-1); });
    $("#vNext").addEventListener("click", function () { turnPage(1); });
    $("#vExpand").addEventListener("click", function () {
      $("#viewer").classList.toggle("expanded");
      $("#vExpand").textContent = $("#viewer").classList.contains("expanded") ? "收起" : "全屏";
      setTimeout(fitZoom, 60);
    });

    const dz = $("#dropzone");
    if (dz) {
      dz.addEventListener("click", function () {
        if (UP_BUSY) return;
        if (S.uploaded >= S.uploadLimit) { uploadFullNotice(); return; }
        $("#fileInput").click();
      });
      ["dragenter", "dragover"].forEach(function (e) {
        dz.addEventListener(e, function (ev) { ev.preventDefault(); dz.classList.add("drag"); });
      });
      ["dragleave", "drop"].forEach(function (e) {
        dz.addEventListener(e, function (ev) { ev.preventDefault(); dz.classList.remove("drag"); });
      });
      dz.addEventListener("drop", function (ev) {
        if (UP_BUSY) return;
        if (S.uploaded >= S.uploadLimit) { uploadFullNotice(); return; }
        const fs = ev.dataTransfer && ev.dataTransfer.files;
        if (fs && fs.length) doUpload(fs);
      });
      $("#fileInput").addEventListener("change", function (ev) {
        const fs = ev.target.files;
        if (fs && fs.length) doUpload(fs);
        ev.target.value = "";
      });
    }

    $("#center").addEventListener("scroll", function () {
      const pane = $("#center");
      const steps = $$(".step", pane);
      if (!steps.length) return;
      const top = pane.scrollTop + 90;
      let idx = 0;
      steps.forEach(function (s, i) { if (s.offsetTop <= top) idx = i; });
      $$(".snav").forEach(function (b, i) { b.classList.toggle("active", i === idx); });
    }, { passive: true });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        toggleExpand(false);
        closeModal("uploadModal");
      }
    });
  }

  /* ============================================================ 导出 */
  function exportPrint() {
    if (!S.pack) return;
    const p = S.pack;
    const ts = new Date().toLocaleString("zh-CN");
    let h = '<div class="p-cover"><div class="p-eyebrow">财报证据阅读器 · 解析报告</div>'
      + '<div class="p-title">' + esc(p.company.name) + "</div>"
      + '<div class="p-sub">' + esc(p.report.title) + "　｜　" + esc(p.company.code || "") + "</div>"
      + '<div class="p-meta"><div>PDF 页数：<b>' + p.report.pdfPages + "</b></div>"
      + '<div>解析时间：<b>' + ts + "</b></div>"
      + '<div>勾稽：<b>' + p.parse.recon.filter(function (r) { return r.ok; }).length + "/" + p.parse.recon.length + "</b></div>"
      + '<div>低置信度：<b>' + p.parse.lowConfidence.length + "</b></div></div></div>";

    h += '<div class="p-summary"><div class="p-summary-h">解析口径</div>'
      + '<div class="p-sum-row"><span class="p-sum-no">◈</span><span class="p-sum-topic">'
      + esc((p.periods ? p.periods.cur + " / " + p.periods.prev : "本期 / 上期")) + "　·　合并口径　·　人民币千元</span></div></div>";

    ["bs", "is", "cf"].forEach(function (k) {
      const d = p.statements[k];
      if (!d) return;
      h += '<div class="p-section"><div class="p-section-title">' + esc(STATEMENT_NAME[k]) + "</div>"
        + '<div class="p-card"><div class="p-card-h">科目 · 本期 / 上期（人民币千元）</div>'
        + d.rows.map(function (r) {
            return '<div class="p-row"><span>' + esc(r.name) + "</span><span class=\"p-v\">"
              + (r.cur == null ? "—" : fmtQian(r.cur)) + " / " + (r.prev == null ? "—" : fmtQian(r.prev)) + "</span></div>";
          }).join("") + "</div></div>";
    });

    const rcStrict = p.parse.recon.filter(function (r) { return r.status === "严格一致"; }).length;
    const rcTol = p.parse.recon.filter(function (r) { return r.status === "容差内通过"; }).length;
    h += '<div class="p-foot"><b>说明</b><br>1. 本报告由自动解析生成，科目映射带置信度；低置信度科目需人工复核。<br>'
      + "2. 金额已统一换算为人民币千元，原始单位见各页表头。<br>"
      + "3. 勾稽结果：严格一致 " + rcStrict + " 条、容差内通过 " + rcTol + " 条、不一致 "
      + p.parse.recon.filter(function (r) { return r.status === "不一致"; }).length + " 条、缺数据未校验 "
      + p.parse.recon.filter(function (r) { return r.status === "缺数据未校验"; }).length
      + " 条；这些勾稽关系未发现异常，但不能保证全部字段识别正确。<br>"
      + "4. 三表为图片页时由 OCR 识别，结果需人工复核；本报告不含观点核验与证据卡。<br>"
      + "5. 本工具仅用于公开信息核验与学习，不构成投资建议。生成时间 " + esc(ts) + "。</div>";

    const css = [
      "* { box-sizing: border-box; }",
      "body { margin: 0; background: #f5f5f7; color: #1d1d1f; font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Helvetica Neue', 'Microsoft YaHei', sans-serif; font-size: 12px; line-height: 1.65; -webkit-font-smoothing: antialiased; }",
      ".report-bar { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 24px; background: rgba(255,255,255,.92); border-bottom: 1px solid #e8e8ed; -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); }",
      ".report-bar b { font-size: 12px; font-weight: 600; }",
      ".report-bar button { height: 30px; padding: 0 16px; border: 0; border-radius: 999px; background: #0071e3; color: #fff; font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; }",
      ".report-bar button:hover { background: #0077ed; }",
      ".print-sheet { max-width: 880px; margin: 24px auto 56px; padding: 40px 44px 48px; background: #fff; border: 1px solid #e8e8ed; border-radius: 14px; box-shadow: 0 8px 30px -18px rgba(0,0,0,.18); }",
      ".p-cover { border-bottom: 2px solid #1d1d1f; padding-bottom: 24px; margin-bottom: 22px; }",
      ".p-eyebrow { font-size: 9px; letter-spacing: .2em; color: #6e6e73; }",
      ".p-title { font-size: 30px; font-weight: 650; letter-spacing: -.01em; margin: 10px 0 6px; line-height: 1.25; }",
      ".p-sub { font-size: 12px; color: #424245; }",
      ".p-meta { margin-top: 16px; display: grid; grid-template-columns: repeat(2,1fr); gap: 8px 32px; font-size: 11px; color: #424245; }",
      ".p-meta div { border-bottom: 1px solid #d2d2d7; padding-bottom: 6px; }",
      ".p-meta b { color: #1d1d1f; font-weight: 600; font-variant-numeric: tabular-nums; }",
      ".p-summary { margin: 18px 0 8px; border-top: 1.5px solid #1d1d1f; }",
      ".p-summary-h { font-size: 10px; letter-spacing: .14em; color: #424245; padding: 8px 0 6px; border-bottom: 1px solid #86868b; }",
      ".p-sum-row { display: grid; grid-template-columns: 20px 1fr; gap: 6px; padding: 8px 0; border-bottom: 1px dotted #d2d2d7; font-size: 11px; }",
      ".p-sum-no { color: #6e6e73; }",
      ".p-sum-topic { font-weight: 600; }",
      ".p-section { margin-top: 24px; }",
      ".p-section-title { font-size: 16px; font-weight: 650; border-left: 3px solid #1d1d1f; padding-left: 10px; margin-bottom: 10px; }",
      ".p-card { border: 1px solid #e8e8ed; border-radius: 8px; padding: 4px 14px; }",
      ".p-card-h { font-size: 10px; letter-spacing: .06em; color: #6e6e73; padding: 10px 0 6px; border-bottom: 1px solid #d2d2d7; }",
      ".p-row { display: grid; grid-template-columns: 1fr auto; gap: 24px; font-size: 11.5px; padding: 7px 0; border-bottom: 1px solid #f0f0f2; }",
      ".p-row:last-child { border-bottom: 0; }",
      ".p-v { font-family: 'SF Mono', ui-monospace, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; white-space: nowrap; }",
      ".p-foot { margin-top: 26px; border-top: 1px solid #86868b; padding-top: 12px; font-size: 10px; color: #424245; line-height: 1.75; }",
      "@media print {",
      "  @page { size: A4; margin: 15mm 14mm; }",
      "  body { background: #fff; }",
      "  .report-bar { display: none !important; }",
      "  .print-sheet { max-width: none; margin: 0; padding: 0; border: 0; border-radius: 0; box-shadow: none; }",
      "  .p-cover { padding-bottom: 9mm; margin-bottom: 7mm; }",
      "  .p-title { font-size: 25pt; margin: 3mm 0 2mm; }",
      "  .p-sub { font-size: 10pt; }",
      "  .p-meta { margin-top: 5mm; gap: 2mm 10mm; font-size: 9pt; }",
      "  .p-meta div { padding-bottom: 1mm; }",
      "  .p-summary { margin: 6mm 0 4mm; }",
      "  .p-summary-h { font-size: 9pt; padding: 2mm 0 1.5mm; }",
      "  .p-sum-row { grid-template-columns: 8mm 1fr; padding: 2mm 0; font-size: 9pt; }",
      "  .p-section { margin-top: 8mm; }",
      "  .p-section-title { font-size: 13pt; padding-left: 3mm; margin-bottom: 2mm; }",
      "  .p-card { padding: 0 3mm; margin-bottom: 3mm; }",
      "  .p-card-h { font-size: 8.5pt; padding: 2mm 0 1.5mm; }",
      "  .p-row { font-size: 8.5pt; padding: .8mm 0; }",
      "  .p-foot { margin-top: 7mm; padding-top: 3mm; font-size: 8pt; }",
      "}"
    ].join("\n");

    const doc = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">'
      + '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
      + "<title>" + esc((p.company.short || p.company.name || "公司") + " · 三表解析报告") + "</title>"
      + "<style>" + css + "</style></head><body>"
      + '<div class="report-bar"><b>' + esc(p.company.name) + ' · 三表解析报告</b>'
      + '<button type="button" onclick="window.print()">打印 / 另存为 PDF</button></div>'
      + '<div class="print-sheet">' + h + "</div></body></html>";

    const blob = new Blob([doc], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = ((p.company.short || p.company.name || "公司") + "-三表解析报告.html").replace(/[\\/:*?"<>|]/g, "_");
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /* ============================================================ 启动 */
  (async function init() {
    try {
      S.cards = loadCards();
      await loadSamples();
      const first = S.samples.find(function (s) { return s.ready; });
      if (first) { S.cmp.ids = [first.id]; await loadPack(first.id); }
      bind();
      renderAll();
    } catch (e) {
      const isFile = location.protocol === "file:";
      document.body.innerHTML = '<div style="max-width:680px;margin:12vh auto;padding:0 28px;font-family:var(--sans, sans-serif);color:#1c1915;line-height:1.8">'
        + '<div style="font-family:monospace;font-size:11px;letter-spacing:.2em;color:#a4372a">启动失败</div>'
        + "<h2 style=\"font-family:Georgia,'Songti SC',serif\">"
        + (isFile ? "不能直接双击 index.html" : "连不上本地服务")
        + "</h2>"
        + (isFile
          ? "<p>这个页面需要调用本地 <code>/api</code> 接口，<b>直接用浏览器打开文件（file://）会失败</b>。</p>"
          : "<p>浏览器没连上后端。请确认 <code>python3 app.py</code> 的终端窗口还开着，并且地址里的端口与终端输出一致。</p>")
        + '<p>在项目目录执行：</p>'
        + '<pre style="background:#eae2cf;padding:12px 14px;border-radius:2px;overflow:auto">'
        + "cd \"/Users/bytedance/Documents/Trae-CN/财报证据阅读器\"\n"
        + "python3 app.py</pre>"
        + "<p>终端会打印可访问的地址，通常是 <b>http://127.0.0.1:8000</b> 或 <b>http://localhost:8000</b>"
        + "（8000 被占用时会自动换成 8001 等，以终端输出为准）。</p>"
        + '<p style="color:#6b6252;font-size:12px">错误详情：' + esc(String(e)) + "</p></div>";
    }
  })();
})();
