package service

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"mime/multipart"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/minio/minio-go/v7"
	"github.com/victorgomez09/ski-tracker/internal/api/auth"
	"github.com/victorgomez09/ski-tracker/internal/models"
	"github.com/victorgomez09/ski-tracker/internal/store"
)

type PointDTO struct {
	Lat       float64   `json:"lat" binding:"required"`
	Lon       float64   `json:"lon" binding:"required"`
	Altitude  float64   `json:"altitude"`
	Speed     float64   `json:"speed"`
	Timestamp time.Time `json:"timestamp" binding:"required"`
}

type BatchPointsRequest struct {
	Points []PointDTO `json:"points" binding:"required"`
}

type EnrichedRunMetrics struct {
	VerticalDrop    float64
	MaxSpeed        float64
	AvgSpeed        float64
	TotalDistance   float64
	ElevationGain   float64
	ElevationLoss   float64
	MatchedPisteID  *string
	PredominantDiff string
}

type SkiSessionService struct {
	store      store.Store
	jwtManager *auth.JWTManager
	logger     *slog.Logger
	minio      *minio.Client
}

func NewSkiSessionService(store store.Store, jwtManager *auth.JWTManager, logger *slog.Logger, minioClient *minio.Client) *SkiSessionService {
	return &SkiSessionService{
		store:      store,
		jwtManager: jwtManager,
		logger:     logger,
		minio:      minioClient,
	}
}

func (s *SkiSessionService) List(ctx context.Context) ([]models.SkiSession, error) {
	sessions, err := s.store.SkiSession().List(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to list ski sessions: %w", err)
	}

	return sessions, nil
}

func (s *SkiSessionService) ListByResort(ctx context.Context, resortID string, userID uuid.UUID) ([]models.SkiSession, error) {
	sessions, err := s.store.SkiSession().ListByResortID(ctx, resortID, userID)
	if err != nil {
		return nil, fmt.Errorf("failed to list ski sessions by resort: %w", err)
	}

	return sessions, nil
}

func (s *SkiSessionService) GetByID(ctx context.Context, sessionID uuid.UUID) (*models.SkiSession, error) {
	session, err := s.store.SkiSession().GetByID(ctx, sessionID)
	if err != nil {
		return nil, fmt.Errorf("failed to get ski session by ID: %w", err)
	}

	return session, nil
}

func (s *SkiSessionService) StartSession(ctx context.Context, userID uuid.UUID, resortID *string, activityType string, isPublic bool) (*models.SkiSession, error) {
	user, err := s.store.User().GetByID(ctx, userID)
	if err != nil {
		return nil, fmt.Errorf("failed to retrieve user: %w", err)
	}

	if user == nil {
		return nil, fmt.Errorf("user not found")
	}

	var userActivity string
	if user != nil {
		userActivity = user.ActivityType
	}
	normalizedActivity := normalizeActivityType(activityType, userActivity)

	var resortIDPtr *string
	if resortID != nil && strings.TrimSpace(*resortID) != "" {
		trimmed := strings.TrimSpace(*resortID)
		resortIDPtr = &trimmed
	}

	session := &models.SkiSession{
		UserID:       userID,
		ResortID:     resortIDPtr,
		StartTime:    time.Now(),
		ActivityType: normalizedActivity,
		IsPublic:     isPublic,
	}

	_, err = s.store.SkiSession().Create(ctx, session)
	if err != nil {
		return nil, fmt.Errorf("failed to start ski session: %w", err)
	}

	return session, nil
}

