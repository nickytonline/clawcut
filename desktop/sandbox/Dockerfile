FROM node:26-bookworm-slim
RUN npm install --global --install-strategy=nested --no-audit --no-fund openclaw@2026.12.14 \
    && npm cache clean --force \
    && mkdir -p /sandbox && chown node:node /sandbox \
    && printf 'synthetic test fixture\n' > /clawcut-denied.txt \
    && chmod 0444 /clawcut-denied.txt
# Empty stand-ins for repeatable, explicitly labelled filesystem checks.
RUN mkdir /clawcut-fixtures && chown node:node /clawcut-fixtures
COPY bridge.mjs /usr/local/lib/clawcut-bridge.mjs
WORKDIR /sandbox
USER node
RUN mkdir /clawcut-fixtures/Desktop /clawcut-fixtures/home \
    && rmdir /clawcut-fixtures/Desktop /clawcut-fixtures/home \
    && mkdir /clawcut-fixtures/Desktop /clawcut-fixtures/home
RUN test -r /clawcut-denied.txt && test -w /sandbox && openclaw --version
