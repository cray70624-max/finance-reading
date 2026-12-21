"""财报证据阅读器 2.1 · 上传 → 解析 → 标准三表 → 判断核验

一条命令启动：
    python3 app.py
"""
import json
import os
import re
import shutil
import tempfile
import threading
import time
import traceback
import uuid

import pymupdf
from fastapi import Body, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from parser.glossary import entry as glossary_entry
from parser.pipeline import ParseError, build_pack
from parser.tasks import build_figures, build_tasks

BASE = os.path.dirname(os.path.abspath(__file__))
BUNDLED_DATA = os.path.join(BASE, "data")
DATA_DIR = os.environ.get("DATA_DIR") or BUNDLED_DATA

SAMPLES = [
    {"id": "midea-2023", "file": "midea-2023-annual.pdf", "short": "美的集团", "code": "000333.SZ",
     "note": "2023 年报 · 千元口径", "golden": True},
    {"id": "gree-2023", "file": "gree-2023-annual.pdf", "short": "格力电器", "code": "000651.SZ",
     "note": "2023 年报 · 元口径", "golden": False},
    {"id": "haier-2023", "file": "haier-2023-annual.pdf", "short": "海尔智家", "code": "600690.SH",
     "note": "2023 年报 · 元口径", "golden": False},
]
_SAMPLE_BY_FILE = {s["file"]: s["id"] for s in SAMPLES}


def _seed_data():
    """DATA_DIR 指向可写临时目录时，把随包只读数据按需复制过去（已存在的不覆盖，已删除的不恢复）。"""
    if os.path.abspath(DATA_DIR) == os.path.abspath(BUNDLED_DATA):
        return
    os.makedirs(DATA_DIR, exist_ok=True)
    trash = os.path.join(DATA_DIR, "packs", ".trash")
    for name in ("packs", "raw"):
        src = os.path.join(BUNDLED_DATA, name)
        dst = os.path.join(DATA_DIR, name)
        if not os.path.isdir(src):
            continue
        for root, _dirs, files in os.walk(src):
            rel = os.path.relpath(root, src)
            out_dir = os.path.join(dst, rel) if rel != "." else dst
            os.makedirs(out_dir, exist_ok=True)
            for fn in files:
                # 已删除（在 .trash 里留档）的包与对应年报副本不再播种回来
                if name == "packs" and fn.endswith(".json") and os.path.exists(os.path.join(trash, fn)):
                    continue
                if name == "raw":
                    sid = _SAMPLE_BY_FILE.get(fn)
                    if sid and os.path.exists(os.path.join(trash, sid + ".json")):
                        continue
                target = os.path.join(out_dir, fn)
                if not os.path.exists(target):
                    shutil.copyfile(os.path.join(root, fn), target)
    for name in ("case.json", "anchors.json"):
        src = os.path.join(BUNDLED_DATA, name)
        dst = os.path.join(DATA_DIR, name)
        if os.path.exists(src) and not os.path.exists(dst):
            shutil.copyfile(src, dst)


_seed_data()
RAW = os.path.join(DATA_DIR, "raw")
PACKS = os.path.join(DATA_DIR, "packs")
CACHE = os.path.join(DATA_DIR, "pagecache")
os.makedirs(PACKS, exist_ok=True)
os.makedirs(CACHE, exist_ok=True)


def _data_path(rel):
    """把公司包里的 data/... 相对路径解析到当前 DATA_DIR。"""
    rel = (rel or "").replace("\\", "/")
    if rel.startswith("data/"):
        rel = rel[5:]
    return os.path.join(DATA_DIR, rel)

PERIOD_LABELS = {"cur": "本期", "prev": "上期"}

UPLOAD_LIMIT = 5
UPLOAD_PREFIX = "upload-"
UPLOAD_MAX = 500 * 1024 * 1024
CHUNK_SIZE = 4 * 1024 * 1024
CHUNK_MAX = 8 * 1024 * 1024
CHUNK_TTL = 2 * 3600
CHUNK_DIR = os.path.join(RAW, "uploads", ".chunks")


_lock = threading.Lock()
JOBS = {}


# ---------------------------------------------------------------- 公司包
def pack_path(pid):
    return os.path.join(PACKS, f"{pid}.json")


