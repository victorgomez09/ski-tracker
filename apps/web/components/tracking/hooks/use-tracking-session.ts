import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTranslation } from 'react-i18next';
import { SQLiteDatabase } from 'expo-sqlite';
import { useAuth } from 'context/auth.context';
import { useToast } from 'context/toast.context';
import api from 'interceptor/api';
import { API_BASE_URL } from 'constants/constants';
import { User } from 'models/user.model';
import { ActivityType, ACTIVITY_CONFIGS } from 'models/activity.model';
import {
    clearTrack,
    getAllPhotos,
    getAllPoints,
    savePointToLocalDB,
    TrackPoint,
} from 'tracking/database';
import {
    getInitialCurrentLocation,
    getPersistedTrackingState,
    persistTrackingClear,
    persistTrackingPause,
    persistTrackingResume,
    persistTrackingStart,
    startTracking,
    stopTracking,
} from 'tracking/task-manager';
import { batteryOptimizer } from 'tracking/battery-optimizer';
import { compressPointsPayload } from 'tracking/compression';
import { getTrackingElapsedSeconds, TrackingClock } from 'tracking/tracking-duration';
import { AppState } from 'react-native';

export interface UseTrackingSessionOptions {
    db: SQLiteDatabase;
    resortId?: string;
    activityType?: ActivityType;
}

