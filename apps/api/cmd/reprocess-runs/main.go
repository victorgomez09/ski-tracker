// Command reprocess-runs recalculates the ski runs of already uploaded sessions.
// It only reports the changes unless -apply is given.
package main

import (
	"context"
	"flag"
	"log/slog"
	"os"

	"github.com/google/uuid"
	"github.com/victorgomez09/ski-tracker/internal/config"
	"github.com/victorgomez09/ski-tracker/internal/service"
	"github.com/victorgomez09/ski-tracker/internal/store/pg"
)

func main() {
	apply := flag.Bool("apply", false, "Save the recalculated runs (default is a dry run)")
	sessionID := flag.String("session-id", "", "Reprocess a single session")
	flag.Parse()

	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	ctx := context.Background()

	cfg, err := config.Load()
	if err != nil {
		logger.Error("failed to load config", slog.Any("error", err))
		os.Exit(1)
	}

	store, err := pg.New(cfg.Database.URL)
	if err != nil {
		logger.Error("failed to connect to database", slog.Any("error", err))
		os.Exit(1)
	}
	defer func() { _ = store.Close() }()

	svc := service.NewSkiSessionService(store, nil, logger, nil)
	if *sessionID == "" {
		if err := svc.ReprocessPendingRuns(ctx, *apply); err != nil {
			logger.Error("reprocessing failed", slog.Any("error", err))
			os.Exit(1)
		}
	} else {
		id, err := uuid.Parse(*sessionID)
		if err != nil {
			logger.Error("invalid session id", slog.Any("error", err))
			os.Exit(1)
		}
		before, after, err := svc.ReprocessRuns(ctx, id, *apply)
		if err != nil {
			logger.Error("failed to reprocess session", slog.Any("error", err))
			os.Exit(1)
		}
		logger.Info("session runs reprocessed", "session_id", id, "before", before, "after", after)
	}

	logger.Info("reprocessing finished", "dry_run", !*apply)
}
