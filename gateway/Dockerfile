FROM python:3.14.3-slim AS runtime
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
COPY requirements.txt .
RUN python -m pip install --no-cache-dir -r requirements.txt && python -m pip check \
 && useradd -m --uid 10001 runner && mkdir -p /app/results && chown runner:runner /app/results
COPY edge/ edge/
COPY proof/ proof/
USER 10001
EXPOSE 8080
CMD ["python","-m","uvicorn","edge.api:create","--factory","--host","0.0.0.0","--port","8080","--no-access-log","--no-proxy-headers"]
