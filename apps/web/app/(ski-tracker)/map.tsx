import { Platform, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useThemeColors } from 'constants/theme';

let MapComponent: React.ComponentType<any>;
if (Platform.OS === 'web') {
  MapComponent = require('../../components/map/map.web').default;
} else {
  MapComponent = require('../../components/map/map.native').default;
}

export default function MapView(props: any) {
  const colors = useThemeColors();
  return (
    <SafeAreaView
      edges={['top']}
      style={{ flex: 1, backgroundColor: colors.primary }}
    >
      <View style={{ flex: 1, overflow: Platform.OS === 'web' ? 'visible' : 'hidden' }}>
        <MapComponent {...props} />
      </View>
    </SafeAreaView>
  );
}
