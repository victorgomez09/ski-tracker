import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Battery from 'expo-battery';
import { Accelerometer } from 'expo-sensors';
import { updateTrackingInterval } from './task-manager';

export type MotionState = 'STATIC' | 'MOVING' | 'MOVING_FAST' | 'UNKNOWN';
export type PowerProfile = 'NORMAL' | 'BATTERY_SAVER' | 'EXTREME_COLD';

export interface BatteryOptimizerState {
    motionState: MotionState;
    powerProfile: PowerProfile;
    batteryLevel: number | null; // 0 to 100, or unavailable
    isCharging: boolean;
    isLowPowerMode: boolean;
    adaptiveGpsEnabled: boolean;
    extremeColdMode: boolean;
    oledPureBlackEnabled: boolean;
    currentIntervalMs: number;
    currentDistanceMeters: number;
    stationarySeconds: number;
    energySavedPercentEstimate: number;
}

export const BATTERY_STORAGE_KEYS = {
    ADAPTIVE_GPS: 'BATTERY_ADAPTIVE_GPS_ENABLED',
    EXTREME_COLD: 'BATTERY_EXTREME_COLD_ENABLED',
    OLED_PURE_BLACK: 'BATTERY_OLED_PURE_BLACK_ENABLED',
};

// Singleton manager
class BatteryOptimizerManager {
    private isRunning = false;
    private motionGeneration = 0;
    private accelSubscription: any = null;
    private batteryLevelSub: any = null;
    private batteryStateSub: any = null;
    private lowPowerSub: Battery.Subscription | null = null;
    private batteryAppStateSub: { remove: () => void } | null = null;
    private batteryRefreshTimer: ReturnType<typeof setInterval> | null = null;
    private batteryMonitoring = false;
    private batteryMonitoringReady = false;
    private batteryMonitoringGeneration = 0;
    private batteryLevelVersion = 0;
    private batteryStateVersion = 0;
    private lowPowerVersion = 0;
    private appliedBatteryLevelVersion = 0;
    private appliedBatteryStateVersion = 0;
    private appliedLowPowerVersion = 0;

    private motionState: MotionState = 'UNKNOWN';
    private powerProfile: PowerProfile = 'NORMAL';
    private batteryLevel: number | null = null;
    private isCharging: boolean = false;
    private isLowPowerMode: boolean = false;

    private adaptiveGpsEnabled: boolean = true;
    private extremeColdMode: boolean = false;
    private oledPureBlackEnabled: boolean = false;

    private currentIntervalMs: number = 5000;
    private currentDistanceMeters: number = 0;
    private baseIntervalMs: number = 5000;
    private baseDistanceMeters: number = 0;

    private accelBuffer: number[] = [];
    private readonly BUFFER_MAX = 20;
    private lastGpsSpeedKmH: number = 0;
    private stationarySeconds: number = 0;
    private stationaryTimer: any = null;
    private energySavedPercentEstimate: number = 0;

    private listeners = new Set<(state: BatteryOptimizerState) => void>();

    constructor() {
        this.loadSettings();
    }

    private async loadSettings() {
        try {
            const [adaptiveStr, coldStr, oledStr] = await Promise.all([
                AsyncStorage.getItem(BATTERY_STORAGE_KEYS.ADAPTIVE_GPS),
                AsyncStorage.getItem(BATTERY_STORAGE_KEYS.EXTREME_COLD),
                AsyncStorage.getItem(BATTERY_STORAGE_KEYS.OLED_PURE_BLACK),
            ]);

            if (adaptiveStr !== null) {
                this.adaptiveGpsEnabled = adaptiveStr === 'true';
            }
            if (coldStr !== null) {
                this.extremeColdMode = coldStr === 'true';
            }
            if (oledStr !== null) {
                this.oledPureBlackEnabled = oledStr === 'true';
            }

            this.updatePowerProfile();
            this.notify();
        } catch (e) {
            console.warn('Error loading battery optimizer settings:', e);
        }
    }

    public getState(): BatteryOptimizerState {
        return {
            motionState: this.motionState,
            powerProfile: this.powerProfile,
            batteryLevel: this.batteryLevel,
            isCharging: this.isCharging,
            isLowPowerMode: this.isLowPowerMode,
            adaptiveGpsEnabled: this.adaptiveGpsEnabled,
            extremeColdMode: this.extremeColdMode,
            oledPureBlackEnabled: this.oledPureBlackEnabled,
            currentIntervalMs: this.currentIntervalMs,
            currentDistanceMeters: this.currentDistanceMeters,
            stationarySeconds: this.stationarySeconds,
            energySavedPercentEstimate: this.energySavedPercentEstimate,
        };
    }

