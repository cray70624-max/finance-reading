"""图片型 PDF 页面的 OCR（RapidOCR / ONNX Runtime，中文 PP-OCRv4 模型）。

只在三表页没有文本层时按需启用；依赖在首次调用时才导入，避免拖慢普通 PDF。
"""
import re
import threading

_ENGINE = None
_LOCK = threading.Lock()
DPI = 240


class OcrUnavailable(Exception):
    pass


def _engine():
    global _ENGINE
    if _ENGINE is None:
        with _LOCK:
            if _ENGINE is None:
                try:
                    try:
                        from rapidocr_onnxruntime import RapidOCR
                    except ImportError:
                        # 新版 rapidocr（支持 Python 3.13+）
                        from rapidocr import RapidOCR
                    _ENGINE = RapidOCR()
                except Exception as e:  # pragma: no cover - 依赖缺失/加载失败
                    raise OcrUnavailable(f"OCR 组件初始化失败：{e}") from e
    return _ENGINE


def _result_items(out):
    """兼容 rapidocr_onnxruntime 的 (res, elapse) 与新版 rapidocr 的 RapidOCROutput。"""
    if isinstance(out, tuple):
        for item in (out[0] or []):
            if item and len(item) >= 3:
                yield item[0], item[1], item[2]
        return
    boxes = getattr(out, "boxes", None)
    txts = getattr(out, "txts", None)
    scores = getattr(out, "scores", None)
    if boxes is None or txts is None:
        return
    for i, box in enumerate(boxes):
        yield box, txts[i], (scores[i] if scores is not None and i < len(scores) else None)


def ocr_page(page, dpi=DPI):
    """对整页渲染图做 OCR，返回与文本层一致的词块（PDF 点坐标）与文本行。"""
    import numpy as np
    engine = _engine()
    pix = page.get_pixmap(dpi=dpi, alpha=False)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
    # 取红色通道做灰度：黑字变暗保留，红色印章变白消失，避免印章盖住数字导致多读/漏读
    gray = arr[:, :, 0]
    img = np.ascontiguousarray(np.repeat(gray[:, :, None], 3, axis=2))
    out = engine(img)
    scale = 72.0 / dpi
    H = page.rect.height
    words = []
    foot = []
    for box, txt, score in _result_items(out):
        t = (txt or "").strip()
        if not t or (score is not None and score < 0.5):
            continue
        xs = [float(p[0]) for p in box]
        ys = [float(p[1]) for p in box]
        x0, x1 = min(xs) * scale, max(xs) * scale
        y0, y1 = min(ys) * scale, max(ys) * scale
        if y0 > H - 80:                 # 页脚区域：留作印刷页码识别
            foot.append(t)
        if y1 < 34 or y0 > H - 34:      # 页眉页脚不参与表格抽取
            continue
        words.append({"x0": x0, "y0": y0, "x1": x1, "y1": y1,
                      "xc": (x0 + x1) / 2, "yc": (y0 + y1) / 2, "t": t})
    words.sort(key=lambda w: (w["yc"], w["x0"]))
    lines = []
    for w in words:
        if lines and abs(w["yc"] - lines[-1][0]) <= 8:
            lines[-1][1].append(w)
            lines[-1][0] = sum(x["yc"] for x in lines[-1][1]) / len(lines[-1][1])
        else:
            lines.append([w["yc"], [w]])
    out_lines = []
    for yc, ws in sorted(lines, key=lambda x: x[0]):
        ws.sort(key=lambda w: w["x0"])
        out_lines.append((yc, " ".join(x["t"] for x in ws)))
    text = "\n".join(t for _, t in out_lines)
    printed = None
    for t in reversed(foot):
        m = re.match(r"^[-—–]?\s*(\d{1,3})\s*[-—–]?$", t.strip())
        if m:
            printed = int(m.group(1))
            break
    return {"words": words, "lines": out_lines, "text": text, "dpi": dpi, "printed": printed}