def load_pack(pid):
    p = pack_path(pid)
    if not os.path.exists(p):
        return None
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def uploaded_ids():
    """磁盘上已解析完成的上传包。按上传时间倒序。"""
    ids = []
    for fn in os.listdir(PACKS):
        if fn.startswith(UPLOAD_PREFIX) and fn.endswith(".json"):
            pid = fn[:-5]
            if os.path.exists(pack_path(pid)):
                ids.append(pid)
    return sorted(ids, key=lambda x: os.path.getmtime(pack_path(x)), reverse=True)


def sample_slots_used():
    """当前仍在列表中的内置样例数（内置样例同样占用名额）。"""
    return sum(1 for s in SAMPLES if os.path.exists(pack_path(s["id"])))


def upload_slots_used():
    """已占用的名额：内置样例 + 磁盘上的上传包 + 正在解析、尚未落盘的作业。"""
    running = sum(1 for j in JOBS.values() if j.get("slot") and not j.get("done"))
    return sample_slots_used() + len(uploaded_ids()) + running


def pack_summary(pid):
    p = load_pack(pid)
    if not p:
        return None
    st = p.get("statements", {})
    rec = p.get("parse", {}).get("recon", [])
    periods = p.get("periods") or {}
    return {
        "id": pid,
        "short": p.get("company", {}).get("short") or p.get("displayName") or p.get("company", {}).get("name") or pid,
        "code": p.get("company", {}).get("code") or "已上传",
        "note": p.get("sampleNote") or "现场上传解析",
        "golden": bool(p.get("golden")),
        "source": "sample" if any(s["id"] == pid for s in SAMPLES) else "upload",
        "ready": True,
        "rows": len(st.get("bs", {}).get("rows", [])),
        "reconOk": sum(1 for r in rec if r.get("ok")),
        "reconAll": len(rec),
        "periods": {"cur": periods.get("cur", ""), "prev": periods.get("prev", "")},
        "unit": p.get("unit") or "千元",
        "uploadedAt": int(os.path.getmtime(pack_path(pid)) * 1000),
    }



def save_pack(pack):
    path = pack_path(pack["id"])
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(pack, f, ensure_ascii=False)
    os.replace(tmp, path)


GOLDEN_TASKS = None
GOLDEN_ANCHORS = None


def load_golden():
    """美的的三条任务与 98 处人工核验锚点，作为 golden case 保留。"""
    global GOLDEN_TASKS, GOLDEN_ANCHORS
    if GOLDEN_TASKS is not None:
        return
    case = json.load(open(os.path.join(DATA_DIR, "case.json"), encoding="utf-8"))
    anch = json.load(open(os.path.join(DATA_DIR, "anchors.json"), encoding="utf-8"))
    figs = case["evidence"]["figures"]
    figures = {}
    for k, f in figs.items():
        figures[k] = {"label": f.get("field") or f.get("label"), "value": f["value"], "unit": f["unit"],
                      "period": f["period"], "scope": f["scope"], "table": f["table"],
                      "anchor": f["anchor"]}
    GOLDEN_TASKS = {"tasks": case["tasks"], "figures": figures,
                    "reconciliations": case["reconciliations"],
                    "verification": case["verification"], "boundaryTests": case["boundaryTests"],
                    "glossary": case["glossary"], "meta": case["meta"], "report": case["report"]}
    GOLDEN_ANCHORS = anch


def enrich(pack):
    """把公司包补齐成前端能直接消费的形状。"""
    pack["figures"] = build_figures(pack)
    if not pack.get("tasks"):
        pack["tasks"] = build_tasks(pack)
    # 科目释义：定义 / 常见二级科目 / 业务含义
    gl = {}
    for kind, d in pack["statements"].items():
        for r in d["rows"]:
            gl[kind + "." + r["key"]] = glossary_entry(r["key"], r["name"], kind, r.get("group"))
    pack["glossary"] = gl
    # 页面清单：从锚点反推；同时补上三表所在页
    pages = {}
    for aid, a in pack["anchors"].items():
        pg = str(a["page"])
        pages.setdefault(pg, {"pdfPage": a["page"], "printedPage": a.get("printed") or a["page"],
                              "image": f"/api/page/{pack['id']}/{a['page']}.png", "section": ""})
    for kind, d in pack["statements"].items():
        label = {"bs": "合并资产负债表", "is": "合并利润表", "cf": "合并现金流量表",
                 "cfs": "现金流量表补充资料", "kpi": "主要会计数据"}.get(kind, kind)
        for r in d["rows"]:
            pg = str(r["page"])
            if pg in pages and not pages[pg]["section"]:
                pages[pg]["section"] = label
    pack["pages"] = pages
    return pack


