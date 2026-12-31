package service

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
	"github.com/uptrace/bun/driver/pgdriver"
	"github.com/victorgomez09/ski-tracker/internal/models"
	"github.com/victorgomez09/ski-tracker/internal/store"
)

type matchingTestStore struct {
	store.Store
	session store.SkiSessionStore
}

func (s matchingTestStore) SkiSession() store.SkiSessionStore { return s.session }

type matchingTestSessionStore struct {
	store.SkiSessionStore
	db *bun.DB
}

func (s matchingTestSessionStore) Raw(ctx context.Context, query, wktLine string, result interface{}) error {
	return s.db.NewRaw(query, wktLine).Scan(ctx, result)
}

func TestFindMatchedPistePostGIS(t *testing.T) {
	dsn := os.Getenv("SKI_TRACKER_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("SKI_TRACKER_TEST_DATABASE_URL is not set")
	}

	sqlDB := sql.OpenDB(pgdriver.NewConnector(pgdriver.WithDSN(dsn)))
	sqlDB.SetMaxOpenConns(1)
	db := bun.NewDB(sqlDB, pgdialect.New())
	t.Cleanup(func() { _ = db.Close() })
	ctx := context.Background()

	_, err := db.ExecContext(ctx, `CREATE TEMP TABLE ski_pistes (
		id text PRIMARY KEY, name text, difficulty text, geometry_geojson jsonb NOT NULL
	)`)
	if err != nil {
		t.Fatal(err)
	}
	svc := &SkiSessionService{store: matchingTestStore{session: matchingTestSessionStore{db: db}}}
	points := make([]models.SessionPoint, 0, 31)
	for i := 0; i <= 10; i++ {
		point := models.SessionPoint{Geom: fmt.Sprintf("POINT(%.7f 0)", float64(i)/1000)}
		points = append(points, point)
		if i == 5 {
			for j := 0; j < 20; j++ {
				points = append(points, point)
			}
		}
	}

	tests := []struct {
		name   string
		pistes []struct{ id, name, geometry string }
		track  []models.SessionPoint
		wantID string
	}{
		{
			name: "crossing named piste does not beat the unnamed piste followed",
			pistes: []struct{ id, name, geometry string }{
				{"followed", "", "LINESTRING(0 0, 0.01 0)"},
				{"crossing", "Crossing", "LINESTRING(0.005 -0.005, 0.005 0.005)"},
			},
			wantID: "followed",
		},
		{
			name: "distant piste is not matched",
			pistes: []struct{ id, name, geometry string }{
				{"distant", "Distant", "LINESTRING(0 0.01, 0.01 0.01)"},
			},
		},
		{
			name: "crossing alone is not enough",
			pistes: []struct{ id, name, geometry string }{
				{"crossing", "Crossing", "LINESTRING(0.005 -0.005, 0.005 0.005)"},
			},
		},
		{
			name: "marginal proximity along the whole run is not enough",
			pistes: []struct{ id, name, geometry string }{
				{"marginal", "Marginal", "LINESTRING(0 0.00026, 0.01 0.00026)"},
			},
		},
		{
			name: "piste covering less than 60 percent is not matched",
			pistes: []struct{ id, name, geometry string }{
				{"partial", "Partial", "LINESTRING(0 0, 0.005 0)"},
			},
		},
		{
			name: "closest parallel piste wins",
			pistes: []struct{ id, name, geometry string }{
				{"followed", "Followed", "LINESTRING(0 0, 0.01 0)"},
				{"parallel", "Parallel", "LINESTRING(0 0.00009, 0.01 0.00009)"},
			},
			wantID: "followed",
		},
		{
			name: "indistinguishable pistes are not matched",
			pistes: []struct{ id, name, geometry string }{
				{"first", "First", "LINESTRING(0 0.00001, 0.01 0.00001)"},
				{"second", "Second", "LINESTRING(0 -0.00001, 0.01 -0.00001)"},
			},
		},
		{
			name: "polygon containing the run",
			pistes: []struct{ id, name, geometry string }{
				{"area", "Area", "POLYGON((-0.001 -0.0001, 0.011 -0.0001, 0.011 0.0001, -0.001 0.0001, -0.001 -0.0001))"},
			},
			wantID: "area",
		},
		{
			name: "stationary track is not matched",
			pistes: []struct{ id, name, geometry string }{
				{"near", "Near", "LINESTRING(0 0, 0.01 0)"},
			},
			track: []models.SessionPoint{{Geom: "POINT(0 0)"}, {Geom: "POINT(0 0)"}},
		},
		{name: "no pistes"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := db.ExecContext(ctx, "DELETE FROM ski_pistes"); err != nil {
				t.Fatal(err)
			}
			for _, piste := range tt.pistes {
				_, err := db.NewRaw(`INSERT INTO ski_pistes (id, name, geometry_geojson)
					VALUES (?, ?, ST_AsGeoJSON(ST_GeomFromText(?, 4326))::jsonb)`,
					piste.id, piste.name, piste.geometry).Exec(ctx)
				if err != nil {
					t.Fatal(err)
				}
			}
			track := tt.track
			if track == nil {
				track = points
			}
			id, difficulty, _, err := svc.findMatchedPiste(ctx, track)
			if err != nil {
				t.Fatal(err)
			}
			if tt.wantID == "" {
				if id != nil || difficulty != "unknown" {
					t.Fatalf("expected no match, got id=%v difficulty=%q", id, difficulty)
				}
			} else if id == nil || *id != tt.wantID {
				t.Fatalf("expected piste %q, got %v", tt.wantID, id)
			}
		})
	}
}

