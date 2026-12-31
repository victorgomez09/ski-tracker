# ============================================================================
# Variables
# ============================================================================
GO := go
GOFLAGS := -v
API_DIR := apps/api
WEB_DIR := apps/web
EXPLORER_DIR := apps/resort-explorer
BIN_DIR := bin

# ============================================================================
# Help
# ============================================================================
help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | sort | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-20s\033[0m %s\n", $$1, $$2}'

# ============================================================================
# Development
# ============================================================================
dev: docker-up ## Start full dev environment
	@$(MAKE) -j3 dev-api dev-web

dev-api: docker-up ## Start Go API with hot reload
	cd $(API_DIR) && air

dev-web: ## Start Next.js dev server
	cd $(WEB_DIR) && pnpm web

dev-explorer: docker-up ## Start Go API and Three.js Resort Explorer 3D
	@$(MAKE) -j2 dev-api dev-explorer-app

dev-explorer-app: ## Start Three.js Resort Explorer 3D dev server only
	cd $(EXPLORER_DIR) && pnpm dev

# ============================================================================
# Build
# ============================================================================
build: build-api build-web build-explorer ## Build all

build-data: docker-up ## Start data script
	cd $(API_DIR) && go run ./cmd/scripts

reprocess-runs: ## Recalculate saved ski runs, dry run by default (ARGS='-apply -session-id=<uuid>')
	cd $(API_DIR) && $(GO) run ./cmd/reprocess-runs $(ARGS)

build-api: ## Build Go API binary
	cd $(API_DIR) && $(GO) build $(GOFLAGS) -o ../../$(BIN_DIR)/vipas-api ./cmd/server
	cd $(API_DIR) && $(GO) build $(GOFLAGS) -o ../../$(BIN_DIR)/vipas-worker ./cmd/worker
	cd $(API_DIR) && $(GO) build $(GOFLAGS) -o ../../$(BIN_DIR)/vipas-migrate ./cmd/migrate

build-web: ## Build web production
	cd $(WEB_DIR) && bun run build

build-explorer: ## Build Three.js Resort Explorer 3D
	cd $(EXPLORER_DIR) && pnpm build

ota-publish: ## Export and publish Expo OTA update to server (options: ARGS='--channel beta|stable')
	./scripts/publish-ota.sh $(ARGS)

ota-rollback: ## Rollback OTA channel to embedded bundle (options: ARGS='--channel beta|stable')
	./scripts/publish-ota.sh --rollback $(ARGS)

apk-publish: ## Publish native Android APK release to server
	./scripts/publish-apk.sh $(ARGS)

# ============================================================================
# Database
# ============================================================================
migrate: ## Run database migrations
	cd $(API_DIR) && $(GO) run ./cmd/migrate up

migrate-rollback: ## Rollback last migration
	cd $(API_DIR) && $(GO) run ./cmd/migrate rollback

migrate-create: ## Create new migration (usage: make migrate-create name=add_users)
	cd $(API_DIR) && $(GO) run ./cmd/migrate create $(name)

migrate-status: ## Show migration status
	cd $(API_DIR) && $(GO) run ./cmd/migrate status

# ============================================================================
# Format & Lint
# ============================================================================
fmt: ## Format & fix all code (Go + Biome)
	cd $(API_DIR) && gofmt -w -s . && goimports -w . 2>/dev/null || true
	bunx biome check --write $(WEB_DIR)

lint: ## Run all linters
	cd $(API_DIR) && golangci-lint run ./...
	bunx biome check $(WEB_DIR)

test: ## Run all tests
	cd $(API_DIR) && $(GO) test ./...
	cd $(WEB_DIR) && bun test

test-api: ## Run Go tests only
	cd $(API_DIR) && $(GO) test -race -cover ./...

# ============================================================================
# Docker (local dev infrastructure)
# ============================================================================
docker-up: ## Start dev infrastructure (PG)
	docker compose -f deploy/docker-compose.dev.yaml up -d

docker-down: ## Stop dev infrastructure
	docker compose -f deploy/docker-compose.dev.yaml down

docker-destroy: ## Destroy dev infrastructure and volumes
	docker compose -f deploy/docker-compose.dev.yaml down -v

# ============================================================================
# Clean
# ============================================================================
clean: ## Clean build artifacts
	rm -rf $(BIN_DIR)
	cd $(WEB_DIR) && rm -rf .next out node_modules/.cache