func (s *SkiSessionService) AddPointsAndPhotos(ctx context.Context, points []models.SessionPoint, photos []*multipart.FileHeader) error {
	bucketName := "ski-session-photos"

	if len(points) == 0 {
		return fmt.Errorf("no session points provided")
	}

	sessionID := points[0].SessionID.String()

	var uploadedObjects []string
	if len(photos) > 0 {
		var err error
		uploadedObjects, err = s.uploadPhotosWithRollback(ctx, bucketName, sessionID, photos)
		if err != nil {
			s.logger.Error("failed to upload photos", "error", err)
			return err
		}
	}

	err := s.store.SessionPoint().Bulk(ctx, &points)
	if err != nil {
		s.logger.Error("failed to add points to database, rolling back minio photos...", "error", err)

		if len(uploadedObjects) > 0 {
			s.rollbackMinioUploads(ctx, bucketName, uploadedObjects)
		}

		return fmt.Errorf("database insert failed: %w", err)
	}

	if len(uploadedObjects) > 0 {
		var sessionPhotos []models.SessionPhoto
		for _, obj := range uploadedObjects {
			sessionPhotos = append(sessionPhotos, models.SessionPhoto{
				ID:        uuid.New(),
				SessionID: points[0].SessionID,
				PhotoURL:  obj,
			})
		}

		err = s.store.SkiSession().AddPhotos(ctx, sessionPhotos)
		if err != nil {
			s.logger.Error("failed to add photos to database, rolling back minio photos...", "error", err)
			s.rollbackMinioUploads(ctx, bucketName, uploadedObjects)
			return fmt.Errorf("database photos insert failed: %w", err)
		}
	}

	return nil
}

func (s *SkiSessionService) GetPhotoReader(ctx context.Context, objectName string) (*minio.Object, error) {
	bucketName := "ski-session-photos"
	object, err := s.minio.GetObject(ctx, bucketName, objectName, minio.GetObjectOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to get photo from MinIO: %w", err)
	}
	return object, nil
}

func (s *SkiSessionService) FinishSession(ctx context.Context, sessionID uuid.UUID) error {
	now := time.Now()
	err := s.store.SkiSession().Update(ctx, sessionID, now)

	if err != nil {
		return fmt.Errorf("failed to finish ski session: %w", err)
	}

	go func() {
		bgCtx := context.Background()
		if err := s.processSessionAsync(bgCtx, sessionID); err != nil {
			s.logger.Error("failed to process session asynchronously", "session_id", sessionID, "error", err)
		}
	}()

	return nil
}

func (s *SkiSessionService) processSkiRunsAsync(ctx context.Context, sessionID uuid.UUID) error {
	return s.processSessionAsync(ctx, sessionID)
}

func (s *SkiSessionService) processSessionAsync(ctx context.Context, sessionID uuid.UUID) error {
	s.logger.Info("starting session processing", "session_id", sessionID)

	// 1. Get the session details to know the activity type
	session, err := s.store.SkiSession().GetByID(ctx, sessionID)
	if err != nil {
		return fmt.Errorf("failed to get session details: %w", err)
	}

	// 2. Get all points for the session
	points, err := s.store.SessionPoint().GetBySessionID(ctx, sessionID)
	if err != nil || len(points) == 0 {
		s.logger.Warn("no points found for session", "session_id", sessionID)
		return nil
	}

	// 3. Apply noise filter (Simple Moving Average)
	smoothedPoints := s.applyMovingAverage(points, 3)

	if isSnowActivity(session.ActivityType) {
		// --- SNOW PIPELINE: Segmentation into lifts & runs + Map Matching ---
		s.logger.Info("executing snow processing pipeline", "session_id", sessionID, "activity", session.ActivityType)
		segments := s.segmentTrack(smoothedPoints, session.ActivityType)

		for _, seg := range segments {
			if seg.Type == "run" && len(seg.Points) > 10 {
				if err := s.processRunEnrichment(ctx, sessionID, seg.Points); err != nil {
					s.logger.Error("failed to process and enrich detected run", "error", err)
				}
			}
		}

		// Calculate session-wide metrics for snow
		sessionMetrics := s.calculateSnowSessionMetrics(smoothedPoints, session.StartTime, session.EndTime)
		if err := s.store.SkiSession().UpdateMetrics(ctx, sessionID, sessionMetrics); err != nil {
			s.logger.Error("failed to update snow session metrics", "session_id", sessionID, "error", err)
		}
	} else {
		// --- OUTDOOR / GENERAL PIPELINE: Walk, Hike, Bike, Car, General ---
		s.logger.Info("executing outdoor processing pipeline", "session_id", sessionID, "activity", session.ActivityType)
		outdoorMetrics := s.calculateOutdoorSessionMetrics(smoothedPoints, session.ActivityType, session.StartTime, session.EndTime)
		if err := s.store.SkiSession().UpdateMetrics(ctx, sessionID, outdoorMetrics); err != nil {
			s.logger.Error("failed to update outdoor session metrics", "session_id", sessionID, "error", err)
		}
	}

	s.logger.Info("session processing completed", "session_id", sessionID)
	return nil
}

