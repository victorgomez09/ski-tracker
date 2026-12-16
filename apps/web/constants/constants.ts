import Constants from 'expo-constants';
import { Platform } from 'react-native';

const resolveDevHost = (): string => {
  if (Platform.OS === 'web') {
    return typeof window !== 'undefined' && window.location.hostname
      ? `http://${window.location.hostname}:8082`
      : 'http://localhost:8082';
  }
  if (process && process.env && process.env.NODE_ENV === 'development') {
    return 'http://localhost:8082';
  }
  return 'https://api-ski-tracker.viti-tech.es';
};

const DEV_HOST = resolveDevHost();

// export const API_BASE_URL = `http://${DEV_HOST}:8082/api/v1`;
export const API_BASE_URL = `${DEV_HOST}/api/v1`;
export const EXPLORER_URL = `http://${DEV_HOST}:5174`;
// export const EXPLORER_URL = "https://explorer-ski-tracker.viti-tech.es";