export const useTrackingSession = ({ db, resortId, activityType = 'ski' }: UseTrackingSessionOptions) => {
    const { t } = useTranslation();
    const { user } = useAuth();
    const { showToast } = useToast();

    const [isTracking, setIsTracking] = useState(false);
    const [isPaused, setIsPaused] = useState(false);
    const [hasTrackData, setHasTrackData] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [isStartingTracking, setIsStartingTracking] = useState(false);
    const [trackPoints, setTrackPoints] = useState<TrackPoint[]>([]);
    const [elapsedSeconds, setElapsedSeconds] = useState(0);
    const [showUploadModal, setShowUploadModal] = useState(false);
    const [isPublic, setIsPublic] = useState(true);
    const clockRef = useRef<TrackingClock | null>(null);

    const updateElapsed = useCallback(() => {
        if (clockRef.current) {
            setElapsedSeconds(getTrackingElapsedSeconds(clockRef.current));
        }
    }, []);

    const resortIdRef = useRef(resortId);
    resortIdRef.current = resortId;

    const activityTypeRef = useRef<ActivityType>(activityType);
    activityTypeRef.current = activityType;

    // --- Load Points from SQLite ---
    const loadTrackPoints = useCallback(async () => {
        try {
            const points = await getAllPoints(db);
            setTrackPoints(points);
            setHasTrackData(points.length > 0);
            if (points.length > 0) {
                const last = points[points.length - 1];
                batteryOptimizer.updateGpsSpeed(last.speed);
            }
        } catch (e) {
            console.error('Error loading track points from SQLite:', e);
        }
    }, [db]);

    // Initial check on mount & session recovery
    useEffect(() => {
        const initSession = async () => {
            await loadTrackPoints();
            try {
                const persisted = await getPersistedTrackingState();
                if (persisted.isActive) {
                    setIsTracking(true);
                    setIsPaused(persisted.isPaused);
                    if (persisted.startTime !== null && Number.isFinite(persisted.startTime) &&
                        Number.isFinite(persisted.accumulatedPausedMs) &&
                        (!persisted.isPaused || (persisted.pausedTime !== null && Number.isFinite(persisted.pausedTime)))) {
                        clockRef.current = {
                            startTime: persisted.startTime,
                            pausedTime: persisted.isPaused ? persisted.pausedTime : null,
                            accumulatedPausedMs: persisted.accumulatedPausedMs,
                        };
                        updateElapsed();
                    } else {
                        console.error('Cannot restore tracking duration: invalid persisted timestamps');
                        showToast(t('tracking_duration_restore_error', 'No se pudo recuperar el tiempo de la sesión.'), 'error');
                    }

                    const curActivity = (persisted.activityType as ActivityType) || activityTypeRef.current || 'ski';
                    const activityConfig = ACTIVITY_CONFIGS[curActivity] || ACTIVITY_CONFIGS.ski;
                    let trackingTime = activityConfig.gpsTimeInterval;
                    const distanceInterval = activityConfig.gpsDistanceInterval;

                    if (curActivity === 'ski' || curActivity === 'snowboard') {
                        try {
                            const cachedTime = await AsyncStorage.getItem('CACHED_TIME_TRACKING');
                            if (cachedTime) {
                                trackingTime = parseInt(cachedTime, 10);
                            }
                        } catch {}
                    }

                    if (!persisted.isPaused) {
                        batteryOptimizer.start(trackingTime, distanceInterval);
                    }

                    // If tracking is active, not paused, but service died in background, restart service
                    if (!persisted.isPaused && !persisted.isServiceRunning) {
                        await startTracking(persisted.resortId || '', trackingTime, distanceInterval, curActivity);
                    }
                }
            } catch (e) {
                console.error('Error initializing tracking session:', e);
            }
        };

        initSession();
    }, [loadTrackPoints, showToast, t, updateElapsed]);

    // --- Live Duration Timer ---
    useEffect(() => {
        let timer: ReturnType<typeof setInterval> | undefined;
        if (isTracking && !isPaused) {
            updateElapsed();
            timer = setInterval(updateElapsed, 1000);
        }
        return () => {
            if (timer) clearInterval(timer);
        };
    }, [isTracking, isPaused, updateElapsed]);

    useEffect(() => {
        const subscription = AppState.addEventListener('change', (state) => {
            if (state === 'active' && isTracking) {
                updateElapsed();
                void loadTrackPoints();
            }
        });
        return () => subscription.remove();
    }, [isTracking, loadTrackPoints, updateElapsed]);

    // --- Periodic Points Refresh during Recording (Optimized to 12s to protect battery in cold) ---
    useEffect(() => {
        let interval: any;
        if (isTracking && !isPaused) {
            interval = setInterval(() => {
                loadTrackPoints();
            }, 12000);
        }
        return () => {
            if (interval) clearInterval(interval);
        };
    }, [isTracking, isPaused, loadTrackPoints]);

    // --- Start / Stop Tracking ---
    const toggleTracking = useCallback(async () => {
        if (isStartingTracking) return;
        setIsStartingTracking(true);

        try {
            if (isTracking) {
                // STOPPING TRACKING
                updateElapsed();
                clockRef.current = null;
                try {
                    batteryOptimizer.stop();
                    await stopTracking();
                    await persistTrackingClear();
                } catch (stopErr) {
                    console.error('Error in stopTracking():', stopErr);
                    showToast(`stopTracking error: ${stopErr instanceof Error ? stopErr.message : String(stopErr)}`, 'error', 15000);
                }

                setIsTracking(false);
                setIsPaused(false);

                let points: TrackPoint[] = [];
                try {
                    points = await getAllPoints(db);
                } catch (dbErr) {
                    console.error('Error in getAllPoints():', dbErr);
                }

                let photos: { id: number; file_uri: string }[] = [];
                try {
                    photos = await getAllPhotos(db);
                } catch (photoErr) {
                    console.error('Error in getAllPhotos():', photoErr);
                }

                setTrackPoints(points);
                const hasData = points.length > 0 || photos.length > 0;
                setHasTrackData(hasData);

                if (hasData) {
                    setShowUploadModal(true);
                } else {
                    showToast(t('no_points_recorded', 'Sesión detenida sin puntos grabados.'), 'info');
                }
            } else {
                // STARTING TRACKING
                await clearTrack(db);
                setTrackPoints([]);
                setHasTrackData(false);
                setElapsedSeconds(0);
                setShowUploadModal(false);

                const curActivity = activityTypeRef.current || 'ski';
                const activityConfig = ACTIVITY_CONFIGS[curActivity] || ACTIVITY_CONFIGS.ski;

                let trackingTime = activityConfig.gpsTimeInterval;
                const distanceInterval = activityConfig.gpsDistanceInterval;

                // For ski/snowboard, allow user's custom tracking interval if configured
                if (curActivity === 'ski' || curActivity === 'snowboard') {
                    if (user?.time_tracking) {
                        trackingTime = user.time_tracking;
                    }
                    try {
                        const cachedTime = await AsyncStorage.getItem('CACHED_TIME_TRACKING');
                        if (cachedTime) {
                            trackingTime = parseInt(cachedTime, 10);
                        }
                    } catch (e) {
                        console.warn('Could not load tracking time from cache:', e);
                    }
                }

                const currentResortId = resortIdRef.current || '';

                // Record initial point immediately
                const initialLoc = await getInitialCurrentLocation();
                if (initialLoc) {
                    try {
                        await savePointToLocalDB(
                            initialLoc.coords.latitude,
                            initialLoc.coords.longitude,
                            initialLoc.coords.altitude || 0,
                            initialLoc.coords.speed || 0,
                            null,
                            currentResortId || null,
                            initialLoc.timestamp,
                            db
                        );
                        const initPoints = await getAllPoints(db);
                        setTrackPoints(initPoints);
                        setHasTrackData(initPoints.length > 0);
                    } catch (e) {
                        console.error('Error saving initial point:', e);
                    }
                }

                const started = await startTracking(currentResortId, trackingTime, distanceInterval, curActivity);
                if (!started) {
                    showToast(t('tracking_start_permission_denied', 'Permiso de ubicación denegado.'), 'error');
                    return;
                }
                const startTime = await persistTrackingStart(currentResortId, curActivity);
                clockRef.current = { startTime, pausedTime: null, accumulatedPausedMs: 0 };
                batteryOptimizer.start(trackingTime, distanceInterval);
                setIsTracking(true);
                setIsPaused(false);
            }
        } catch (err) {
            const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
            console.error('Error toggling tracking:', err);
            if (message.startsWith('FOREGROUND_SERVICE_MISSING')) {
                showToast(t('tracking_start_foreground_service_required', 'Foreground service requerido'), 'error');
            } else {
                showToast(`Error: ${message}`, 'error', 15000);
            }
        } finally {
            setIsStartingTracking(false);
        }
    }, [isStartingTracking, isTracking, db, user, showToast, t, updateElapsed]);

    // --- Pause / Resume Tracking ---
    const togglePause = useCallback(async () => {
        if (!isTracking) return;

        if (isPaused) {
            const curActivity = activityTypeRef.current || 'ski';
            const activityConfig = ACTIVITY_CONFIGS[curActivity] || ACTIVITY_CONFIGS.ski;

            let trackingTime = activityConfig.gpsTimeInterval;
            const distanceInterval = activityConfig.gpsDistanceInterval;

            if (curActivity === 'ski' || curActivity === 'snowboard') {
                if (user?.time_tracking) {
                    trackingTime = user.time_tracking;
                }
                try {
                    const cachedTime = await AsyncStorage.getItem('CACHED_TIME_TRACKING');
                    if (cachedTime) {
                        trackingTime = parseInt(cachedTime, 10);
                    }
                } catch (e) {
                    console.warn('Could not load tracking time from cache:', e);
                }
            }

            const currentResortId = resortIdRef.current || '';
            try {
                const started = await startTracking(currentResortId, trackingTime, distanceInterval, curActivity);
                if (started) {
                    const accumulatedPausedMs = await persistTrackingResume();
                    if (clockRef.current) {
                        clockRef.current = { ...clockRef.current, pausedTime: null, accumulatedPausedMs };
                        updateElapsed();
                    }
                    batteryOptimizer.start(trackingTime, distanceInterval);
                    setIsPaused(false);
                } else {
                    showToast(t('tracking_resume_failed', 'Error al reanudar seguimiento'), 'error');
                }
            } catch (error) {
                console.error('Error resuming tracking:', error);
                showToast(t('tracking_resume_failed', 'Error al reanudar seguimiento'), 'error');
            }
        } else {
            try {
                batteryOptimizer.stop();
                await stopTracking();
                const pausedTime = await persistTrackingPause();
                if (clockRef.current) {
                    clockRef.current = { ...clockRef.current, pausedTime };
                    updateElapsed();
                }
                setIsPaused(true);
            } catch (error) {
                console.error('Error pausing tracking:', error);
                showToast(t('tracking_pause_failed', 'Error al pausar seguimiento'), 'error');
            }
        }
    }, [isTracking, isPaused, user, showToast, t, updateElapsed]);

    // --- Discard Track ---
    const discardTrack = useCallback(async () => {
        try {
            batteryOptimizer.stop();
            await stopTracking();
            await clearTrack(db);
            await persistTrackingClear();
            clockRef.current = null;
            setTrackPoints([]);
            setHasTrackData(false);
            setShowUploadModal(false);
            setElapsedSeconds(0);
            setIsTracking(false);
            showToast(t('track_discarded', 'Sesión descartada.'), 'info');
        } catch (e) {
            console.error('Error discarding track:', e);
        }
    }, [db, showToast, t]);

    // --- Upload Track ---
    const uploadTrack = useCallback(async () => {
        setIsLoading(true);
        try {
            const points = await getAllPoints(db);
            const photos = await getAllPhotos(db);

            if (points.length === 0) {
                showToast(t('no_tracking_data', 'No hay datos de tracking para subir.'), 'info');
                setIsLoading(false);
                setShowUploadModal(false);
                return;
            }

            const formData = new FormData();
            const currentResortId = resortIdRef.current || points[0]?.resort_id || '';

            // 1. Refresh tracking settings if possible
            try {
                const userRequest = await api.get<User>('/users/me');
                if (userRequest.status === 200 && userRequest.data) {
                    const userTrackingTime = userRequest.data.time_tracking || 5000;
                    await AsyncStorage.setItem('CACHED_TIME_TRACKING', userTrackingTime.toString());
                }
            } catch (e) {
                console.warn('Could not fetch user settings during upload:', e);
            }

            const curActivity = activityTypeRef.current || activityType || 'ski';
            const startPayload: any = {
                isPublic: isPublic,
                activityType: curActivity,
            };
            if (currentResortId) {
                startPayload.resortId = currentResortId;
            }

            const startResponse = await api.post(`${API_BASE_URL}/ski-sessions`, startPayload);
            if (startResponse.status !== 201) {
                throw new Error('Failed to start session on backend');
            }

            const sessionId = startResponse.data.sessionId;

            photos.forEach((photo, index) => {
                if (photo && photo.file_uri) {
                    formData.append('photos', {
                        uri: photo.file_uri,
                        type: 'image/jpeg',
                        name: `session_photo_${index}.jpg`,
                    } as any);
                }
            });

            // 2. Upload points with Gzip compression (85-90% data and cellular battery reduction)
            const pointsPayload = points.map((p) => ({
                lat: p.lat,
                lon: p.lon,
                altitude: p.alt,
                speed: p.speed,
                timestamp: new Date(p.timestamp).toISOString(),
            }));

            const compression = compressPointsPayload(pointsPayload);
            console.log(`[Batch Ingestion] Subiendo ${points.length} puntos. Compresión Gzip: ${compression.savingsText}`);

            formData.append('points_gzip', compression.compressedBase64);

            let pointsResponse;
            try {
                pointsResponse = await api.post(
                    `${API_BASE_URL}/ski-sessions/${sessionId}/points`,
                    formData,
                    {
                        headers: {
                            'Content-Type': 'multipart/form-data',
                        },
                    }
                );
            } catch (postErr: any) {
                // Si el servidor fuera una versión antigua que no soporte points_gzip, reintentar con points uncompressed
                if (postErr?.response?.status === 400) {
                    console.warn('[Batch Ingestion] Servidor solicitó formato uncompressed, reintentando...');
                    const fallbackFormData = new FormData();
                    photos.forEach((photo, index) => {
                        if (photo && photo.file_uri) {
                            fallbackFormData.append('photos', {
                                uri: photo.file_uri,
                                type: 'image/jpeg',
                                name: `session_photo_${index}.jpg`,
                            } as any);
                        }
                    });
                    fallbackFormData.append('points', JSON.stringify({ points: pointsPayload }));
                    pointsResponse = await api.post(
                        `${API_BASE_URL}/ski-sessions/${sessionId}/points`,
                        fallbackFormData,
                        {
                            headers: {
                                'Content-Type': 'multipart/form-data',
                            },
                        }
                    );
                } else {
                    throw postErr;
                }
            }

            if (pointsResponse.status !== 200) {
                throw new Error('Failed to upload points');
            }

            // 3. Finish session
            const finishResponse = await api.post(`${API_BASE_URL}/ski-sessions/${sessionId}/finish`, {});

            if (finishResponse.status === 200 || finishResponse.status === 201) {
                batteryOptimizer.stop();
                showToast(`${t('track_uploaded_success', 'Sesión subida con éxito.')} (${compression.savingsText})`, 'success');
                await stopTracking();
                await clearTrack(db);
                await persistTrackingClear();
                setTrackPoints([]);
                setHasTrackData(false);
                setIsTracking(false);
                setShowUploadModal(false);
                setElapsedSeconds(0);
            }
        } catch (error) {
            console.error('Error uploading track:', error);
            showToast(t('error_uploading_track', 'Error al subir la sesión.'), 'error');
        } finally {
            setIsLoading(false);
            setIsStartingTracking(false);
        }
    }, [db, isPublic, activityType, showToast, t]);

    return {
        // State
        isTracking,
        isPaused,
        hasTrackData,
        isLoading,
        isStartingTracking,
        trackPoints,
        elapsedSeconds,
        showUploadModal,
        isPublic,
        // Setters
        setShowUploadModal,
        setIsPublic,
        // Actions
        toggleTracking,
        togglePause,
        discardTrack,
        uploadTrack,
        loadTrackPoints,
    };
};
