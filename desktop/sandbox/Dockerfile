FROM node:26.15.1-bookworm-slim
RUN npm install --global --install-strategy=nested --no-audit --no-fund openclaw@2026.12.14 \
    && npm cache clean --force \
    && mkdir -p /sandbox && chown node:node /sandbox \
    && printf 'synthetic test fixture\n' > /clawcut-denied.txt \
    && chmod 0444 /clawcut-denied.txt
COPY --chown=node:node skills/ /sandbox/skills/
COPY workspace-skills.mjs /usr/local/lib/workspace-skills.mjs
COPY bridge.mjs /usr/local/lib/clawcut-bridge.mjs
WORKDIR /sandbox
USER node
RUN test -r /clawcut-denied.txt && test -w /sandbox && openclaw --version