func (s *SkiSessionService) applyMovingAverage(points []models.SessionPoint, windowSize int) []models.SessionPoint {
	if len(points) < windowSize {
		return points
	}
	smoothed := make([]models.SessionPoint, len(points))
	copy(smoothed, points)

	half := windowSize / 2
	for i := half; i < len(points)-half; i++ {
		var sumAlt, sumSpeed float64
		for j := i - half; j <= i+half; j++ {
			sumAlt += points[j].Altitude
			sumSpeed += points[j].Speed
		}
		smoothed[i].Altitude = sumAlt / float64(windowSize)
		smoothed[i].Speed = sumSpeed / float64(windowSize)
	}
	return smoothed
}

type TrackSegment struct {
	Type   string
	Points []models.SessionPoint
}

func (s *SkiSessionService) segmentTrack(points []models.SessionPoint, activityType string) []TrackSegment {
	var segments []TrackSegment
	if len(points) == 0 {
		return segments
	}

	currentType := "unknown"
	var currentPoints []models.SessionPoint

	minSpeedInactive := 0.5 // m/s
	inactivityDuration := 2 * time.Minute
	runMinSpeed := 1.0 // m/s

	if activityType == "snow" {
		minSpeedInactive = 0.3
		inactivityDuration = 4 * time.Minute
		runMinSpeed = 0.4
	}

	for i := 0; i < len(points); i++ {
		p := points[i]

		// Check for prolonged stops
		if p.Speed < minSpeedInactive {
			if s.isProlongedStop(points, i, inactivityDuration, runMinSpeed) {
				if currentType == "run" {
					for i < len(points) && points[i].Speed < minSpeedInactive {
						currentPoints = append(currentPoints, points[i])
						i++
					}
					i--
					continue
				}

				if len(currentPoints) > 0 {
					segments = append(segments, TrackSegment{Type: currentType, Points: currentPoints})
					currentPoints = []models.SessionPoint{}
				}
				currentType = "inactive"
				for i < len(points) && points[i].Speed < minSpeedInactive {
					currentPoints = append(currentPoints, points[i])
					i++
				}
				i--
				continue
			}
		}

		// Altitude and speed heuristic
		pointType := currentType
		if i > 0 {
			altDiff := p.Altitude - points[i-1].Altitude
			if altDiff > 0.8 {
				pointType = "lift"
			} else if altDiff < -0.8 && p.Speed > runMinSpeed {
				pointType = "run"
			}
		}

		if currentType == "unknown" {
			currentType = pointType
		}

		if currentType == pointType {
			currentPoints = append(currentPoints, p)
		} else {
			if len(currentPoints) > 0 {
				segments = append(segments, TrackSegment{Type: currentType, Points: currentPoints})
			}
			currentType = pointType
			currentPoints = []models.SessionPoint{p}
		}
	}

	if len(currentPoints) > 0 {
		segments = append(segments, TrackSegment{Type: currentType, Points: currentPoints})
	}

	return segments
}

func (s *SkiSessionService) isProlongedStop(points []models.SessionPoint, currentIndex int, threshold time.Duration, runMinSpeed float64) bool {
	startTime := points[currentIndex].Timestamp
	for j := currentIndex; j < len(points); j++ {
		if points[j].Speed > runMinSpeed {
			return points[j].Timestamp.Sub(startTime) >= threshold
		}
	}
	return false
}

