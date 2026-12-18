# 财报证据阅读器 · 公网部署镜像（Render / Koyeb / Hugging Face Spaces 等容器托管）
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    PORT=8000

# onnxruntime 需要 OpenMP 运行时
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 固定为本地验证过的依赖组合；OCR 用 opencv-headless，不依赖 GUI 系统库
RUN pip install --no-cache-dir \
      fastapi==0.168.1 \
      uvicorn==0.57.0 \
      python-multipart==0.0.34 \
      pydantic==2.14.4 \
      pydantic-core==2.50.5 \
      starlette==1.10.0 \
      anyio==4.16.0 \
      h11==0.16.0 \
      idna==3.22 \
      click==8.5.1 \
      typing-extensions==4.16.0 \
      annotated-doc==0.0.7 \
      annotated-types==0.8.0 \
      typing-inspection==0.4.5 \
      opentelemetry-api==1.46.2 \
      pymupdf==1.26.7 \
      rapidfuzz==3.14.7 \
      numpy==2.5.5 \
      onnxruntime==1.32.0 \
      opencv-python-headless==5.1.0.95 \
      pillow==13.0.0 \
      shapely==2.2.0 \
      pyclipper==1.4.0 \
      pyyaml==6.0.5 \
      tqdm==4.70.2 \
      flatbuffers==26.12.11 \
      protobuf==7.37.0 \
      packaging==26.4 \
      six==1.17.0 \
    && pip install --no-cache-dir --no-deps rapidocr-onnxruntime==1.4.4

COPY app.py index.html ./
COPY parser ./parser
COPY assets ./assets
COPY data ./data

RUN mkdir -p /data
EXPOSE 8000
CMD ["python", "app.py"]
