FROM python:3.12-slim
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir --require-hashes --only-binary :all: -r /tmp/requirements.txt && useradd -m -u 1000 app
USER app
CMD ["qualys-cli-mcp", "--transport", "streamable-http", "--host", "0.0.0.0", "--port", "8765"]