func (s *SkiSessionService) processRunEnrichment(ctx context.Context, sessionID uuid.UUID, runPoints []models.SessionPoint) error {
	if len(runPoints) == 0 {
		return nil
	}

	// 1. Calculate physical metrics of the run (Vertical drop, speeds, distance)
	metrics := s.calculatePhysicalMetrics(runPoints)

	// 2. Perform spatial Map Matching using PostGIS and the geometry_geojson (jsonb) columns
	matchedPisteID, difficulty, pisteName, err := s.findMatchedPiste(ctx, runPoints)
	if err != nil {
		s.logger.Warn("could not match run to any piste", "error", err)
	}
	metrics.MatchedPisteID = matchedPisteID
	metrics.PredominantDiff = difficulty

	// 3. Create the processed run model to save it in the database
	skiRun := &models.SkiRun{
		SessionID:       sessionID,
		VerticalDrop:    metrics.VerticalDrop,
		MaxSpeed:        metrics.MaxSpeed,
		AvgSpeed:        metrics.AvgSpeed,
		TotalDistance:   metrics.TotalDistance,
		ElevationGain:   metrics.ElevationGain,
		ElevationLoss:   metrics.ElevationLoss,
		MatchedPisteID:  metrics.MatchedPisteID,
		PisteName:       pisteName,
		PredominantDiff: metrics.PredominantDiff,
		TotalPoints:     len(runPoints),
	}
	_, err = s.store.SkiRun().Create(ctx, skiRun)
	if err != nil {
		return fmt.Errorf("failed to save enriched ski run: %w", err)
	}

	pName := "none"
	if pisteName != nil {
		pName = *pisteName
	}

	s.logger.Info("run processed and enriched",
		"session_id", sessionID,
		"piste_id", metrics.MatchedPisteID,
		"piste_name", pName,
		"difficulty", metrics.PredominantDiff,
		"distance_m", metrics.TotalDistance,
	)

	return nil
}

// -------------------------------------------------------------------------
// Auxiliary functions for metrics calculation and map matching
// -------------------------------------------------------------------------
func parsePointGeom(geom string) (lon float64, lat float64, ok bool) {
	if geom == "" {
		return 0, 0, false
	}

	clean := geom
	if idx := strings.Index(clean, "POINT("); idx != -1 {
		clean = clean[idx:]
	} else if idx := strings.Index(clean, "point("); idx != -1 {
		clean = clean[idx:]
	}

	var parsedLon, parsedLat float64
	if _, err := fmt.Sscanf(clean, "POINT(%f %f)", &parsedLon, &parsedLat); err != nil {
		if _, err2 := fmt.Sscanf(clean, "point(%f %f)", &parsedLon, &parsedLat); err2 != nil {
			return 0, 0, false
		}
	}

	return parsedLon, parsedLat, true
}

func calculateHaversineDistanceMeters(prev, curr models.SessionPoint) float64 {
	prevLon, prevLat, okPrev := parsePointGeom(prev.Geom)
	currLon, currLat, okCurr := parsePointGeom(curr.Geom)
	if !okPrev || !okCurr {
		return 0
	}

	const earthRadiusMeters = 6371000.0
	prevLatRad := prevLat * math.Pi / 180
	currLatRad := currLat * math.Pi / 180
	dLat := (currLat - prevLat) * math.Pi / 180
	dLon := (currLon - prevLon) * math.Pi / 180

	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(prevLatRad)*math.Cos(currLatRad)*
			math.Sin(dLon/2)*math.Sin(dLon/2)
	c := 2 * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))

	return earthRadiusMeters * c
}

func normalizeActivityType(activityType string, fallback string) string {
	act := strings.ToLower(strings.TrimSpace(activityType))
	if act == "" {
		act = strings.ToLower(strings.TrimSpace(fallback))
	}
	switch act {
	case "ski", "snowboard", "snow", "walk", "hike", "bike", "car", "general":
		return act
	default:
		if act == "" {
			return "ski"
		}
		return act
	}
}

func isSnowActivity(activityType string) bool {
	switch strings.ToLower(strings.TrimSpace(activityType)) {
	case "ski", "snowboard", "snow":
		return true
	default:
		return false
	}
}