func TestNormalizeActivityType(t *testing.T) {
	tests := []struct {
		input    string
		fallback string
		expected string
	}{
		{"ski", "", "ski"},
		{"SKI", "", "ski"},
		{"Snowboard", "", "snowboard"},
		{"walk", "", "walk"},
		{"HIKE", "", "hike"},
		{"bike", "", "bike"},
		{"car", "", "car"},
		{"general", "", "general"},
		{"", "walk", "walk"},
		{"", "", "ski"},
		{"unknown_activity", "", "unknown_activity"},
	}

	for _, tt := range tests {
		result := normalizeActivityType(tt.input, tt.fallback)
		if result != tt.expected {
			t.Errorf("normalizeActivityType(%q, %q) = %q; expected %q", tt.input, tt.fallback, result, tt.expected)
		}
	}
}

func TestIsSnowActivity(t *testing.T) {
	snowActivities := []string{"ski", "SKI", "snowboard", "Snowboard", "snow", "SNOW"}
	for _, act := range snowActivities {
		if !isSnowActivity(act) {
			t.Errorf("isSnowActivity(%q) should be true", act)
		}
	}

	outdoorActivities := []string{"walk", "hike", "bike", "car", "general", "running"}
	for _, act := range outdoorActivities {
		if isSnowActivity(act) {
			t.Errorf("isSnowActivity(%q) should be false", act)
		}
	}
}

func TestCalculateDistance3DMeters(t *testing.T) {
	p1 := models.SessionPoint{
		Geom:     "SRID=4326;POINT(0.0000 0.0000)",
		Altitude: 1000.0,
	}
	p2 := models.SessionPoint{
		Geom:     "SRID=4326;POINT(0.0000 0.0000)", // Same coordinates, 100m vertical
		Altitude: 1100.0,
	}

	d2D, d3D := calculateDistance3DMeters(p1, p2)
	if d2D != 0 {
		t.Errorf("expected 2D distance 0, got %f", d2D)
	}
	if math.Abs(d3D-100.0) > 0.001 {
		t.Errorf("expected 3D distance 100.0, got %f", d3D)
	}
}

func TestCalculateElevationGainLossHysteresis(t *testing.T) {
	// Scenario: flat walk with GPS noise oscillating +/- 0.8m around 1000m
	// With threshold = 2.0m, gain and loss should both be 0.
	noisyPoints := []models.SessionPoint{
		{Altitude: 1000.0},
		{Altitude: 1000.8},
		{Altitude: 999.3},
		{Altitude: 1000.5},
		{Altitude: 999.7},
		{Altitude: 1000.0},
	}

	gain, loss := calculateElevationGainLossHysteresis(noisyPoints, 2.0)
	if gain != 0 || loss != 0 {
		t.Errorf("expected 0 gain and 0 loss for micro noise, got gain=%f, loss=%f", gain, loss)
	}

	// Scenario 2: Clear hill climb of 50m, small dip of 0.5m (ignored), continue climb of 50m, then descent of 100m
	profilePoints := []models.SessionPoint{
		{Altitude: 1000.0},
		{Altitude: 1050.0}, // +50m
		{Altitude: 1049.5}, // -0.5m (within 2m noise band, ignored)
		{Altitude: 1100.0}, // +50m (total climb: +100m)
		{Altitude: 1000.0}, // -100m descent (total loss: 100m)
	}

	gain, loss = calculateElevationGainLossHysteresis(profilePoints, 2.0)
	if math.Abs(gain-100.0) > 0.01 {
		t.Errorf("expected gain ~100.0m, got %f", gain)
	}
	if math.Abs(loss-100.0) > 0.01 {
		t.Errorf("expected loss ~100.0m, got %f", loss)
	}
}