def bootstrap():
    """启动时把三份样例解析并缓存（已缓存则直接读）。"""
    for s in SAMPLES:
        if load_pack(s["id"]):
            continue
        if os.path.exists(os.path.join(PACKS, ".trash", s["id"] + ".json")):
            continue
        src = os.path.join(RAW, s["file"])
        if not os.path.exists(src):
            continue
        try:
            pack = build_pack(src, s["id"], s["short"])
            pack["company"]["short"] = s["short"]
            pack["company"]["code"] = pack["company"].get("code") or s["code"]
            pack["golden"] = s["golden"]
            pack["sampleNote"] = s["note"]
            pack["archive"] = os.path.join("data/raw", s["file"])
            pack["figures"] = build_figures(pack)
            pack["periods"] = {"cur": "2023 年度", "prev": "2022 年度",
                               "cur_year": "2023", "prev_year": "2022"}
            if s["golden"]:
                load_golden()
                pack["tasks"] = GOLDEN_TASKS["tasks"]
                pack["figures"].update(GOLDEN_TASKS["figures"])
                pack["anchors"].update({k: {"page": v["pdfPage"],
                                            "printed": GOLDEN_ANCHORS["pages"][str(v["pdfPage"])]["printedPage"],
                                            "rects": v["rects"]}
                                        for k, v in GOLDEN_ANCHORS["anchors"].items()})
                pack["reconciliations"] = GOLDEN_TASKS["reconciliations"]
                pack["verification"] = GOLDEN_TASKS["verification"]
                pack["boundaryTests"] = GOLDEN_TASKS["boundaryTests"]
                pack["glossary"] = GOLDEN_TASKS["glossary"]
        except Exception as e:
            traceback.print_exc()
            continue
        if not pack.get("tasks"):
            pack["tasks"] = build_tasks(pack)
        pack = enrich(pack)
        save_pack(pack)