func getMovingSpeedThreshold(activityType string) float64 {
	switch strings.ToLower(strings.TrimSpace(activityType)) {
	case "walk", "hike":
		return 0.3 // ~1.08 km/h
	case "bike":
		return 0.8 // ~2.88 km/h
	case "car":
		return 1.5 // ~5.4 km/h
	case "ski", "snowboard", "snow":
		return 0.5 // ~1.8 km/h
	default:
		return 0.5
	}
}

func getMaxSpeedThreshold(activityType string) float64 {
	switch strings.ToLower(strings.TrimSpace(activityType)) {
	case "walk", "hike":
		return 12.0 // ~43.2 km/h
	case "bike":
		return 35.0 // ~126 km/h
	case "car":
		return 80.0 // ~288 km/h
	case "ski", "snowboard", "snow":
		return 50.0 // ~180 km/h
	default:
		return 60.0
	}
}

func calculateDistance3DMeters(prev, curr models.SessionPoint) (d2D float64, d3D float64) {
	d2D = calculateHaversineDistanceMeters(prev, curr)
	altDiff := curr.Altitude - prev.Altitude
	d3D = math.Sqrt(d2D*d2D + altDiff*altDiff)
	return d2D, d3D
}

func calculateElevationGainLossHysteresis(points []models.SessionPoint, thresholdMeters float64) (gain float64, loss float64) {
	if len(points) < 2 {
		return 0, 0
	}

	if thresholdMeters <= 0 {
		thresholdMeters = 2.0
	}

	gain = 0.0
	loss = 0.0

	refAlt := points[0].Altitude
	currentTrend := 0 // 0: undecided, 1: climbing, -1: descending
	localExtremumAlt := refAlt

	for i := 1; i < len(points); i++ {
		alt := points[i].Altitude

		if currentTrend == 0 {
			if math.Abs(alt-refAlt) >= thresholdMeters {
				if alt > refAlt {
					currentTrend = 1
					gain += alt - refAlt
				} else {
					currentTrend = -1
					loss += refAlt - alt
				}
				localExtremumAlt = alt
			}
		} else if currentTrend == 1 { // Currently climbing
			if alt > localExtremumAlt {
				gain += alt - localExtremumAlt
				localExtremumAlt = alt
			} else if localExtremumAlt-alt >= thresholdMeters {
				currentTrend = -1
				loss += localExtremumAlt - alt
				localExtremumAlt = alt
			}
		} else if currentTrend == -1 { // Currently descending
			if alt < localExtremumAlt {
				loss += localExtremumAlt - alt
				localExtremumAlt = alt
			} else if alt-localExtremumAlt >= thresholdMeters {
				currentTrend = 1
				gain += alt - localExtremumAlt
				localExtremumAlt = alt
			}
		}
	}

	return gain, loss
}

