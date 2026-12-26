# syntax=docker/dockerfile:1.19.0@sha256:b6afd42430b15f2d2a4c5a02b919e98a525b785b1aaff16747d2f623364e39b6
FROM ghcr.io/openclaw/openclaw:2026.12.21-slim@sha256:38464f4e1e145342bb937df81968ef6883ecd02e8db7acb71a1cbf0c00a4d791 AS openclaw

FROM node:26.15.1-bookworm-slim
# Keep the Gateway under /usr, read-only in OpenShell. Clawcut supplies its own
# UI and broker, so the standalone Codex and computer-use binaries stay out.
COPY --from=openclaw --chown=root:root \
    --exclude=node_modules/.pnpm/@openai+codex@*-linux-* --exclude=**/@openai/codex-linux-* \
    --exclude=node_modules/.pnpm/@trycua+cua-driver-linux-* --exclude=**/@trycua/cua-driver-linux-* \
    --exclude=dist/control-ui --exclude=**/*.map \
    /app/ /usr/local/lib/openclaw/
RUN ln -s /usr/local/lib/openclaw/openclaw.mjs /usr/local/bin/openclaw \
    && mkdir -p /sandbox && chown node:node /sandbox \
    && printf 'synthetic test fixture\n' > /clawcut-denied.txt \
    && chmod 0444 /clawcut-denied.txt
COPY --chown=node:node skills/ /sandbox/skills/
COPY workspace-skills.mjs /usr/local/lib/workspace-skills.mjs
COPY bridge.mjs /usr/local/lib/clawcut-bridge.mjs
WORKDIR /sandbox
USER node
RUN test -r /clawcut-denied.txt && test -w /sandbox && openclaw --version
