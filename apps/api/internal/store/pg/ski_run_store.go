package pg

import (
	"context"

	"github.com/google/uuid"
	"github.com/uptrace/bun"
	"github.com/victorgomez09/ski-tracker/internal/models"
)

type skiRunStore struct {
	db *bun.DB
}

func (u *skiRunStore) ReplaceBySessionID(ctx context.Context, sessionID uuid.UUID, runs []models.SkiRun, version int) error {
	return u.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		// Updating the session first locks it, so concurrent replacements cannot duplicate runs.
		if _, err := tx.ExecContext(ctx, "UPDATE ski_sessions SET runs_version = ? WHERE id = ?", version, sessionID); err != nil {
			return err
		}
		_, err := tx.NewDelete().Model((*models.SkiRun)(nil)).Where("session_id = ?", sessionID).Exec(ctx)
		if err != nil || len(runs) == 0 {
			return err
		}
		_, err = tx.NewInsert().Model(&runs).Exec(ctx)
		return err
	})
}
