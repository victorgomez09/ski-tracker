import * as Location from "expo-location";
import { Slot } from 'expo-router';
import 'i18n';
import { Suspense, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Platform, StatusBar, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import '../styles/global.css';

import { initDB } from 'tracking/database';

import { UpdateModal } from 'components/updates/update-modal';
import { DARK_COLORS, LIGHT_COLORS, SPACING, ThemeProvider, useThemeColors } from 'constants/theme';
import { AuthProvider, useAuth } from 'context/auth.context';
import { FavoritesProvider } from 'context/favorites.context';
import { OtaProvider, useOta } from 'context/ota.context';
import { ToastProvider } from 'context/toast.context';
import { SQLiteProvider } from "expo-sqlite";
import { AxiosInterceptor } from 'interceptor/axios.interceptor';

function ConnectionGate({ children }: { children: React.ReactNode }) {
    const { connectionRequiredError, retryConnectionCheck } = useAuth();
    const { t } = useTranslation();
    const colors = useThemeColors();

    if (connectionRequiredError) {
        return (
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.background, padding: 24 }}>
                <Text style={{ fontSize: 16, fontWeight: 'bold', color: colors.textPrimary, marginBottom: 16, textAlign: 'center', lineHeight: 22 }}>
                    {t('offline_connection_required')}
                </Text>
                <TouchableOpacity
                    onPress={retryConnectionCheck}
                    style={{ backgroundColor: colors.primary, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 8 }}
                >
                    <Text style={{ color: '#ffffff', fontWeight: 'bold', fontSize: 14 }}>{t('retry')}</Text>
                </TouchableOpacity>
            </View>
        );
    }

    return <>{children}</>;
}

function OtaGate({ children }: { children: React.ReactNode }) {
    const { t } = useTranslation();
    const colors = useThemeColors();
    const styles = useMemo(() => getStyles(colors), [colors]);
    const {
        phase,
        downloadProgress,
        isBlocking,
        isDownloading,
        updateInfo,
        optionalModalVisible,
        hasOptionalUpdate,
        applyUpdate,
        dismissOptionalModal,
    } = useOta();

    if (isBlocking && !updateInfo) {
        return (
            <View style={styles.container}>
                <ActivityIndicator size="large" color={colors.primary} />
                <Text style={styles.message}>
                    {isDownloading ? t('downloading_update') : t('checking_version')}
                </Text>
            </View>
        );
    }

    if ((phase === 'mandatory' || (isDownloading && updateInfo?.isNative)) && updateInfo) {
        return (
            <UpdateModal
                forceUpdate
                latestVersion={updateInfo.latestVersion}
                changelog={updateInfo.changelog}
                isDownloading={isDownloading}
                downloadProgress={downloadProgress}
                onUpdate={applyUpdate}
                onDismiss={() => { }}
            />
        );
    }

    return (
        <>
            {children}
            {hasOptionalUpdate && optionalModalVisible && updateInfo && (
                <UpdateModal
                    forceUpdate={false}
                    latestVersion={updateInfo.latestVersion}
                    changelog={updateInfo.changelog}
                    isDownloading={isDownloading}
                    downloadProgress={downloadProgress}
                    onUpdate={applyUpdate}
                    onDismiss={dismissOptionalModal}
                />
            )}
        </>
    );
}

function AppFrame({ children }: { children: React.ReactNode }) {
    const colors = useThemeColors();
    const insets = useSafeAreaInsets();

    if (Platform.OS === 'android') {
        return (
            <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: DARK_COLORS.background }}>
                <StatusBar barStyle="light-content" backgroundColor={DARK_COLORS.background} translucent={false} />
                {/* Descendants need insets relative to the already-safe content. */}
                <SafeAreaProvider style={{ backgroundColor: colors.background }}>{children}</SafeAreaProvider>
            </SafeAreaView>
        );
    }

    return (
        <View style={{ flex: 1, backgroundColor: colors.primary }}>
            <StatusBar barStyle="light-content" backgroundColor={colors.primary} translucent={false} />
            {children}
            <View
                pointerEvents="none"
                style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    height: insets.top,
                    backgroundColor: colors.primary,
                    zIndex: 1000,
                    elevation: 20,
                }}
            />
        </View>
    );
}

export default function RootLayout() {
    return (
        <ThemeProvider>
            <AppContent />
        </ThemeProvider>
    );
}

function AppContent() {
    const { t } = useTranslation();
    // const [isDbReady, setIsDbReady] = useState(false);
    const colors = useThemeColors();
    const styles = useMemo(() => getStyles(colors), [colors]);

    useEffect(() => {
        // const initDatabase = async () => {
        //     try {
        //         const database = await SQLite.openDatabaseAsync('ski_tracker.db');
        //         await initDB(database);
        //     } catch (error) {
        //         console.error('Failed to initialize local database:', error);
        //     } finally {
        //         setIsDbReady(true);
        //     }
        // };

        const checkStartupPermissions = async () => {
            try {
                const { status } = await Location.getForegroundPermissionsAsync();
                if (status !== 'granted') {
                    await Location.requestForegroundPermissionsAsync();
                }
            } catch (e) {
                console.error("Error checking permissions on startup", e);
            }
        };

        // initDatabase();
        checkStartupPermissions();
    }, []);

    // if (!isDbReady) {
    //     return (
    //         <View style={styles.container}>
    //             <ActivityIndicator size="large" color={colors.primary} />
    //             <Text style={styles.initMessage}>
    //                 {t('initializing_app')}
    //             </Text>
    //         </View>
    //     );
    // }

    return (
        <SafeAreaProvider>
            <AppFrame>
                <OtaProvider>
                    <Suspense fallback={<Text>Loading...</Text>}>
                        <SQLiteProvider databaseName="ski_tracker.db" onInit={initDB} useSuspense>
                            <AuthProvider>
                                <ConnectionGate>
                                    <FavoritesProvider>
                                        <ToastProvider>
                                            <AxiosInterceptor>
                                                <OtaGate>
                                                    <Slot />
                                                </OtaGate>
                                            </AxiosInterceptor>
                                        </ToastProvider>
                                    </FavoritesProvider>
                                </ConnectionGate>
                            </AuthProvider>
                        </SQLiteProvider>
                    </Suspense>
                </OtaProvider>
            </AppFrame>
        </SafeAreaProvider>
    );
}

const getStyles = (colors: typeof LIGHT_COLORS) => StyleSheet.create({
    container: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        backgroundColor: colors.background,
    },
    message: {
        marginTop: SPACING.sm,
        color: colors.textSecondary,
    },
    initMessage: {
        marginTop: SPACING.md,
        fontSize: 14,
        fontWeight: '600',
        color: colors.textSecondary,
    },
});