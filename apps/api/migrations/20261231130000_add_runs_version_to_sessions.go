package migrations

import (
	"context"
	"fmt"

	"github.com/uptrace/bun"
)

func init() {
	Migrations.MustRegister(func(ctx context.Context, db *bun.DB) error {
		fmt.Println("[up] adding runs_version column to ski_sessions...")
		_, err := db.ExecContext(ctx, "ALTER TABLE ski_sessions ADD COLUMN IF NOT EXISTS runs_version INT NOT NULL DEFAULT 0;")
		return err
	}, func(ctx context.Context, db *bun.DB) error {
		fmt.Println("[down] removing runs_version column from ski_sessions...")
		_, err := db.ExecContext(ctx, "ALTER TABLE ski_sessions DROP COLUMN IF EXISTS runs_version;")
		return err
	})
}
