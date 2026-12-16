export interface TrackingClock {
    startTime: number;
    pausedTime: number | null;
    accumulatedPausedMs: number;
}

export const getTrackingElapsedSeconds = (clock: TrackingClock, now = Date.now()): number => {
    const endTime = clock.pausedTime ?? now;
    return Math.max(0, Math.floor((endTime - clock.startTime - clock.accumulatedPausedMs) / 1000));
};
