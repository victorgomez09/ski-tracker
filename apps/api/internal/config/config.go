package config

import (
	"fmt"
	"os"
	"strconv"
	"time"

	"github.com/joho/godotenv"
)

// Config holds all application configuration.
type Config struct {
	Server   ServerConfig
	Database DatabaseConfig
	K8s      K8sConfig
	Auth     AuthConfig
	Minio    MinioConfig
	Sync     SyncConfig
}

type SyncConfig struct {
	CronSchedule string // Cron expression (e.g. "@monthly", "@weekly") or empty/disabled

	ReprocessRunsSchedule string // Cron expression to reprocess outdated ski runs, or empty/disabled
}

type ServerConfig struct {
	Host            string
	Port            int
	ShutdownTimeout time.Duration
	AppURL          string // Public URL of the Ski Tracker instance (e.g. https://ski-tracker.example.com)
	APIPublicURL    string // Public API URL used in Expo Updates asset URLs
	OTAUpdatesDir   string // Directory that stores Expo Updates bundles
	Env             string // e.g. "development", "production"
}

type DatabaseConfig struct {
	URL             string
	MaxOpenConns    int
	MaxIdleConns    int
	ConnMaxLifetime time.Duration
}

type K8sConfig struct {
	Kubeconfig string
	InCluster  bool
}

type AuthConfig struct {
	JWTSecret        string
	TokenExpiry      time.Duration
	RefreshExpiry    time.Duration
	SetupSecret      string // Required for unauthenticated setup operations (e.g. restore)
	OTAPublishSecret string // Secret key to publish OTA updates from CI/CD
}

type MinioConfig struct {
	Endpoint  string
	AccessKey string
	SecretKey string
	UseSSL    bool
	OTABucket string
}

// Load reads configuration from .env file (if present) and environment variables.
func Load() (*Config, error) {
	// Load .env file silently — not required in production
	_ = godotenv.Load()
	cfg := &Config{
		Server: ServerConfig{
			Host:            envStr("SERVER_HOST", "0.0.0.0"),
			Port:            envInt("SERVER_PORT", 8080),
			ShutdownTimeout: envDuration("SERVER_SHUTDOWN_TIMEOUT", 15*time.Second),
			AppURL:          envStr("APP_URL", "http://localhost:3000"),
			APIPublicURL:    envStr("API_PUBLIC_URL", ""),
			OTAUpdatesDir:   envStr("OTA_UPDATES_DIR", "./updates"),
			Env:             envStr("APP_ENV", envStr("ENV", "development")),
		},
		Database: DatabaseConfig{
			URL:             envStr("DATABASE_URL", "postgres://ski_tracker:ski_tracker@localhost:5434/ski_tracker?sslmode=disable"),
			MaxOpenConns:    envInt("DATABASE_MAX_OPEN_CONNS", 25),
			MaxIdleConns:    envInt("DATABASE_MAX_IDLE_CONNS", 5),
			ConnMaxLifetime: envDuration("DATABASE_CONN_MAX_LIFETIME", 5*time.Minute),
		},
		Auth: AuthConfig{
			JWTSecret:        envStr("JWT_SECRET", "ski-tracker-secret"),
			TokenExpiry:      envDuration("JWT_TOKEN_EXPIRY", 24*time.Hour),
			RefreshExpiry:    envDuration("JWT_REFRESH_EXPIRY", 7*24*time.Hour),
			SetupSecret:      envStr("SETUP_SECRET", ""),
			OTAPublishSecret: envStr("OTA_PUBLISH_SECRET", "ota-publish-secret-dev"),
		},
		Minio: MinioConfig{
			Endpoint:  envStr("MINIO_ENDPOINT", "localhost:9000"),
			AccessKey: envStr("MINIO_ACCESS_KEY", "minioadmin"),
			SecretKey: envStr("MINIO_SECRET_KEY", "minioadmin"),
			UseSSL:    envStr("MINIO_USE_SSL", "false") == "true",
			OTABucket: envStr("MINIO_OTA_BUCKET", envStr("OTA_BUCKET", "ski-tracker-ota")),
		},
		Sync: SyncConfig{
			CronSchedule: envStr("SYNC_PISTES_CRON", ""),

			ReprocessRunsSchedule: envStr("REPROCESS_RUNS_CRON", ""),
		},
	}

	if err := cfg.validate(); err != nil {
		return nil, err
	}

	return cfg, nil
}

func (c *Config) validate() error {
	if c.Auth.JWTSecret == "" {
		return fmt.Errorf("JWT_SECRET is required")
	}
	return nil
}

func (c *Config) ListenAddr() string {
	return fmt.Sprintf("%s:%d", c.Server.Host, c.Server.Port)
}

// Environment helpers
func envStr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if i, err := strconv.Atoi(v); err == nil {
			return i
		}
	}
	return fallback
}

// func envBool(key string, fallback bool) bool {
// 	if v := os.Getenv(key); v != "" {
// 		if b, err := strconv.ParseBool(v); err == nil {
// 			return b
// 		}
// 	}
// 	return fallback
// }

func envDuration(key string, fallback time.Duration) time.Duration {
	if v := os.Getenv(key); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			return d
		}
	}
	return fallback
}