func (s *SkiSessionService) calculateOutdoorSessionMetrics(points []models.SessionPoint, activityType string, startTime time.Time, endTime *time.Time) models.SessionMetrics {
	if len(points) == 0 {
		return models.SessionMetrics{}
	}

	movingThreshold := getMovingSpeedThreshold(activityType)
	maxSpeedLimit := getMaxSpeedThreshold(activityType)

	var totalDistance float64
	var maxSpeed float64
	var movingTime int64

	elevationGain, elevationLoss := calculateElevationGainLossHysteresis(points, 2.0)

	startAlt := points[0].Altitude
	endAlt := points[len(points)-1].Altitude
	verticalDrop := math.Max(0, startAlt-endAlt)

	for i := 0; i < len(points); i++ {
		p := points[i]

		if p.Speed > 0 && p.Speed <= maxSpeedLimit {
			if p.Speed > maxSpeed {
				maxSpeed = p.Speed
			}
		}

		if i > 0 {
			prev := points[i-1]
			_, d3D := calculateDistance3DMeters(prev, p)
			totalDistance += d3D

			timeDelta := p.Timestamp.Sub(prev.Timestamp).Seconds()
			if timeDelta > 0 && timeDelta <= 300 {
				effectiveSpeed := p.Speed
				if effectiveSpeed <= 0 && timeDelta > 0 {
					effectiveSpeed = d3D / timeDelta
				}

				if effectiveSpeed >= movingThreshold {
					movingTime += int64(timeDelta)
				}
			}
		}
	}

	var totalDuration int64
	if endTime != nil && !endTime.IsZero() && endTime.After(startTime) {
		totalDuration = int64(endTime.Sub(startTime).Seconds())
	} else if len(points) >= 2 {
		firstTime := points[0].Timestamp
		lastTime := points[len(points)-1].Timestamp
		if lastTime.After(firstTime) {
			totalDuration = int64(lastTime.Sub(firstTime).Seconds())
		}
	}
	if totalDuration <= 0 {
		totalDuration = movingTime
	}

	avgSpeed := 0.0
	if movingTime > 0 && totalDistance > 0 {
		avgSpeed = totalDistance / float64(movingTime)
	} else if totalDuration > 0 && totalDistance > 0 {
		avgSpeed = totalDistance / float64(totalDuration)
	}

	pace := 0.0
	distanceKm := totalDistance / 1000.0
	if distanceKm > 0.05 {
		timeForPaceSec := movingTime
		if timeForPaceSec <= 0 {
			timeForPaceSec = totalDuration
		}
		pace = (float64(timeForPaceSec) / 60.0) / distanceKm
	}

	return models.SessionMetrics{
		TotalDistance: totalDistance,
		MaxSpeed:      maxSpeed,
		VerticalDrop:  verticalDrop,
		AvgSpeed:      avgSpeed,
		ElevationGain: elevationGain,
		ElevationLoss: elevationLoss,
		MovingTime:    movingTime,
		Duration:      totalDuration,
		Pace:          pace,
	}
}

func (s *SkiSessionService) calculateSnowSessionMetrics(points []models.SessionPoint, startTime time.Time, endTime *time.Time) models.SessionMetrics {
	if len(points) == 0 {
		return models.SessionMetrics{}
	}

	startAlt := points[0].Altitude
	endAlt := points[len(points)-1].Altitude
	verticalDrop := math.Max(0, startAlt-endAlt)

	var maxSpeed float64
	var totalDistance float64
	var movingTime int64
	const movingThreshold = 0.5

	elevationGain, elevationLoss := calculateElevationGainLossHysteresis(points, 2.0)

	for i := 0; i < len(points); i++ {
		p := points[i]
		if p.Speed > 0 && p.Speed <= 50.0 {
			if p.Speed > maxSpeed {
				maxSpeed = p.Speed
			}
		}

		if i > 0 {
			prev := points[i-1]
			_, d3D := calculateDistance3DMeters(prev, p)
			totalDistance += d3D

			timeDelta := p.Timestamp.Sub(prev.Timestamp).Seconds()
			if timeDelta > 0 && timeDelta <= 300 {
				if p.Speed >= movingThreshold {
					movingTime += int64(timeDelta)
				}
			}
		}
	}

	var totalDuration int64
	if endTime != nil && !endTime.IsZero() && endTime.After(startTime) {
		totalDuration = int64(endTime.Sub(startTime).Seconds())
	} else if len(points) >= 2 {
		firstTime := points[0].Timestamp
		lastTime := points[len(points)-1].Timestamp
		if lastTime.After(firstTime) {
			totalDuration = int64(lastTime.Sub(firstTime).Seconds())
		}
	}
	if totalDuration <= 0 {
		totalDuration = movingTime
	}

	avgSpeed := 0.0
	if movingTime > 0 && totalDistance > 0 {
		avgSpeed = totalDistance / float64(movingTime)
	} else if totalDuration > 0 && totalDistance > 0 {
		avgSpeed = totalDistance / float64(totalDuration)
	}

	pace := 0.0
	distanceKm := totalDistance / 1000.0
	if distanceKm > 0.05 {
		timeForPaceSec := movingTime
		if timeForPaceSec <= 0 {
			timeForPaceSec = totalDuration
		}
		pace = (float64(timeForPaceSec) / 60.0) / distanceKm
	}

	return models.SessionMetrics{
		TotalDistance: totalDistance,
		MaxSpeed:      maxSpeed,
		VerticalDrop:  verticalDrop,
		AvgSpeed:      avgSpeed,
		ElevationGain: elevationGain,
		ElevationLoss: elevationLoss,
		MovingTime:    movingTime,
		Duration:      totalDuration,
		Pace:          pace,
	}
}

