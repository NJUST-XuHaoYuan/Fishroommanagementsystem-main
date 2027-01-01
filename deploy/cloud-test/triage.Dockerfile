ARG BASE_IMAGE=node:22-alpine
FROM ${BASE_IMAGE}
ARG RELEASE_REVISION
RUN test -n "$RELEASE_REVISION" && mkdir -p /run/fishroom-triage && chown node:node /run/fishroom-triage
RUN --mount=type=bind,target=/tmp/release node /tmp/release/scripts/property-report.mjs "$RELEASE_REVISION" cloud-test
LABEL org.opencontainers.image.title="Fishroom marine fish triage trial" \
      org.opencontainers.image.revision="$RELEASE_REVISION"
WORKDIR /srv/triage
COPY server/fish-triage-service.mjs server/fish-triage-skill.mjs server/fish-triage-dialogue.mjs server/fish-triage-review.mjs server/fish-triage-issues.mjs ./
COPY server/skills/marine-fish-triage/ ./skills/marine-fish-triage/
COPY server/fish-identification.mjs ./
COPY server/skills/marine-fish-id/ ./skills/marine-fish-id/
ENV NODE_ENV=production NODE_OPTIONS=--max-old-space-size=128
RUN --mount=type=bind,target=/tmp/release node /tmp/release/deploy/prepare-image-sources.mjs /srv/triage
USER node
RUN node --check fish-triage-service.mjs && node -e "import('./fish-triage-skill.mjs')"
HEALTHCHECK --interval=20s --timeout=5s --start-period=6s --retries=3 \
  CMD node fish-triage-service.mjs health
CMD ["node","fish-triage-service.mjs"]
