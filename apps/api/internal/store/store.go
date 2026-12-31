package store

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/victorgomez09/ski-tracker/internal/models"
)

// Store aggregates all repository interfaces.
type Store interface {
	SkiResort() SkiResortStore
	SkiPiste() SkiPisteStore
	SkiLift() SkiLiftStore
	User() UserStore
	SkiSession() SkiSessionStore
	SessionPoint() SessionPointStore
	SkiRun() SkiRunStore
	Friendship() FriendshipStore
	Interaction() InteractionStore
	Crew() CrewStore
	MeetingPoint() MeetingPointStore
}

// Pagination request parameters.
type ListParams struct {
	Page    int
	PerPage int
}

func (p ListParams) Offset() int {
	return (p.Page - 1) * p.PerPage
}

func (p ListParams) Limit() int {
	return p.PerPage
}

// DefaultListParams returns sensible defaults.
func DefaultListParams() ListParams {
	return ListParams{Page: 1, PerPage: 20}
}

// ============================================================================
// Repository Interfaces
// ============================================================================
type SkiResortListFilter struct {
	Search    string
	Status    string
	Latitude  *float64
	Longitude *float64
	RadiusKm  *float64
}

type SkiResortBBoxFilter struct {
	MinLatitude  *float64
	MaxLatitude  *float64
	MinLongitude *float64
	MaxLongitude *float64
}

type SkiResortStore interface {
	GetByID(ctx context.Context, id string) (models.SkiResort, error)
	ListByName(ctx context.Context, name string) ([]models.SkiResort, error)
	ListAll(ctx context.Context, filter SkiResortListFilter) ([]models.SkiResort, error)
	ListByBBox(ctx context.Context, filter SkiResortBBoxFilter) ([]models.SkiResort, error)
	GetByCloseness(ctx context.Context, lat, lon float64) (*models.SkiResort, error)
	ListFavorites(ctx context.Context, userID uuid.UUID) ([]models.SkiResort, error)
	AddFavorite(ctx context.Context, userID uuid.UUID, resortID string) error
	RemoveFavorite(ctx context.Context, userID uuid.UUID, resortID string) error
	GetPOIsByResortID(ctx context.Context, resortID string) ([]models.SkiResortPOI, error)
	SavePOIs(ctx context.Context, pois []models.SkiResortPOI) error
	GetDEM(ctx context.Context, resortID string) (*models.SkiResortDEM, error)
	SaveDEM(ctx context.Context, dem models.SkiResortDEM) error
}

type SkiPisteStore interface {
	GetByResortID(ctx context.Context, resortID string) ([]models.SkiPiste, error)
}

type SkiLiftStore interface {
	GetByResortID(ctx context.Context, resortID string) ([]models.SkiLift, error)
}

type UserStore interface {
	GetByID(ctx context.Context, id uuid.UUID) (*models.User, error)
	GetByEmail(ctx context.Context, email string) (*models.User, error)
	Create(ctx context.Context, user *models.User) error
	Update(ctx context.Context, user *models.User) error
	Delete(ctx context.Context, id string) error
}

type SkiSessionStore interface {
	Raw(ctx context.Context, query string, wktLine string, result interface{}) error
	List(ctx context.Context) ([]models.SkiSession, error)
	ListPendingRunsIDs(ctx context.Context, version int) ([]uuid.UUID, error)
	SetRunsVersion(ctx context.Context, sessionID uuid.UUID, version int) error
	ListByResortID(ctx context.Context, resortID string, userID uuid.UUID) ([]models.SkiSession, error)
	ListByUserID(ctx context.Context, userID uuid.UUID) ([]models.SkiSession, error)
	GetByID(ctx context.Context, sessionID uuid.UUID) (*models.SkiSession, error)
	Create(ctx context.Context, skiSession *models.SkiSession) (*models.SkiSession, error)
	Update(ctx context.Context, sessionID uuid.UUID, now time.Time) error
	UpdateMetrics(ctx context.Context, sessionID uuid.UUID, metrics models.SessionMetrics) error
	AddPhotos(ctx context.Context, photos []models.SessionPhoto) error
	ListFriendsSessions(ctx context.Context, userID uuid.UUID) ([]models.SkiSession, error)
}

type SessionPointStore interface {
	GetBySessionID(ctx context.Context, sessionID uuid.UUID) ([]models.SessionPoint, error)
	Create(ctx context.Context, point *models.SessionPoint) (*models.SessionPoint, error)
	Bulk(ctx context.Context, points *[]models.SessionPoint) error
}

type SkiRunStore interface {
	ReplaceBySessionID(ctx context.Context, sessionID uuid.UUID, runs []models.SkiRun, version int) error
}

type FriendshipStore interface {
	ListFriends(ctx context.Context, userID uuid.UUID) ([]models.Friendship, error)
	ListRequests(ctx context.Context, userID uuid.UUID) ([]models.Friendship, error)
	GetByID(ctx context.Context, id uuid.UUID) (*models.Friendship, error)
	GetByUsers(ctx context.Context, requesterID, addresseeID uuid.UUID) (*models.Friendship, error)
	Create(ctx context.Context, friendship *models.Friendship) error
	Update(ctx context.Context, friendship *models.Friendship) error
	Delete(ctx context.Context, id uuid.UUID) error
	SearchUsers(ctx context.Context, query string, currentUserID uuid.UUID) ([]models.User, error)
	GetFriendsLiveLocations(ctx context.Context, userID uuid.UUID, resortID string) ([]models.User, error)
	GetFriendsLeaderboard(ctx context.Context, userID uuid.UUID, period string, metric string) ([]models.LeaderboardEntry, error)
	SetGhostMode(ctx context.Context, userID uuid.UUID, enabled bool) error
}

type InteractionStore interface {
	ToggleReaction(ctx context.Context, sessionID, userID uuid.UUID, reactionType string) (bool, error)
	GetReactionsBySessionID(ctx context.Context, sessionID uuid.UUID) ([]models.SessionReaction, error)
	AddComment(ctx context.Context, comment *models.SessionComment) error
	GetCommentsBySessionID(ctx context.Context, sessionID uuid.UUID) ([]models.SessionComment, error)
	DeleteComment(ctx context.Context, commentID, userID uuid.UUID) error
}

type CrewStore interface {
	Create(ctx context.Context, crew *models.Crew) error
	GetByID(ctx context.Context, id uuid.UUID) (*models.Crew, error)
	ListUserCrews(ctx context.Context, userID uuid.UUID) ([]models.Crew, error)
	AddMember(ctx context.Context, member *models.CrewMember) error
	RemoveMember(ctx context.Context, crewID, userID uuid.UUID) error
	ListMembers(ctx context.Context, crewID uuid.UUID) ([]models.CrewMember, error)
	AddPhoto(ctx context.Context, photo *models.CrewPhoto) error
	ListPhotos(ctx context.Context, crewID uuid.UUID) ([]models.CrewPhoto, error)
	GetCrewLeaderboard(ctx context.Context, crewID uuid.UUID, metric string) ([]models.LeaderboardEntry, error)
	GetCrewLiveLocations(ctx context.Context, crewID uuid.UUID) ([]models.User, error)
}

type MeetingPointStore interface {
	Create(ctx context.Context, point *models.MeetingPoint) error
	GetByID(ctx context.Context, id uuid.UUID) (*models.MeetingPoint, error)
	ListForUser(ctx context.Context, userID uuid.UUID, resortID string) ([]models.MeetingPoint, error)
	Delete(ctx context.Context, id, userID uuid.UUID) error
}