    public subscribe(listener: (state: BatteryOptimizerState) => void): () => void {
        this.listeners.add(listener);
        listener(this.getState());
        if (this.batteryMonitoringReady) {
            void this.refreshBattery(this.batteryMonitoringGeneration);
        } else {
            void this.initBatteryMonitoring();
        }
        return () => {
            this.listeners.delete(listener);
            if (this.listeners.size === 0 && !this.isRunning) {
                this.stopBatteryMonitoring();
            }
        };
    }

    private notify() {
        const state = this.getState();
        this.listeners.forEach((l) => {
            try {
                l(state);
            } catch (err) {
                console.error('Error in battery optimizer listener:', err);
            }
        });
    }

    public async start(baseIntervalMs: number = 5000, baseDistanceMeters: number = 0) {
        if (this.isRunning) return;
        this.isRunning = true;
        const generation = ++this.motionGeneration;
        this.baseIntervalMs = baseIntervalMs;
        this.baseDistanceMeters = baseDistanceMeters;
        this.currentIntervalMs = baseIntervalMs;
        this.currentDistanceMeters = baseDistanceMeters;
        this.stationarySeconds = 0;
        this.accelBuffer = [];

        void this.initBatteryMonitoring();
        await this.initMotionMonitoring(generation);
        if (!this.isRunning || generation !== this.motionGeneration) return;

        // Timer de verificación de estado estático cada segundo
        this.stationaryTimer = setInterval(() => {
            this.tickStationaryCheck();
        }, 1000);

        this.notify();
    }

    public stop() {
        if (!this.isRunning) return;
        this.isRunning = false;
        this.motionGeneration++;

        if (this.accelSubscription) {
            this.accelSubscription.remove();
            this.accelSubscription = null;
        }
        if (this.listeners.size === 0) {
            this.stopBatteryMonitoring();
        }
        if (this.stationaryTimer) {
            clearInterval(this.stationaryTimer);
            this.stationaryTimer = null;
        }

        this.motionState = 'UNKNOWN';
        this.notify();
    }

    public updateGpsSpeed(speedMpsOrKmH: number, isKmH: boolean = false) {
        this.lastGpsSpeedKmH = isKmH ? speedMpsOrKmH : speedMpsOrKmH * 3.6;
        this.evaluateMotionTransition();
    }

    public async setExtremeColdMode(enabled: boolean) {
        this.extremeColdMode = enabled;
        await AsyncStorage.setItem(BATTERY_STORAGE_KEYS.EXTREME_COLD, enabled ? 'true' : 'false');
        this.updatePowerProfile();
        this.applyAdaptiveGpsInterval();
        this.notify();
    }

    public async setAdaptiveGps(enabled: boolean) {
        this.adaptiveGpsEnabled = enabled;
        await AsyncStorage.setItem(BATTERY_STORAGE_KEYS.ADAPTIVE_GPS, enabled ? 'true' : 'false');
        if (!enabled) {
            // Revert to base interval
            this.currentIntervalMs = this.baseIntervalMs;
            this.currentDistanceMeters = this.baseDistanceMeters;
            await updateTrackingInterval(this.baseIntervalMs, this.baseDistanceMeters);
        } else {
            this.applyAdaptiveGpsInterval();
        }
        this.notify();
    }

    public async setOledPureBlack(enabled: boolean) {
        this.oledPureBlackEnabled = enabled;
        await AsyncStorage.setItem(BATTERY_STORAGE_KEYS.OLED_PURE_BLACK, enabled ? 'true' : 'false');
        this.notify();
    }

