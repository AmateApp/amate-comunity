SERVER_ENV ?= .local/server.env
export SERVER_ENV PROVIDER ORIGIN
export AMATE_PROXY_CONFIG := $(shell cksum < apps/connect/Caddyfile | cut -d " " -f1)
ENGINE = $(or $(shell sed -n 's/^AMATE_DATABASE=//p' "$(SERVER_ENV)" 2>/dev/null),postgres)
COMPOSE = docker compose --env-file "$(SERVER_ENV)" -f compose.yaml --profile $(ENGINE)
DEV_COMPOSE = $(COMPOSE) -f deploy/server/compose.dev.yaml
# Include stopped profiles in operational commands. This never starts a tunnel.
ALL = CONNECT_HOST=unused.invalid $(DEV_COMPOSE) -f apps/connect/compose.yaml --profile '*'
DEV_WEB_MODE ?= $(shell sed -n 's/^DEV_WEB_MODE=//p' "$(SERVER_ENV)" 2>/dev/null)
ifeq ($(DEV_WEB_MODE),prebuilt)
export PREBUILT_DIR := ./.local/server-next
DEV_COMPOSE += -f compose.selfhost.prebuilt.yaml
endif
DEV_START = AMATE_DEV_CONFIG="$$(cat $(DEV_CONFIG) | cksum | cut -d " " -f1)" $(DEV_COMPOSE) --profile development
DEV_CONFIG = .npmrc pnpm-lock.yaml pnpm-workspace.yaml package.json apps/*/package.json packages/*/package.json \
             apps/app-runtime/server.mjs apps/app-runtime/origins.mjs apps/app-runtime/bootstrap.js apps/web/scripts/build-application-engine.ts \
             apps/web/src/lib/applications/compiler*.ts apps/web/src/lib/applications/shadcn/v1/* apps/web/src/lib/utils.ts \
             apps/web/public/brand/amate-tokens.css packages/editor/src/application.ts \
             tsconfig.base.json apps/web/next.config.ts apps/web/postcss.config.mjs apps/web/tsconfig.json apps/collab/tsconfig.json

.DEFAULT_GOAL := help
.PHONY: help init server start up dev db-local ai down ps logs health monitor check smoke backup restore connect disconnect lan-ips database mail-code
help:
	@echo 'Amate Community'
	@echo '  make server       Install or update Amate Server on localhost'
	@echo '  make start        Start installed images without pulling or building'
	@echo '  make dev          Start development with Mailpit and live reload'
	@echo '  make db-local     Prepare services for running pnpm on the host'
	@echo '  make connect      Set PROVIDER=lan, tailscale, cloudflare or proxy and ORIGIN=https://...'
	@echo '  make lan-ips      List private server addresses for Connect'
	@echo '  make mail-code    Generate a one-time code to configure production email'
	@echo '  make database     Migrate to TARGET=pglite, postgres, supabase or external'
	@echo '  make restore      Use BACKUP=.local/backups/... and PROJECT=amate-restore-check'
	@echo '  make disconnect   Stop managed connectors and return to localhost'
	@echo '  make down         Stop services and retain data'
	@echo '  make health | smoke | ps | logs SERVICE=web | backup | monitor | ai | check'
init:
	@sh deploy/server/init.sh "$(SERVER_ENV)"
up: server
server: BUILD = --build
start: BUILD = --no-build --pull never
server start: init
	@mode=$$($(COMPOSE) config --environment | sed -n 's/^AMATE_MODE=//p'); \
	case "$$mode" in \
	  development) profile="--profile development" ;; \
	  production|'') $(COMPOSE) --profile development stop mail || exit 1; profile="" ;; \
	  *) echo 'AMATE_MODE must be development or production.' >&2; exit 1 ;; \
	esac; \
	$(COMPOSE) $$profile up -d $(BUILD) --remove-orphans --wait --wait-timeout 240
	@$(COMPOSE) exec -T web node -e 'console.log("Amate Server ·", process.env.BETTER_AUTH_URL, "\nMCP ·", process.env.BETTER_AUTH_URL + "/mcp"); if (process.env.AMATE_MODE === "development") console.log("Mailpit · http://127.0.0.1:" + process.env.AMATE_MAIL_PORT); else console.log("Configure email · " + process.env.BETTER_AUTH_URL + "/setup/mail · make mail-code")'
mail-code: init
	@$(COMPOSE) exec -T web node -e 'if (process.env.AMATE_MODE !== "production") { console.error("Development uses Mailpit."); process.exit(1) }'
	@$(COMPOSE) exec -T collab node --import /app/runtime.mjs --input-type=module -e 'import pg from "pg"; import fs from "node:fs"; const c=new pg.Client({connectionString:process.env.DATABASE_URL}); await c.connect(); console.log((await c.query(fs.readFileSync(0,"utf8"))).rows[0].code); await c.end()' < deploy/server/mail-code.sql
database: export TARGET := $(TARGET)
database: init
	@sh deploy/server/database.sh
lan-ips:
	@sh apps/connect/lan-ips.sh
connect: init
	@sh apps/connect/start.sh
disconnect: init
	$(ALL) rm -s -f lan tailscale cloudflare
	$(MAKE) start
dev: init
ifeq ($(DEV_WEB_MODE),prebuilt)
	pnpm build:web
	$(DEV_COMPOSE) stop web
	rsync -a --delete --exclude=/cache/ --exclude=/dev/ apps/web/.next/ .local/server-next/
endif
	$(DEV_START) up -d --remove-orphans --wait --wait-timeout 300
db-local: init
	$(DEV_START) -f deploy/server/compose.db.yaml up -d --wait db redis mail storage
	$(DEV_START) -f deploy/server/compose.db.yaml run --rm --build --no-deps storage-init
	$(DEV_START) -f deploy/server/compose.db.yaml run --rm migrate
ai: init
	@if [ -z "$$($(COMPOSE) ps -q web)" ]; then $(MAKE) server; fi
	@if [ "$$($(COMPOSE) exec -T web printenv OLLAMA_BASE_URL)" = http://ollama:11434/v1 ]; then \
		$(COMPOSE) --profile ai up -d --wait ollama && \
		$(COMPOSE) exec -T ollama sh -ec 'ollama pull "$$OLLAMA_MODEL"'; \
	fi
	@$(COMPOSE) exec -T web node --input-type=module < deploy/server/ollama.mjs
down: init
	$(ALL) down --remove-orphans
ps: init
	$(ALL) ps -a
logs: init
	$(ALL) logs --tail 80 -f $(SERVICE)
health: init
	$(COMPOSE) exec -T web node --input-type=module < deploy/server/health.mjs
monitor: init
	$(COMPOSE) --profile monitor up -d prometheus blackbox
	@$(COMPOSE) exec -T web node --input-type=module < deploy/server/monitor.mjs
check: init
	$(COMPOSE) config --quiet
	$(DEV_COMPOSE) -f deploy/server/compose.db.yaml config --quiet
	$(DEV_COMPOSE) -f compose.selfhost.prebuilt.yaml config --quiet
	CONNECT_HOST=amate.example.org $(COMPOSE) -f apps/connect/compose.yaml --profile '*' config --quiet
	@docker run --rm --network none -v "$(CURDIR)/apps/connect/Caddyfile:/etc/caddy/Caddyfile:ro" \
	  -e AMATE_HOST=amate.example.org -e AMATE_AUTHORITY=amate.example.org -e AMATE_PROTO=https \
	  caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile
	@docker run --rm --network none -v "$(CURDIR)/apps/connect/Lan.Caddyfile:/etc/caddy/Caddyfile:ro" \
	  -e LAN_IP=192.168.1.50 caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile
	@docker run --rm --network none -v "$(CURDIR)/apps/connect:/connect:ro" -w /connect node:24-bookworm-slim node --test config.test.mjs
smoke: init
	$(COMPOSE) exec -T -e SMOKE_AI="$(SMOKE_AI)" web node --input-type=module < infra/selfhost/smoke.mjs
backup: init
	sh infra/selfhost/backup.sh "$(SERVER_ENV)" community
restore:
	@sh infra/selfhost/restore.sh "$(SERVER_ENV)" "$(BACKUP)" "$(PROJECT)" community