func TestSegmentTrackKeepsRunAcrossProlongedStop(t *testing.T) {
	svc := &SkiSessionService{}
	start := time.Date(2026, 9, 3, 10, 0, 0, 0, time.UTC)

	// Descends 200m, rides 200m up and descends again, stopping halfway down the first run.
	track := func(stoppedPoints int) []models.SessionPoint {
		var points []models.SessionPoint
		add := func(altitude, speed float64) {
			points = append(points, models.SessionPoint{
				Altitude:  altitude,
				Speed:     speed,
				Timestamp: start.Add(time.Duration(len(points)) * time.Second),
			})
		}
		for alt := 2000.0; alt >= 1900; alt -= 5 {
			add(alt, 8)
		}
		for i := 0; i < stoppedPoints; i++ {
			add(1900+float64(i%3)*15, 0) // GPS altitude noise while standing still
		}
		add(1908, 3) // short uphill inside the piste
		for alt := 1895.0; alt >= 1800; alt -= 5 {
			add(alt, 8)
		}
		for alt := 1810.0; alt <= 2000; alt += 10 {
			add(alt, 3)
		}
		for alt := 1990.0; alt >= 1800; alt -= 10 {
			add(alt, 8)
		}
		return points
	}

	ctx := context.Background()
	want, _ := svc.buildSkiRuns(ctx, uuid.Nil, track(0))
	if len(want) != 2 {
		t.Fatalf("expected two runs, got %d", len(want))
	}
	for _, stopped := range []int{5, 3600} {
		got, _ := svc.buildSkiRuns(ctx, uuid.Nil, track(stopped))
		// Stops shift later timestamps, which only affects CreatedAt.
		for i := range got {
			if i < len(want) {
				got[i].CreatedAt = want[i].CreatedAt
			}
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%d stopped points changed the runs: got %+v, want %+v", stopped, got, want)
		}
	}
}

func TestCalculateOutdoorSessionMetrics(t *testing.T) {
	svc := &SkiSessionService{}

	baseTime := time.Date(2026, 9, 3, 10, 0, 0, 0, time.UTC)

	// Create 100 points, 1 second apart, covering ~1km walk at 1.4 m/s (~5 km/h)
	points := make([]models.SessionPoint, 0, 100)
	lat := 42.0
	lon := 1.0
	alt := 1500.0

	for i := 0; i < 100; i++ {
		ts := baseTime.Add(time.Duration(i) * time.Second)
		// Approx 0.000012 degrees lat is ~1.33 meters
		lat += 0.000012
		// Ascend 10cm per point -> 10 meters total climb over 100 points
		alt += 0.1
		speed := 1.4 // m/s

		points = append(points, models.SessionPoint{
			Geom:      fmt.Sprintf("POINT(%f %f)", lon, lat),
			Altitude:  alt,
			Speed:     speed,
			Timestamp: ts,
		})
	}

	endTime := baseTime.Add(100 * time.Second)
	metrics := svc.calculateOutdoorSessionMetrics(points, "walk", baseTime, &endTime)

	if metrics.TotalDistance <= 0 {
		t.Errorf("expected positive total distance, got %f", metrics.TotalDistance)
	}
	if metrics.MovingTime <= 0 {
		t.Errorf("expected positive moving time, got %d", metrics.MovingTime)
	}
	if metrics.AvgSpeed <= 0 {
		t.Errorf("expected positive average speed, got %f", metrics.AvgSpeed)
	}
	if metrics.ElevationGain < 9.0 || metrics.ElevationGain > 11.0 {
		t.Errorf("expected elevation gain ~10m, got %f", metrics.ElevationGain)
	}
	if metrics.Pace <= 0 {
		t.Errorf("expected positive pace in min/km, got %f", metrics.Pace)
	}
}
