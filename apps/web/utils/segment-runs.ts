// Must stay in sync with buildSkiRuns in apps/api/internal/service/ski_session_service.go
const MOVING_SPEED = 0.5; // m/s
const RUN_REVERSAL_METERS = 20;
const MIN_RUN_POINTS = 11;

// Returns the downhill runs of a track. Only points in motion count, so stops never split a run.
export function segmentRuns<T extends { altitude: number; speed: number }>(trackPoints: T[]): T[][] {
    const points = trackPoints.filter((p) => p.speed >= MOVING_SPEED);
    const altitudes = points.map((p, i) =>
        i > 0 && i < points.length - 1
            ? (points[i - 1].altitude + p.altitude + points[i + 1].altitude) / 3
            : p.altitude
    );

    const runs: T[][] = [];
    let type: 'unknown' | 'run' | 'lift' = 'unknown';
    let start = 0;
    let low = 0;
    let high = 0;

    const cut = (at: number) => {
        if (type === 'run' && at - start >= MIN_RUN_POINTS) {
            runs.push(points.slice(start, at));
        }
        start = at;
    };

    altitudes.forEach((altitude, i) => {
        if (altitude < altitudes[low]) low = i;
        if (altitude > altitudes[high]) high = i;

        if (type !== 'lift' && altitude - altitudes[low] >= RUN_REVERSAL_METERS) {
            cut(low);
            type = 'lift';
            high = i;
        } else if (type !== 'run' && altitudes[high] - altitude >= RUN_REVERSAL_METERS) {
            cut(high);
            type = 'run';
            low = i;
        }
    });
    cut(points.length);

    return runs;
}
