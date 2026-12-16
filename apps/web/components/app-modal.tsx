import React from 'react';
import { Modal, ModalProps, Platform, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { DARK_COLORS } from 'constants/theme';

export function AppModal({ children, ...props }: ModalProps) {
    if (Platform.OS !== 'android') {
        return <Modal {...props}>{children}</Modal>;
    }

    return (
        <Modal {...props} statusBarTranslucent={false}>
            <SafeAreaProvider>
                <AndroidModalFrame>{children}</AndroidModalFrame>
            </SafeAreaProvider>
        </Modal>
    );
}

function AndroidModalFrame({ children }: { children: React.ReactNode }) {
    const insets = useSafeAreaInsets();

    return (
        <View style={{ flex: 1 }}>
            <View
                pointerEvents="none"
                style={{ position: 'absolute', top: 0, left: 0, right: 0, height: insets.top, backgroundColor: DARK_COLORS.background }}
            />
            <SafeAreaView edges={['top']} style={{ flex: 1 }}>
                {/* Descendants need insets relative to the already-safe content. */}
                <SafeAreaProvider>{children}</SafeAreaProvider>
            </SafeAreaView>
        </View>
    );
}