func (s *SkiSessionService) calculatePhysicalMetrics(points []models.SessionPoint) EnrichedRunMetrics {
	startAlt := points[0].Altitude
	endAlt := points[len(points)-1].Altitude
	verticalDrop := math.Max(0, startAlt-endAlt)

	maxSpeed := 0.0
	speedSum := 0.0
	elevationGain := 0.0
	elevationLoss := 0.0
	totalDistance := 0.0

	for i, p := range points {
		if p.Speed > maxSpeed {
			maxSpeed = p.Speed
		}
		speedSum += p.Speed

		if i > 0 {
			prev := points[i-1]
			altDiff := p.Altitude - prev.Altitude
			if altDiff > 0 {
				elevationGain += altDiff
			} else {
				elevationLoss += math.Abs(altDiff)
			}

			totalDistance += calculateHaversineDistanceMeters(prev, p)
		}
	}

	avgSpeed := speedSum / float64(len(points))

	return EnrichedRunMetrics{
		VerticalDrop:  verticalDrop,
		MaxSpeed:      maxSpeed,
		AvgSpeed:      avgSpeed,
		TotalDistance: totalDistance,
		ElevationGain: elevationGain,
		ElevationLoss: elevationLoss,
	}
}

func isHexHash(s string) bool {
	if len(s) < 16 || len(s) > 64 {
		return false
	}
	for _, c := range s {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}

// Map Matching adapted to read geometry from `geometry_geojson` (jsonb)
func (s *SkiSessionService) findMatchedPiste(ctx context.Context, points []models.SessionPoint) (pisteID *string, difficulty string, pisteName *string, err error) {
	if len(points) == 0 {
		return nil, "unknown", nil, nil
	}

	// 1. Build WKT LineString with the points of the detected run
	var validPoints []string
	for _, p := range points {
		lon, lat, ok := parsePointGeom(p.Geom)
		if ok {
			validPoints = append(validPoints, fmt.Sprintf("%f %f", lon, lat))
		}
	}
	if len(validPoints) < 2 {
		return nil, "unknown", nil, nil
	}

	wktLine := fmt.Sprintf("LINESTRING(%s)", strings.Join(validPoints, ", "))

	var result struct {
		ID         string
		Difficulty string
		Name       string
	}

	// Sample by distance rather than by recorded point so a long stop cannot
	// dominate the match. Reject weak or indistinguishable candidates.
	query := `
		WITH track AS (
			SELECT ST_GeomFromText(?, 4326) AS geom
		), track_length AS (
			SELECT geom, ST_Length(geom::geography) AS length_m FROM track
		), samples AS (
			SELECT ST_LineInterpolatePoint(t.geom::geography, i.value::float8 / counts.steps) AS geog
			FROM track_length t
			CROSS JOIN LATERAL (
				SELECT GREATEST(2, LEAST(200, CEIL(t.length_m / 15)::int)) AS steps
			) counts
			CROSS JOIN LATERAL generate_series(0, counts.steps) AS i(value)
			WHERE t.length_m >= 30
		), candidates AS (
			SELECT p.id, p.name, p.difficulty,
				ST_Force2D(ST_SetSRID(ST_GeomFromGeoJSON(p.geometry_geojson::text), 4326))::geography AS geog
			FROM ski_pistes p
			WHERE p.geometry_geojson->>'type' IN ('LineString', 'MultiLineString', 'Polygon', 'MultiPolygon')
		), nearby AS (
			SELECT c.*
			FROM candidates c, track_length t
			WHERE t.length_m >= 30 AND ST_DWithin(c.geog, t.geom::geography, 30)
		), distances AS (
			SELECT c.id, c.name, c.difficulty, ST_Distance(c.geog, s.geog) AS distance_m
			FROM nearby c CROSS JOIN samples s
		), scored AS (
			SELECT id, name, difficulty,
				AVG(GREATEST(0, 1 - distance_m / 30)) AS score,
				COUNT(*) FILTER (WHERE distance_m <= 30)::float8 / COUNT(*) AS coverage
			FROM distances
			GROUP BY id, name, difficulty
		), ranked AS (
			SELECT *, ROW_NUMBER() OVER (ORDER BY score DESC, coverage DESC, id) AS rank
			FROM scored
			WHERE coverage >= 0.6 AND score >= 0.3
		)
		SELECT COALESCE(best.id, '') AS id,
			COALESCE(best.difficulty, '') AS difficulty,
			COALESCE(best.name, '') AS name
		FROM (SELECT 1) anchor
		LEFT JOIN ranked best ON best.rank = 1 AND NOT EXISTS (
			SELECT 1 FROM ranked runner_up
			WHERE runner_up.rank = 2 AND best.score - runner_up.score < 0.1
		);
	`

	err = s.store.SkiSession().Raw(ctx, query, wktLine, &result)
	if err != nil {
		return nil, "unknown", nil, err
	}

	if result.ID == "" {
		return nil, "unknown", nil, nil
	}
	if result.Difficulty == "" {
		result.Difficulty = "unknown"
	}

	var matchedName *string
	cleanName := strings.TrimSpace(result.Name)
	if cleanName != "" && !isHexHash(cleanName) {
		matchedName = &cleanName
	}

	return &result.ID, result.Difficulty, matchedName, nil
}

// uploadPhotosWithRollback uploads photos to MinIO and rolls back in case of any failure.
// Returns the list of successfully uploaded object names or an error.
func (s *SkiSessionService) uploadPhotosWithRollback(ctx context.Context, bucketName string, sessionID string, photos []*multipart.FileHeader) ([]string, error) {
	var wg sync.WaitGroup
	errChan := make(chan error, len(photos))

	mu := sync.Mutex{}
	var uploadedObjects []string

	for index, fileHeader := range photos {
		wg.Add(1)

		go func(idx int, fh *multipart.FileHeader) {
			defer wg.Done()

			file, err := fh.Open()
			if err != nil {
				errChan <- fmt.Errorf("failed to open photo %d: %w", idx, err)
				return
			}
			defer file.Close()

			objectName := fmt.Sprintf("sessions/%s/photo_%d_%s", sessionID, idx, fh.Filename)

			contentType := fh.Header.Get("Content-Type")
			if contentType == "" {
				contentType = "image/jpeg"
			}

			_, err = s.minio.PutObject(
				ctx,
				bucketName,
				objectName,
				file,
				fh.Size,
				minio.PutObjectOptions{ContentType: contentType},
			)
			if err != nil {
				errChan <- fmt.Errorf("failed to upload photo %d to minio: %w", idx, err)
				return
			}

			mu.Lock()
			uploadedObjects = append(uploadedObjects, objectName)
			mu.Unlock()

		}(index, fileHeader)
	}

	wg.Wait()
	close(errChan)

	for err := range errChan {
		if err != nil {
			if len(uploadedObjects) > 0 {
				s.rollbackMinioUploads(ctx, bucketName, uploadedObjects)
			}
			return nil, err
		}
	}

	return uploadedObjects, nil
}

// rollbackMinioUploads deletes the uploaded photos from MinIO in case of a failure during the process.
func (s *SkiSessionService) rollbackMinioUploads(ctx context.Context, bucketName string, objectNames []string) {
	for _, objName := range objectNames {
		err := s.minio.RemoveObject(ctx, bucketName, objName, minio.RemoveObjectOptions{})
		if err != nil {
			s.logger.Error("failed to delete orphaned photo from minio during rollback", "object", objName, "error", err)
		} else {
			s.logger.Info("successfully cleaned up orphaned photo", "object", objName)
		}
	}
}
