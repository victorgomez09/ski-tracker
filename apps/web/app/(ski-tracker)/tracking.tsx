import React from 'react';
import { Platform, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useThemeColors } from 'constants/theme';

let ComponentToRender: React.ComponentType<any>;

if (Platform.OS === 'web') {
    ComponentToRender = () => <></>;
} else {
    ComponentToRender = require('../../components/tracking/tracking.native').default;
}

export default function InteractiveSkiMap(props: any) {
    const colors = useThemeColors();
    return (
        <SafeAreaView
            edges={['top']}
            style={{ flex: 1, backgroundColor: colors.primary }}
        >
            <View style={{ flex: 1, overflow: 'hidden' }}>
                <ComponentToRender {...props} />
            </View>
        </SafeAreaView>
    );
}