    private async initBatteryMonitoring() {
        if (Platform.OS === 'web' || this.batteryMonitoring) return;
        this.batteryMonitoring = true;
        const generation = ++this.batteryMonitoringGeneration;
        try {
            const isAvailable = await Battery.isAvailableAsync();
            if (generation !== this.batteryMonitoringGeneration) return;
            if (!isAvailable) {
                this.stopBatteryMonitoring();
                return;
            }

            this.batteryLevelSub = Battery.addBatteryLevelListener(({ batteryLevel }) => {
                this.appliedBatteryLevelVersion = ++this.batteryLevelVersion;
                this.batteryLevel = this.toBatteryPercentage(batteryLevel);
                this.updatePowerProfile();
                this.notify();
            });

            this.batteryStateSub = Battery.addBatteryStateListener(({ batteryState }) => {
                this.appliedBatteryStateVersion = ++this.batteryStateVersion;
                this.isCharging = batteryState === Battery.BatteryState.CHARGING || batteryState === Battery.BatteryState.FULL;
                this.updatePowerProfile();
                this.notify();
                void this.refreshBattery(generation);
            });

            this.lowPowerSub = Battery.addLowPowerModeListener(({ lowPowerMode }) => {
                this.appliedLowPowerVersion = ++this.lowPowerVersion;
                this.isLowPowerMode = lowPowerMode;
                this.updatePowerProfile();
                this.notify();
            });
            this.batteryAppStateSub = AppState.addEventListener('change', (state) => {
                if (state === 'active') void this.refreshBattery(generation);
            });
            this.batteryMonitoringReady = true;
            this.batteryRefreshTimer = setInterval(() => {
                if (AppState.currentState === 'active') void this.refreshBattery(generation);
            }, 15000);
            await this.refreshBattery(generation);
        } catch (e) {
            console.warn('Battery monitoring init error:', e);
            if (generation === this.batteryMonitoringGeneration) this.stopBatteryMonitoring();
        }
    }

    private toBatteryPercentage(level: number): number | null {
        return Number.isFinite(level) && level >= 0 && level <= 1 ? Math.round(level * 100) : null;
    }

    private async refreshBattery(generation: number) {
        const levelVersion = ++this.batteryLevelVersion;
        const stateVersion = ++this.batteryStateVersion;
        const lowPowerVersion = ++this.lowPowerVersion;

        const level = Battery.getBatteryLevelAsync().then((batteryLevel) => {
            if (generation !== this.batteryMonitoringGeneration || levelVersion < this.appliedBatteryLevelVersion) return;
            this.appliedBatteryLevelVersion = levelVersion;
            this.batteryLevel = this.toBatteryPercentage(batteryLevel);
            if (this.batteryLevel === null) console.warn('Battery level is unavailable:', batteryLevel);
            this.updatePowerProfile();
            this.notify();
        }).catch((error) => {
            console.warn('Error refreshing battery level:', error);
            if (generation === this.batteryMonitoringGeneration && levelVersion >= this.appliedBatteryLevelVersion) {
                this.appliedBatteryLevelVersion = levelVersion;
                this.batteryLevel = null;
                this.updatePowerProfile();
                this.notify();
            }
        });

        const state = Battery.getBatteryStateAsync().then((batteryState) => {
            if (generation !== this.batteryMonitoringGeneration || stateVersion < this.appliedBatteryStateVersion) return;
            this.appliedBatteryStateVersion = stateVersion;
            this.isCharging = batteryState === Battery.BatteryState.CHARGING || batteryState === Battery.BatteryState.FULL;
            this.updatePowerProfile();
            this.notify();
        }).catch((error) => console.warn('Error refreshing battery charging state:', error));

        const lowPower = Battery.isLowPowerModeEnabledAsync().then((lowPowerMode) => {
            if (generation !== this.batteryMonitoringGeneration || lowPowerVersion < this.appliedLowPowerVersion) return;
            this.appliedLowPowerVersion = lowPowerVersion;
            this.isLowPowerMode = lowPowerMode;
            this.updatePowerProfile();
            this.notify();
        }).catch((error) => console.warn('Error refreshing low power mode:', error));

        await Promise.all([level, state, lowPower]);
    }

    private stopBatteryMonitoring() {
        this.batteryMonitoring = false;
        this.batteryMonitoringReady = false;
        this.batteryMonitoringGeneration++;
        this.batteryLevelSub?.remove();
        this.batteryStateSub?.remove();
        this.lowPowerSub?.remove();
        this.batteryAppStateSub?.remove();
        if (this.batteryRefreshTimer) clearInterval(this.batteryRefreshTimer);
        this.batteryLevelSub = null;
        this.batteryStateSub = null;
        this.lowPowerSub = null;
        this.batteryAppStateSub = null;
        this.batteryRefreshTimer = null;
        this.batteryLevel = null;
        this.isCharging = false;
    }

    private updatePowerProfile() {
        if (this.extremeColdMode) {
            this.powerProfile = 'EXTREME_COLD';
        } else if (this.isLowPowerMode || (this.batteryLevel !== null && this.batteryLevel <= 20 && !this.isCharging)) {
            this.powerProfile = 'BATTERY_SAVER';
        } else {
            this.powerProfile = 'NORMAL';
        }
    }

