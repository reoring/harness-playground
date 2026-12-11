# The harnesses under study, in one container: Claude Code, Codex CLI and pi, pinned to the versions
# this playground was written against. A small runner service starts them on behalf of the playground.
FROM public.ecr.aws/docker/library/node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ripgrep fd-find bubblewrap ca-certificates procps less \
  && ln -s /usr/bin/fdfind /usr/local/bin/fd \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g --no-audit --no-fund \
      @anthropic-ai/claude-code@2.1.341 \
      @openai/codex@0.177.0 \
      @earendil-works/pi-coding-agent@1.9.1 \
  && npm cache clean --force

COPY runner /opt/runner
COPY seed /opt/seed
RUN mkdir -p /home/node/work && chown -R node:node /home/node

# Every harness talks to the playground's LLM gateway, never to the internet (this container has no route out).
# The keys are dummies: real API keys, if you configure any, stay in the playground container.
ENV ANTHROPIC_BASE_URL=http://playground:4000/anthropic \
    ANTHROPIC_API_KEY=sk-ant-playground-dummy \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    DISABLE_AUTOUPDATER=1 \
    PLAYGROUND_API_KEY=playground-dummy-key \
    PLAYGROUND_RUN_ID=interactive \
    PI_OFFLINE=1 \
    SEED_DIR=/opt/seed \
    RUNNER_PORT=7070

USER node
RUN git config --global user.name "playground" && git config --global user.email "playground@localhost" && git config --global init.defaultBranch main
WORKDIR /home/node/work/calc
EXPOSE 7070
CMD ["node", "/opt/runner/index.ts"]
