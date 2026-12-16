# Imatge de la web de PECA2 (reserves + fotomaton) per a DOCKER01
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PECA2_DADES=/data
WORKDIR /srv/web
COPY servidor/requirements.txt servidor/requirements.txt
RUN pip install --no-cache-dir -r servidor/requirements.txt && useradd -r -u 10001 peca2 && mkdir -p /data && chown peca2 /data
COPY . .
RUN rm -f servidor/.env
USER peca2
EXPOSE 8000
CMD ["gunicorn", "-w", "2", "--threads", "4", "-b", "0.0.0.0:8000", "--chdir", "servidor", "servidor:app"]