    private async initMotionMonitoring(generation: number) {
        if (Platform.OS === 'web') return;
        try {
            const isAvailable = await Accelerometer.isAvailableAsync();
            if (!isAvailable || !this.isRunning || generation !== this.motionGeneration) return;

            // Frecuencia baja de 1000ms: consume microamperios insignificantes
            Accelerometer.setUpdateInterval(1000);

            this.accelSubscription = Accelerometer.addListener(({ x, y, z }) => {
                const magnitude = Math.sqrt(x * x + y * y + z * z);
                // Delta respecto a gravedad terrestre (1g)
                const delta = Math.abs(magnitude - 1.0);

                this.accelBuffer.push(delta);
                if (this.accelBuffer.length > this.BUFFER_MAX) {
                    this.accelBuffer.shift();
                }

                this.evaluateMotionTransition();
            });
        } catch (e) {
            console.warn('Motion monitoring init error:', e);
        }
    }

    private evaluateMotionTransition() {
        if (!this.isRunning || !this.adaptiveGpsEnabled) return;

        const avgDelta = this.accelBuffer.length > 0
            ? this.accelBuffer.reduce((a, b) => a + b, 0) / this.accelBuffer.length
            : 0;

        const speed = this.lastGpsSpeedKmH;

        let nextState: MotionState = this.motionState;

        // Detectar si el usuario está en movimiento rápido (descenso de esquí, curvas dinámicas)
        if (speed >= 18 || avgDelta >= 0.25) {
            nextState = 'MOVING_FAST';
            this.stationarySeconds = 0;
        } else if (speed >= 2.5 || avgDelta >= 0.08) {
            nextState = 'MOVING';
            this.stationarySeconds = 0;
        } else {
            // Posible estado estático (cola de remonte, cafetería o descanso)
            if (this.stationarySeconds >= 20) {
                nextState = 'STATIC';
            }
        }

        if (nextState !== this.motionState) {
            this.motionState = nextState;
            this.applyAdaptiveGpsInterval();
            this.notify();
        }
    }

    private tickStationaryCheck() {
        if (!this.isRunning || !this.adaptiveGpsEnabled) return;

        const avgDelta = this.accelBuffer.length > 0
            ? this.accelBuffer.reduce((a, b) => a + b, 0) / this.accelBuffer.length
            : 0;

        if (this.lastGpsSpeedKmH < 2.0 && avgDelta < 0.07) {
            this.stationarySeconds += 1;
            if (this.stationarySeconds >= 20 && this.motionState !== 'STATIC') {
                this.motionState = 'STATIC';
                this.applyAdaptiveGpsInterval();
                this.notify();
            }
        } else {
            if (this.stationarySeconds > 0) {
                this.stationarySeconds = Math.max(0, this.stationarySeconds - 2);
            }
        }

        // Estimar ahorro de energía acumulado comparado con muestreo continuo a 2s
        if (this.motionState === 'STATIC') {
            this.energySavedPercentEstimate = Math.min(85, this.energySavedPercentEstimate + 0.1);
        }
    }

    private async applyAdaptiveGpsInterval() {
        if (!this.isRunning || !this.adaptiveGpsEnabled) return;

        let targetInterval = this.baseIntervalMs;
        let targetDistance = this.baseDistanceMeters;

        switch (this.motionState) {
            case 'STATIC':
                // Usuario en cola, terraza o quieto: extender intervalo GPS para ahorrar batería máxima
                targetInterval = this.powerProfile === 'EXTREME_COLD' ? 30000 : 20000;
                targetDistance = 15;
                break;
            case 'MOVING_FAST':
                // Descenso rápido en pista: máxima precisión de trazado
                targetInterval = this.powerProfile === 'EXTREME_COLD' ? 3000 : 2000;
                targetDistance = 1;
                break;
            case 'MOVING':
            default:
                // Remonte mecánico o esquí suave
                targetInterval = this.powerProfile === 'EXTREME_COLD' ? 6000 : 4000;
                targetDistance = 4;
                break;
        }

        if (this.currentIntervalMs !== targetInterval || this.currentDistanceMeters !== targetDistance) {
            this.currentIntervalMs = targetInterval;
            this.currentDistanceMeters = targetDistance;
            await updateTrackingInterval(targetInterval, targetDistance);
        }
    }
}

export const batteryOptimizer = new BatteryOptimizerManager();