# ---------------------------------------------------------------- 解析作业
def _norm_json(o):
    if isinstance(o, float):
        return round(o, 6)
    if isinstance(o, dict):
        return {k: _norm_json(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_norm_json(v) for v in o]
    return o


def run_job(job_id, tmp_path, filename):
    def stage(name, pct):
        JOBS[job_id].update({"stage": name, "pct": pct})

    keep = None
    try:
        stage("读取 PDF 与文本层", 12)
        pid = "upload-" + job_id[:8]
        up_dir = os.path.join(RAW, "uploads")
        os.makedirs(up_dir, exist_ok=True)
        keep = os.path.join(up_dir, f"{pid}.pdf")
        # 同一文件系统直接移动，避免大文件多占一份磁盘空间
        try:
            os.replace(tmp_path, keep)
        except OSError:
            shutil.copyfile(tmp_path, keep)
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        stage("定位合并三表", 32)
        pack = build_pack(keep, pid, os.path.splitext(filename)[0][:24], progress=stage)
        stage("抽取科目并映射到统一科目表", 62)
        pack["company"]["short"] = pack["company"]["name"]
        pack["golden"] = False
        pack["sampleNote"] = "现场上传解析"
        pack["archive"] = os.path.join("data/raw/uploads", f"{pid}.pdf")
        pack["periods"] = {"cur": "本期", "prev": "上期", "cur_year": "", "prev_year": ""}
        pack = _norm_json(pack)
        stage("口径校验与勾稽", 82)
        pack["tasks"] = build_tasks(pack)
        stage("生成报告", 96)
        pack = enrich(pack)
        save_pack(pack)
        JOBS[job_id].update({"stage": "完成", "pct": 100, "done": True, "packId": pid})
    except ParseError as e:
        JOBS[job_id].update({"stage": "失败", "done": True, "error": str(e),
                             "code": e.stage, "detail": e.detail})
    except Exception as e:
        traceback.print_exc()
        JOBS[job_id].update({"stage": "失败", "done": True, "error": f"解析异常：{e}", "code": "internal"})
    finally:
        # 解析失败时清掉归档文件，避免大文件占着磁盘
        if not JOBS[job_id].get("packId") and keep:
            try:
                os.remove(keep)
            except OSError:
                pass
        try:
            os.remove(tmp_path)
        except OSError:
            pass


# ---------------------------------------------------------------- FastAPI
app = FastAPI(title="财报证据阅读器")


@app.middleware("http")
async def no_store(request, call_next):
    """HTML/JS/CSS 不缓存，避免浏览器留着旧页面。"""
    resp = await call_next(request)
    p = request.url.path
    if p == "/" or p.endswith((".html", ".js", ".css")):
        resp.headers["Cache-Control"] = "no-store, must-revalidate"
    return resp


@app.get("/api/health")
def health():
    ready = []
    for s in SAMPLES:
        p = load_pack(s["id"])
        ready.append({"id": s["id"], "ready": bool(p)})
    return {"ok": True, "packs": ready,
            "urls": ["http://127.0.0.1:8000", "http://localhost:8000"]}


@app.get("/api/samples")
def samples():
    out = []
    for s in SAMPLES:
        p = load_pack(s["id"])
        if not p:
            # 已删除（包文件被移到 .trash）的样例不再出现在列表里
            continue
        out.append({**s, "source": "sample", "ready": bool(p),
                    "rows": (len(p["statements"].get("bs", {}).get("rows", [])) if p else 0),
                    "reconOk": (sum(1 for r in p["parse"]["recon"] if r["ok"]) if p else 0),
                    "reconAll": (len(p["parse"]["recon"]) if p else 0),
                    "periods": (p.get("periods") if p else None),
                    "unit": (p.get("unit") if p else None)})
    for pid in uploaded_ids():
        item = pack_summary(pid)
        if item:
            out.append(item)
    return {"packs": out, "uploaded": upload_slots_used(), "limit": UPLOAD_LIMIT}


@app.get("/api/pack/{pid}")
def get_pack(pid: str):
    p = load_pack(pid)
    if not p:
        raise HTTPException(404, "公司包不存在")
    return JSONResponse(enrich(_norm_json(p)))


def _check_slots():
    with _lock:
        used = upload_slots_used()
        if used >= UPLOAD_LIMIT:
            raise HTTPException(
                400,
                f"最多保留 {UPLOAD_LIMIT} 份年报（含内置样例），当前已占用 {used} 个名额。"
                f"请先删除一份公司包，再上传新的。",
            )


def _start_job(tmp, filename):
    job_id = uuid.uuid4().hex
    JOBS[job_id] = {"stage": "排队中", "pct": 2, "done": False, "slot": True,
                    "filename": filename, "bytes": os.path.getsize(tmp)}
    threading.Thread(target=run_job, args=(job_id, tmp, filename), daemon=True).start()
    return {"jobId": job_id, "uploaded": upload_slots_used(), "limit": UPLOAD_LIMIT}


def _chunk_cleanup():
    """清理超时未完成的分片会话，避免临时文件堆积。"""
    if not os.path.isdir(CHUNK_DIR):
        return
    now = time.time()
    for name in os.listdir(CHUNK_DIR):
        p = os.path.join(CHUNK_DIR, name)
        try:
            if not os.path.isdir(p):
                continue
            newest = os.path.getmtime(p)
            for fn in os.listdir(p):
                try:
                    newest = max(newest, os.path.getmtime(os.path.join(p, fn)))
                except OSError:
                    pass
            if now - newest > CHUNK_TTL:
                shutil.rmtree(p, ignore_errors=True)
        except OSError:
            pass


def _check_space(need):
    """上传前确认临时目录有足够空间（单份文件只写一份，合并时不再复制）。"""
    try:
        os.makedirs(CHUNK_DIR, exist_ok=True)
        free = shutil.disk_usage(CHUNK_DIR).free
    except OSError:
        return
    if free < need + 64 * 1024 * 1024:
        raise HTTPException(400, "服务器临时存储空间不足，请先删除已上传的年报再试")


_CHUNK_ID = re.compile(r"^[0-9a-f]{32}$")


@app.post("/api/upload")
async def upload(file: UploadFile = File(...)):
    if not file.filename.lower().endswith(".pdf"):
        raise HTTPException(400, "只支持 PDF 文件")
    _check_slots()
    job_id = uuid.uuid4().hex
    tmp = os.path.join(tempfile.gettempdir(), f"annual-{job_id}.pdf")
    with open(tmp, "wb") as f:
        shutil.copyfileobj(file.file, f)
    size = os.path.getsize(tmp)
    if size > UPLOAD_MAX:
        os.remove(tmp)
        raise HTTPException(400, "文件超过 500MB")
    JOBS[job_id] = {"stage": "排队中", "pct": 2, "done": False, "slot": True,
                    "filename": file.filename, "bytes": size}
    threading.Thread(target=run_job, args=(job_id, tmp, file.filename), daemon=True).start()
    return {"jobId": job_id, "uploaded": upload_slots_used(), "limit": UPLOAD_LIMIT}


# 分片上传：绕开网关对单次请求体的大小限制（线上约 10MB，年报常见 10-500MB）
# 分片按偏移直接写入同一个临时文件，不再逐片落盘后合并，峰值磁盘占用只有一份文件。
@app.post("/api/upload/init")
def upload_init(payload: dict = Body(...)):
    filename = str(payload.get("filename") or "").strip()
    size = payload.get("size")
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(400, "只支持 PDF 文件")
    if not isinstance(size, (int, float)) or size <= 0:
        raise HTTPException(400, "文件为空")
    size = int(size)
    if size > UPLOAD_MAX:
        raise HTTPException(400, "文件超过 500MB")
    _check_slots()
    _chunk_cleanup()
    _check_space(size)
    upload_id = uuid.uuid4().hex
    d = os.path.join(CHUNK_DIR, upload_id)
    os.makedirs(d, exist_ok=True)
    chunks = (size + CHUNK_SIZE - 1) // CHUNK_SIZE
    with open(os.path.join(d, "meta.json"), "w", encoding="utf-8") as f:
        json.dump({"filename": filename, "size": size, "chunks": chunks}, f, ensure_ascii=False)
    open(os.path.join(d, "data.pdf"), "wb").close()
    return {"uploadId": upload_id, "chunkSize": CHUNK_SIZE,
            "uploaded": upload_slots_used(), "limit": UPLOAD_LIMIT}


@app.post("/api/upload/chunk")
async def upload_chunk(uploadId: str, index: int, request: Request):
    if not _CHUNK_ID.match(uploadId or ""):
        raise HTTPException(400, "上传会话无效")
    d = os.path.join(CHUNK_DIR, uploadId)
    if not os.path.isdir(d):
        raise HTTPException(404, "上传会话已过期，请重新上传")
    try:
        with open(os.path.join(d, "meta.json"), encoding="utf-8") as f:
            meta = json.load(f)
        size = int(meta["size"])
    except Exception:
        raise HTTPException(404, "上传会话已过期，请重新上传")
    expected = (size + CHUNK_SIZE - 1) // CHUNK_SIZE
    if index < 0 or index >= expected:
        raise HTTPException(400, "分片序号无效")
    data = await request.body()
    want = min(CHUNK_SIZE, size - index * CHUNK_SIZE)
    if len(data) != want:
        raise HTTPException(400, f"分片大小不符（应为 {want} 字节，实际 {len(data)} 字节）")
    with open(os.path.join(d, "data.pdf"), "r+b") as f:
        f.seek(index * CHUNK_SIZE)
        f.write(data)
    open(os.path.join(d, f"{index:04d}.ok"), "wb").close()
    return {"ok": True, "index": index, "bytes": len(data)}


@app.post("/api/upload/complete")
def upload_complete(payload: dict = Body(...)):
    upload_id = str(payload.get("uploadId") or "")
    chunks = payload.get("chunks")
    if not _CHUNK_ID.match(upload_id):
        raise HTTPException(400, "上传会话无效")
    d = os.path.join(CHUNK_DIR, upload_id)
    if not os.path.isdir(d):
        raise HTTPException(404, "上传会话已过期，请重新上传")
    try:
        with open(os.path.join(d, "meta.json"), encoding="utf-8") as f:
            meta = json.load(f)
        filename = str(meta.get("filename") or "").strip()
        size = int(meta["size"])
    except Exception:
        raise HTTPException(404, "上传会话已过期，请重新上传")
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(400, "只支持 PDF 文件")
    if size > UPLOAD_MAX:
        raise HTTPException(400, "文件超过 500MB")
    expected = (size + CHUNK_SIZE - 1) // CHUNK_SIZE
    if not isinstance(chunks, int) or chunks != expected:
        raise HTTPException(400, "分片数量无效")
    data_path = os.path.join(d, "data.pdf")
    if not os.path.exists(data_path) or os.path.getsize(data_path) != size:
        raise HTTPException(400, "文件不完整，请重新上传")
    for i in range(expected):
        if not os.path.exists(os.path.join(d, f"{i:04d}.ok")):
            raise HTTPException(400, f"缺少分片 {i + 1}/{expected}")
    _check_slots()
    job_id = uuid.uuid4().hex
    tmp = os.path.join(tempfile.gettempdir(), f"annual-{job_id}.pdf")
    try:
        os.replace(data_path, tmp)
    except OSError:
        shutil.copyfile(data_path, tmp)
    shutil.rmtree(d, ignore_errors=True)
    JOBS[job_id] = {"stage": "排队中", "pct": 2, "done": False, "slot": True,
                    "filename": filename, "bytes": size}
    threading.Thread(target=run_job, args=(job_id, tmp, filename), daemon=True).start()
    return {"jobId": job_id, "uploaded": upload_slots_used(), "limit": UPLOAD_LIMIT}


@app.post("/api/upload/abort")
def upload_abort(payload: dict = Body(...)):
    upload_id = str(payload.get("uploadId") or "")
    if _CHUNK_ID.match(upload_id):
        shutil.rmtree(os.path.join(CHUNK_DIR, upload_id), ignore_errors=True)
    return {"ok": True}


@app.get("/api/job/{job_id}")
def job(job_id: str):
    j = JOBS.get(job_id)
    if not j:
        raise HTTPException(404, "作业不存在")
    return j


# ---------------------------------------------------------------- 变动原因检索
_CAUSE_TEXT = {}
_CAUSE_LOCK = threading.Lock()


def _pack_source(pid, pack):
    if pack.get("archive"):
        p = _data_path(pack["archive"])
        if os.path.exists(p):
            return p
    for s in SAMPLES:
        if s["id"] == pid:
            p = os.path.join(RAW, s["file"])
            if os.path.exists(p):
                return p
    return None


def _pack_text(pid, path):
    with _CAUSE_LOCK:
        if pid in _CAUSE_TEXT:
            return _CAUSE_TEXT[pid]
    doc = pymupdf.open(path)
    pages = []
    for i, page in enumerate(doc):
        t = page.get_text("text")
        pages.append((i + 1, t))
    doc.close()
    with _CAUSE_LOCK:
        _CAUSE_TEXT[pid] = pages
    return pages


def _segments(text):
    """按行合并成句子：PDF 常把一句拆成多行，也常有整行表格。"""
    out, buf = [], ""
    for line in text.split("\n"):
        line = line.strip()
        if not line:
            continue
        if re.match(r"^[0-9]{1,2}[、.．]", line) and buf:
            out.append(buf)
            buf = ""
        buf = (buf + line) if buf else line
        if line.endswith(("。", "；", "！", "？")) or len(buf) > 90:
            out.append(buf)
            buf = ""
    if buf:
        out.append(buf)
    return out


_NUM_LINE = re.compile(r"^[\d,.\-—%()（）/]+$")


def _table_reasons(lines, word):
    """资产构成/费用表的「重大变动说明」列：行标签后跟几列数字，再跟说明文字。"""
    out = []
    target = word.replace(" ", "")
    n = len(lines)
    for i in range(n):
        if _NUM_LINE.match(lines[i]):
            continue
        # 窄栏会把行标签折成 1-3 行，先拼回整词再匹配
        span = 0
        for k in (1, 2, 3):
            if i + k > n or any(_NUM_LINE.match(lines[x]) for x in range(i, min(i + k, n))):
                break
            cand = "".join(lines[x].strip() for x in range(i, i + k)).replace(" ", "")
            if cand == target:
                span = k
                break
        if not span:
            continue
        j, nums = i + span, 0
        while j < n and _NUM_LINE.match(lines[j]):
            nums += 1
            j += 1
        if nums < 2 or nums > 6:
            continue
        parts = []
        while j < n and not _NUM_LINE.match(lines[j]) and len(parts) < 7:
            parts.append(lines[j])
            j += 1
        if not parts:
            continue
        txt = "".join(parts)
        k = txt.rfind("所致")
        if k >= 0:
            txt = txt[:k + 2]
        # 说明列前面可能粘着上一列的变动比例
        txt = re.sub(r"^[\d,.\-—%()（）/\s]+", "", txt).strip("；，。 ")
        if not (6 <= len(txt) <= 90):
            continue
        if not re.search(r"(主要|由于|因为|受|所致)", txt):
            continue
        out.append(txt)
    return out


@app.get("/api/cause")
def cause(pack: str, q: str, limit: int = 4):
    """在年报正文里找与该科目有关的变动原因句，只返回原文与页码。"""
    pk = load_pack(pack)
    if not pk:
        raise HTTPException(404, "公司包不存在")
    src = _pack_source(pack, pk)
    if not src:
        raise HTTPException(404, "源文件不可用")
    words = [w.strip() for w in q.split("|") if w.strip()]
    if not words:
        return {"items": []}
    strong = ("主要系", "主要由于", "主要原因是", "原因系", "原因是", "主要因为", "主要原因")
    weak = ("由于", "受", "因为", "影响", "得益于")
    move = ("增长", "下降", "增加", "减少", "提升", "降低", "变动", "上升", "波动", "扩大", "收窄")
    cause = re.compile(r"(主要系|主要由于|主要是因为|主要原因是|原因系|原因是|由于|得益于|所致|因为"
                       r"|因(?!此|而|为)|受[^，。]{0,18}[，,]|受[^，。]{0,18}影响)")
    policy = ("会计政策", "计量", "确认条件", "列示", "初始确认", "摊销", "预期信用损失",
              "分类为", "定义为", "可变现净值", "折现率", "公允价值层次",
              "的分类", "主要包括", "划分为", "确定组合", "计提方法")
    junk = ("不适用", "√", "□", "单位：", "币种", "项目本期")
    hits = []
    seen = set()
    for pno, text in _pack_text(pack, src):
        meta = (pk.get("pages") or {}).get(str(pno), {})
        lines = [ln.strip() for ln in text.split("\n") if ln.strip()]
        # 表格式「重大变动说明」列：没有写成句，但确实是年报给的原因
        for w in words:
            for txt in _table_reasons(lines, w):
                key = re.sub(r"\s", "", txt)
                if key in seen:
                    continue
                seen.add(key)
                hits.append({
                    "pdfPage": pno,
                    "printedPage": meta.get("printedPage") or pno,
                    "section": meta.get("section") or "",
                    "text": txt + "。",
                    "score": 5,
                })
        for sent in _segments(text):
            sent = re.sub(r"^[0-9０-９一二三四五六七八九十]+[、.．]\s*", "", sent.strip())
            # PDF 折行会把一个词拆到两行，句首常残留 1-2 个字的断片
            sent = re.sub(r"^[\u4e00-\u9fa5]{1,2}[；，]\s*", "", sent)
            if len(sent) < 14 or len(sent) > 160:
                continue
            if not any(w in sent for w in words):
                continue
            if any(k in sent for k in junk) or any(k in sent for k in policy):
                continue
            # 表格行：同一句里出现两组以上千分位金额，或连续出现 4 个两位小数
            if len(re.findall(r"\d{1,3}(?:,\d{3})+", sent)) >= 2 or len(re.findall(r"\d+\.\d{2}", sent)) >= 4:
                continue
            # 既要有变动，也要有因果连词，缺一个就不是「原因句」
            if not any(k in sent for k in move) or not cause.search(sent):
                continue
            score = 0
            if any(k in sent for k in strong):
                score += 4
            if any(k in sent for k in weak):
                score += 2
            if re.search(r"\d", sent):
                score += 1
            if re.search(r"(企业合并|收购|并购|新设|处置|汇率|原材料|价格|政策|补贴|需求|渠道|产品结构)", sent):
                score += 2
            if score < 3:
                continue
            key = re.sub(r"\s", "", sent)
            if key in seen:
                continue
            seen.add(key)
            hits.append({
                "pdfPage": pno,
                "printedPage": meta.get("printedPage") or pno,
                "section": meta.get("section") or "",
                "text": re.sub(r"[。；，、！？\s]+$", "", sent) + "。",
                "score": score,
            })
    hits.sort(key=lambda x: (-x["score"], x["pdfPage"]))
    if len(hits) > limit:
        # 同一页只留一条，避免整段重复
        seen, out = set(), []
        for h in hits:
            if h["pdfPage"] in seen:
                continue
            seen.add(h["pdfPage"])
            out.append(h)
            if len(out) >= limit:
                break
        hits = out
    return {"items": hits}


@app.get("/api/page/{pid}/{pno}.png")
def page_image(pid: str, pno: int):
    pack = load_pack(pid)
    if not pack:
        raise HTTPException(404, "公司包不存在")
    src = None
    if pack.get("archive"):
        src = _data_path(pack["archive"])
    else:
        for s in SAMPLES:
            if s["id"] == pid:
                src = os.path.join(RAW, s["file"])
    if not src or not os.path.exists(src):
        raise HTTPException(404, "源文件不可用")
    cache = os.path.join(CACHE, pid)
    os.makedirs(cache, exist_ok=True)
    out = os.path.join(cache, f"p{pno:04d}.png")
    if not os.path.exists(out):
        doc = pymupdf.open(src)
        if pno < 1 or pno > doc.page_count:
            raise HTTPException(404, "页码超出范围")
        doc[pno - 1].get_pixmap(dpi=150).save(out)
    return FileResponse(out, media_type="image/png")


@app.delete("/api/pack/{pid}")
def drop_pack(pid: str):
    pack = load_pack(pid)
    if not pack:
        raise HTTPException(404, "公司包不存在")
    p = pack_path(pid)
    # 不直接销毁：移到 .trash，误删可从磁盘取回；重启播种时也会跳过 .trash 里已有的包
    trash = os.path.join(PACKS, ".trash")
    os.makedirs(trash, exist_ok=True)
    if os.path.exists(p):
        shutil.move(p, os.path.join(trash, pid + ".json"))
    arch = pack.get("archive")
    if arch:
        src = os.path.realpath(_data_path(arch))
        up_dir = os.path.realpath(os.path.join(RAW, "uploads"))
        writable = os.path.abspath(DATA_DIR) != os.path.abspath(BUNDLED_DATA)
        is_sample = any(s["id"] == pid for s in SAMPLES)
        # 上传包删上传目录里的源 PDF；内置样例只删可写数据目录里的副本，随包只读年报不动
        if os.path.exists(src) and (src.startswith(up_dir) or (is_sample and writable)):
            try:
                os.remove(src)
            except OSError:
                pass
    cache_dir = os.path.join(CACHE, pid)
    if os.path.isdir(cache_dir):
        shutil.rmtree(cache_dir)
    return {"ok": True, "uploaded": upload_slots_used(), "limit": UPLOAD_LIMIT}


# 只托管页面与前端静态资源，避免暴露后端源码、运行时与数据目录
@app.get("/")
def index_page():
    return FileResponse(os.path.join(BASE, "index.html"), media_type="text/html")


app.mount("/assets", StaticFiles(directory=os.path.join(BASE, "assets")), name="assets")


def _free_port(start=8000, tries=12):
    import socket
    for p in range(start, start + tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", p))
                return p
            except OSError:
                continue
    return None


def main():
    import uvicorn

    print("财报证据阅读器 · 启动中", flush=True)
    print("目录：", BASE, flush=True)
    try:
        bootstrap()
    except Exception as e:
        print("！样例解析失败（不影响上传）：", e, flush=True)
    ready = sum(1 for s in SAMPLES if load_pack(s["id"]))
    print(f"样例公司包：{ready}/{len(SAMPLES)} 已就绪", flush=True)

    port = int(os.environ.get("PORT") or 0) or _free_port(8000)
    if port is None:
        print("！8000–8011 端口都被占用，请先关闭占用进程：lsof -nP -iTCP:8000 -sTCP:LISTEN", flush=True)
        raise SystemExit(1)
    if port != 8000:
        print(f"！8000 端口已被占用，改用 {port}", flush=True)

    print("", flush=True)
    print("  打开下面任一地址：", flush=True)
    print(f"    http://127.0.0.1:{port}", flush=True)
    print(f"    http://localhost:{port}", flush=True)
    print("  （不要直接双击 index.html，前端要调本地接口）", flush=True)
    print("  按 Ctrl+C 停止", flush=True)
    print("", flush=True)
    # 绑定 0.0.0.0：localhost / 127.0.0.1 / 局域网 IP 都能访问
    uvicorn.run(app, host="0.0.0.0", port=port, log_level="warning")


if __name__ == "__main__":
    main()
