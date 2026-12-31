# The whole Focus Realm website in one container. See cloud/README.md.
#
# Each app's code is fetched from its own GitHub repository, so this builds the
# same from any folder, and running the build again picks up the latest version
# of the Workspace, HR console and CRM. Mail Merge is a tested version: see
# cloud/mail/README.md.
FROM node:22-bookworm AS source
ENV NEXT_TELEMETRY_DISABLED=1

FROM source AS workspace
ARG WORKSPACE_REF=claude/friendly-heisenberg-mgxoro
RUN git clone -q --depth 1 --branch "$WORKSPACE_REF" https://github.com/sehejsharm/employee-management /src
WORKDIR /src
RUN npm ci --no-audit --no-fund
RUN BUILD_STANDALONE=1 npm run build \
 && cp -r public .next/standalone/ && cp -r .next/static .next/standalone/.next/
# Prisma's command-line tool, for applying database migrations at start-up.
RUN mkdir -p /migrate && cp -r prisma prisma.config.ts /migrate/ \
 && node -p "JSON.stringify({ private: true, overrides: require('/src/package.json').overrides })" > /migrate/package.json \
 && cd /migrate \
 && npm install --no-audit --no-fund --omit=dev "prisma@$(node -p "require('/src/node_modules/prisma/package.json').version")" dotenv

FROM source AS hr
ARG HR_REF=main
RUN git clone -q --depth 1 --branch "$HR_REF" https://github.com/sehejsharm/focusrealmhr /src
WORKDIR /src
RUN npm ci --no-audit --no-fund
# Any address here switches on the one-website build (/hr-static); the real one is set at start-up.
RUN BUILD_STANDALONE=1 FOCUS_REALM_HUB_URL=https://focusrealm.invalid npm run build \
 && cp -r public .next/standalone/ && cp -r .next/static .next/standalone/.next/

FROM source AS crm
ARG CRM_REF=claude/zealous-darwin-565r0v
RUN git clone -q --depth 1 --branch "$CRM_REF" https://github.com/sehejsharm/crm-focusrealm /src
WORKDIR /src
RUN npm ci --no-audit --no-fund
RUN VITE_BASE_PATH=/crm/ npm run build && npm ci --omit=dev --ignore-scripts --no-audit --no-fund -w apps/api \
 && rm -rf node_modules/@electric-sql

FROM source AS mail
COPY --from=workspace /src/cloud/mail /integration
RUN /integration/fetch.sh /src
WORKDIR /src
RUN npm ci --no-audit --no-fund
RUN VITE_BASE_PATH=/mail/ npm run build
# Prisma's command-line tool, as for the Workspace.
RUN mkdir -p /migrate && cp -r prisma /migrate/ && echo '{"private":true}' > /migrate/package.json && cd /migrate \
 && npm install --no-audit --no-fund --omit=dev "prisma@$(node -p "require('/src/node_modules/prisma/package.json').version")"
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:22-bookworm-slim
# Prisma's migration tool needs OpenSSL, which the slim image leaves out. The
# full image is the same Debian release, so its copy fits.
COPY --from=source /usr/bin/openssl /usr/bin/
COPY --from=source /usr/lib/x86_64-linux-gnu/libssl.so.3 /usr/lib/x86_64-linux-gnu/libcrypto.so.3 /usr/lib/x86_64-linux-gnu/
RUN ldconfig && openssl version
ENV NODE_ENV=production SITE_ROOT=/site
WORKDIR /site
COPY --from=workspace --chown=node /src/.next/standalone ./workspace
COPY --from=workspace --chown=node /migrate ./migrate
COPY --from=workspace /src/cloud/server.mjs /src/cloud/request-context.cjs ./
COPY --from=hr --chown=node /src/.next/standalone ./hr
COPY --from=crm --chown=node /src/package.json ./crm/
COPY --from=crm --chown=node /src/node_modules ./crm/node_modules
COPY --from=crm --chown=node /src/supabase ./crm/supabase
COPY --from=crm --chown=node /src/apps/api/package.json ./crm/apps/api/
COPY --from=crm --chown=node /src/apps/api/dist ./crm/apps/api/dist
COPY --from=crm --chown=node /src/apps/web/dist ./crm/apps/web/dist
COPY --from=mail --chown=node /migrate ./migrate-mail
COPY --from=mail --chown=node /src/package.json ./mail/
COPY --from=mail --chown=node /src/node_modules ./mail/node_modules
COPY --from=mail --chown=node /src/dist ./mail/dist
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
