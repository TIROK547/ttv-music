FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py accounts.py devices.py avatars.py storage.py library.py lyrics.py cover_art.py media_duration.py .
COPY scripts scripts
COPY templates templates
COPY static static
CMD ["sh", "-c", "exec uvicorn app:app --host 0.0.0.0 --port \"${PORT:-8000}\" --no-access-log"]
