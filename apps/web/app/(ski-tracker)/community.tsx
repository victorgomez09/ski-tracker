import { useEffect, useMemo, useState } from "react";
import {
  FlatList,
  LayoutAnimation,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  UIManager,
  View,
  Linking,
  ActivityIndicator
} from 'react-native';
import { useTranslation } from "react-i18next";
import { Image } from 'expo-image';
import { SafeAreaView } from "react-native-safe-area-context";
import { Activity, Award, Calendar, CheckCircle2, ChevronDown, ChevronUp, Compass, MapIcon, Mountain, Ruler, TrendingDown, Users, Zap } from "lucide-react-native";
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

import { AppModal as Modal } from 'components/app-modal';
import { API_BASE_URL } from "constants/constants";
import { useThemeColors, SPACING, BORDER_RADIUS, SHADOWS, LIGHT_COLORS } from "constants/theme";
import { useRouter } from "expo-router";
import api from "interceptor/api";
import { Session } from "models/session.model";
import { useToast } from "context/toast.context";

import { useAuth } from "context/auth.context";
import FriendsModal from "components/social/friends-modal";
import { SessionInteractions } from "components/social/session-interactions";
import { CrewsTab } from "components/social/crews-tab";
import { ActivityType, ACTIVITY_CONFIGS } from "models/activity.model";
import { formatDuration, formatPace, formatPaceFromMinPerKm } from "components/tracking/hooks/use-live-stats";

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const msToKmh = (ms: number): string => ((ms || 0) * 3.6).toFixed(1);
const metersToKm = (m: number): string => ((m || 0) / 1000).toFixed(2);

const renderSessionStatsGrid = (
  session: Session,
  styles: any,
  t: any,
  runsCount: number
) => {
  const act = session.activity_type || 'ski';

  if (act === 'walk' || act === 'hike') {
    const paceStr = session.pace && session.pace > 0
      ? formatPaceFromMinPerKm(session.pace)
      : (session.avg_speed && session.avg_speed > 0 ? formatPace(session.avg_speed * 3.6) : "--'--\"");

    return (
      <>
        <View style={styles.statCol}>
          <Text style={styles.statLabel}>{t('distance')}</Text>
          <Text style={styles.statValue}>
            {metersToKm(session.total_distance)} <Text style={styles.statUnit}>{t('km')}</Text>
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statCol}>
          <Text style={[styles.statLabel, { textAlign: 'center' }]}>{t('pace', 'Ritmo')}</Text>
          <Text style={styles.statValue}>
            {paceStr}
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statCol}>
          <Text style={styles.statLabel}>{t('d_plus', 'D+')}</Text>
          <Text style={styles.statValue}>
            +{Math.round(session.elevation_gain || 0)} <Text style={styles.statUnit}>{t('m')}</Text>
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statCol}>
          <Text style={styles.statLabel}>{t('duration', 'Tiempo')}</Text>
          <Text style={styles.statValue}>
            {formatDuration(session.moving_time || session.duration || 0)}
          </Text>
        </View>
      </>
    );
  }

  if (act === 'bike') {
    return (
      <>
        <View style={styles.statCol}>
          <Text style={styles.statLabel}>{t('distance')}</Text>
          <Text style={styles.statValue}>
            {metersToKm(session.total_distance)} <Text style={styles.statUnit}>{t('km')}</Text>
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statCol}>
          <Text style={[styles.statLabel, { textAlign: 'center' }]}>{t('avg_speed', 'Vel. Med.')}</Text>
          <Text style={styles.statValue}>
            {msToKmh(session.avg_speed || 0)} <Text style={styles.statUnit}>{t('km_h')}</Text>
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statCol}>
          <Text style={styles.statLabel}>{t('max_speed')}</Text>
          <Text style={styles.statValue}>
            {msToKmh(session.max_speed)} <Text style={styles.statUnit}>{t('km_h')}</Text>
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statCol}>
          <Text style={styles.statLabel}>{t('d_plus', 'D+')}</Text>
          <Text style={styles.statValue}>
            +{Math.round(session.elevation_gain || 0)} <Text style={styles.statUnit}>{t('m')}</Text>
          </Text>
        </View>
      </>
    );
  }

  if (act === 'car') {
    return (
      <>
        <View style={styles.statCol}>
          <Text style={styles.statLabel}>{t('distance')}</Text>
          <Text style={styles.statValue}>
            {metersToKm(session.total_distance)} <Text style={styles.statUnit}>{t('km')}</Text>
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statCol}>
          <Text style={[styles.statLabel, { textAlign: 'center' }]}>{t('avg_speed', 'Vel. Med.')}</Text>
          <Text style={styles.statValue}>
            {msToKmh(session.avg_speed || 0)} <Text style={styles.statUnit}>{t('km_h')}</Text>
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statCol}>
          <Text style={styles.statLabel}>{t('max_speed')}</Text>
          <Text style={styles.statValue}>
            {msToKmh(session.max_speed)} <Text style={styles.statUnit}>{t('km_h')}</Text>
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.statCol}>
          <Text style={styles.statLabel}>{t('duration', 'Tiempo')}</Text>
          <Text style={styles.statValue}>
            {formatDuration(session.duration || session.moving_time || 0)}
          </Text>
        </View>
      </>
    );
  }

  // Ski, Snowboard, Snow and General
  return (
    <>
      <View style={styles.statCol}>
        <Text style={styles.statLabel}>{t('distance')}</Text>
        <Text style={styles.statValue}>
          {metersToKm(session.total_distance)} <Text style={styles.statUnit}>{t('km')}</Text>
        </Text>
      </View>
      <View style={styles.divider} />
      <View style={styles.statCol}>
        <Text style={[styles.statLabel, { textAlign: 'center' }]}>{t('vertical_drop')}</Text>
        <Text style={styles.statValue}>
          {Math.round(session.vertical_drop)} <Text style={styles.statUnit}>{t('m')}</Text>
        </Text>
      </View>
      <View style={styles.divider} />
      <View style={styles.statCol}>
        <Text style={styles.statLabel}>{t('max_speed')}</Text>
        <Text style={styles.statValue}>
          {msToKmh(session.max_speed)} <Text style={styles.statUnit}>{t('km_h')}</Text>
        </Text>
      </View>
      <View style={styles.divider} />
      <View style={styles.statCol}>
        <Text style={styles.statLabel}>{t('downs')}</Text>
        <Text style={styles.statValue}>
          {runsCount}
        </Text>
      </View>
    </>
  );
};

const getDifficultyMeta = (diff: string, colors: typeof LIGHT_COLORS) => {
  switch (diff?.toLowerCase()) {
    case 'novice':
      return {
        labelKey: 'novice',
        dotBgColor: '#00a859',
        badgeBgColor: 'rgba(16, 185, 129, 0.1)',
        textColor: '#10B981',
        borderColor: 'rgba(16, 185, 129, 0.2)'
      };
    case 'easy':
      return {
        labelKey: 'easy',
        dotBgColor: '#0072bc',
        badgeBgColor: 'rgba(59, 130, 246, 0.1)',
        textColor: '#3B82F6',
        borderColor: 'rgba(59, 130, 246, 0.2)'
      };
    case 'intermediate':
      return {
        labelKey: 'intermediate',
        dotBgColor: '#f0141e',
        badgeBgColor: 'rgba(239, 68, 68, 0.1)',
        textColor: '#EF4444',
        borderColor: 'rgba(239, 68, 68, 0.2)'
      };
    case 'advanced':
    case 'expert':
      return {
        labelKey: 'expert',
        dotBgColor: '#000000',
        badgeBgColor: colors.surface,
        textColor: colors.textPrimary,
        borderColor: colors.border
      };
    default:
      return {
        labelKey: diff ? diff.toLowerCase() : 'general',
        dotBgColor: colors.textLight,
        badgeBgColor: colors.surface,
        textColor: colors.textSecondary,
        borderColor: colors.border
      };
  }
};

const getPisteDisplayName = (run: any): string | null => {
  if (run?.piste_name && !/^[a-f0-9]{16,64}$/i.test(String(run.piste_name).trim())) {
    const clean = String(run.piste_name).trim().replace(/^pista\s*#?/i, '').trim();
    if (clean && !/^[a-f0-9]{16,64}$/i.test(clean)) return clean;
  }
  const piste = run.matched_piste || run.MatchedPiste;
  if (!piste) return null;
  let name = piste.name;
  if (!name && piste.tags) {
    name = piste.tags['name'] || piste.tags['name:es'] || piste.tags['piste:name'];
  }
  if (!name) return null;
  const clean = String(name).trim().replace(/^pista\s*#?/i, '').trim();
  if (!clean || /^[a-f0-9]{16,64}$/i.test(clean)) return null;
  return clean;
};

const formatDate = (dateString: string): string => {
  const date = new Date(dateString);
  return date.toLocaleDateString('es-ES', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export default function CommunityView() {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { user: currentUser } = useAuth();
  const [communityData, setCommunityData] = useState<Session[]>([]);
  const [leaderboardData, setLeaderboardData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedFilter, setFeedFilter] = useState<'global' | 'friends' | 'crews' | 'leaderboard'>('global');
  const [friendsModalVisible, setFriendsModalVisible] = useState(false);
  
  // Leaderboard filters
  const [leaderboardPeriod, setLeaderboardPeriod] = useState<'week' | 'month' | 'season'>('season');
  const [leaderboardMetric, setLeaderboardMetric] = useState<'distance' | 'vertical_drop' | 'max_speed'>('distance');

  useEffect(() => {
    if (feedFilter === 'leaderboard') {
      fetchLeaderboard();
    } else if (feedFilter === 'global' || feedFilter === 'friends') {
      fetchCommunityData(feedFilter);
    }
  }, [feedFilter, leaderboardPeriod, leaderboardMetric]);

  const fetchCommunityData = async (filter = feedFilter) => {
    setLoading(true);
    try {
      const endpoint = filter === 'friends' ? `${API_BASE_URL}/friends/feed` : `${API_BASE_URL}/ski-sessions`;
      const sessionsRequest = await api.get<{ sessions: Session[] }>(endpoint);

      if (sessionsRequest.status === 200) {
        setCommunityData(sessionsRequest.data.sessions || []);
      }
    } catch (error) {
      console.error("Failed to fetch community data:", error);
      showToast(t('failed_fetch_community_data'), 'error');
    } finally {
      setLoading(false);
    }
  };

  const fetchLeaderboard = async () => {
    setLoading(true);
    try {
      const res = await api.get(`${API_BASE_URL}/friends/leaderboard?period=${leaderboardPeriod}&metric=${leaderboardMetric}`);
      if (res.status === 200) {
        setLeaderboardData(res.data || []);
      }
    } catch (error) {
      console.error("Failed to fetch leaderboard:", error);
      showToast(t('failed_fetch_leaderboard') || 'Error al obtener la clasificación', 'error');
    } finally {
      setLoading(false);
    }
  };

  const colors = useThemeColors();
  const styles = useMemo(() => getStyles(colors), [colors]);

  const renderRank = (rank: number) => {
    if (rank === 1) return <Text style={{ fontSize: 18 }}>🥇</Text>;
    if (rank === 2) return <Text style={{ fontSize: 18 }}>🥈</Text>;
    if (rank === 3) return <Text style={{ fontSize: 18 }}>🥉</Text>;
    return <Text style={styles.rankNumber}>{rank}</Text>;
  };

  const formatValue = (val: number, met: string) => {
    if (met === 'distance') {
      return `${(val / 1000).toFixed(1)} km`;
    }
    if (met === 'vertical_drop') {
      return `${Math.round(val)} m`;
    }
    if (met === 'max_speed') {
      return `${(val * 3.6).toFixed(1)} km/h`;
    }
    return val.toString();
  };

  return (
    <SafeAreaView
      edges={['top']}
      style={{ flex: 1, backgroundColor: 'transparent' }}
    >
      <View style={styles.container}>
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.title}>
              {t('community_feed')}
            </Text>
            <Text style={styles.subtitle}>
              {t('live_rider_activity')}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <TouchableOpacity 
              style={[styles.badge, { backgroundColor: colors.surface }]}
              onPress={() => setFriendsModalVisible(true)}
            >
              <Users size={12} color={colors.primaryDark} />
              <Text style={styles.badgeText}>{t('friends')}</Text>
            </TouchableOpacity>
            <View style={styles.badge}>
              <Text style={styles.badgeText}>
                {feedFilter === 'leaderboard'
                  ? `${leaderboardData?.length || 0} ${t('riders', 'Riders')}`
                  : feedFilter === 'crews'
                  ? t('ski_crews', 'Crews')
                  : `${(communityData?.length || 0) === 1 ? t('sessions_count_one', { count: communityData?.length || 0 }) : t('sessions_count', { count: communityData?.length || 0 })}`}
              </Text>
            </View>
          </View>
        </View>

        {/* Filter Toggle */}
        <View style={styles.toggleBar}>
          <TouchableOpacity
            style={[styles.toggleBtn, feedFilter === 'global' && styles.activeToggleBtn]}
            onPress={() => setFeedFilter('global')}
          >
            <Text style={[styles.toggleText, feedFilter === 'global' && styles.activeToggleText]}>
              {t('global')}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.toggleBtn, feedFilter === 'friends' && styles.activeToggleBtn]}
            onPress={() => setFeedFilter('friends')}
          >
            <Text style={[styles.toggleText, feedFilter === 'friends' && styles.activeToggleText]}>
              {t('friends')}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.toggleBtn, feedFilter === 'crews' && styles.activeToggleBtn]}
            onPress={() => setFeedFilter('crews')}
          >
            <Text style={[styles.toggleText, feedFilter === 'crews' && styles.activeToggleText]}>
              {t('crews', 'Crews')}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.toggleBtn, feedFilter === 'leaderboard' && styles.activeToggleBtn]}
            onPress={() => setFeedFilter('leaderboard')}
          >
            <Text style={[styles.toggleText, feedFilter === 'leaderboard' && styles.activeToggleText]}>
              {t('leaderboard')}
            </Text>
          </TouchableOpacity>
        </View>

        {feedFilter === 'crews' ? (
          <CrewsTab />
        ) : feedFilter === 'leaderboard' ? (
          <View style={{ flex: 1 }}>
            {/* Period and Metric selectors */}
            <View style={styles.subFilterBar}>
              <View style={styles.pillGroup}>
                <TouchableOpacity
                  style={[styles.smallPill, leaderboardPeriod === 'week' && styles.smallPillActive]}
                  onPress={() => setLeaderboardPeriod('week')}
                >
                  <Text style={[styles.smallPillText, leaderboardPeriod === 'week' && styles.smallPillTextActive]}>
                    {t('week')}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.smallPill, leaderboardPeriod === 'month' && styles.smallPillActive]}
                  onPress={() => setLeaderboardPeriod('month')}
                >
                  <Text style={[styles.smallPillText, leaderboardPeriod === 'month' && styles.smallPillTextActive]}>
                    {t('month')}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.smallPill, leaderboardPeriod === 'season' && styles.smallPillActive]}
                  onPress={() => setLeaderboardPeriod('season')}
                >
                  <Text style={[styles.smallPillText, leaderboardPeriod === 'season' && styles.smallPillTextActive]}>
                    {t('season')}
                  </Text>
                </TouchableOpacity>
              </View>

              <View style={styles.pillGroup}>
                <TouchableOpacity
                  style={[styles.smallPill, leaderboardMetric === 'distance' && styles.smallPillActive]}
                  onPress={() => setLeaderboardMetric('distance')}
                >
                  <Text style={[styles.smallPillText, leaderboardMetric === 'distance' && styles.smallPillTextActive]}>
                    Km
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.smallPill, leaderboardMetric === 'vertical_drop' && styles.smallPillActive]}
                  onPress={() => setLeaderboardMetric('vertical_drop')}
                >
                  <Text style={[styles.smallPillText, leaderboardMetric === 'vertical_drop' && styles.smallPillTextActive]}>
                    Desnivel
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.smallPill, leaderboardMetric === 'max_speed' && styles.smallPillActive]}
                  onPress={() => setLeaderboardMetric('max_speed')}
                >
                  <Text style={[styles.smallPillText, leaderboardMetric === 'max_speed' && styles.smallPillTextActive]}>
                    Vel. Máx
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {loading ? (
              <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
                <ActivityIndicator size="large" color={colors.primary} />
              </View>
            ) : (
              <FlatList
                data={leaderboardData}
                keyExtractor={(item) => item.user_id}
                renderItem={({ item, index }) => {
                  const isMe = item.user_id === currentUser?.id;
                  const name = item.display_name || `${item.first_name} ${item.last_name}`.trim() || 'Rider';
                  const initials = `${item.first_name?.[0] || 'U'}${item.last_name?.[0] || ''}`.toUpperCase();

                  return (
                    <View style={[styles.leaderboardRow, isMe && styles.leaderboardRowMe]}>
                      <View style={styles.leaderboardRankCol}>
                        {renderRank(index + 1)}
                      </View>
                      <View style={styles.leaderboardAvatarContainer}>
                        {item.avatar_url ? (
                          <Image source={{ uri: item.avatar_url }} style={styles.leaderboardAvatar} />
                        ) : (
                          <Text style={styles.leaderboardAvatarText}>{initials}</Text>
                        )}
                      </View>
                      <View style={styles.leaderboardInfoCol}>
                        <Text style={[styles.leaderboardName, isMe && styles.leaderboardNameMe]}>
                          {name} {isMe && `(Tú)`}
                        </Text>
                      </View>
                      <View style={styles.leaderboardValueCol}>
                        <Text style={styles.leaderboardValueText}>
                          {formatValue(item.value, leaderboardMetric)}
                        </Text>
                      </View>
                    </View>
                  );
                }}
                ListEmptyComponent={
                  <View style={styles.loadingContainer}>
                    <View style={styles.loadingCard}>
                      <Users size={32} color={colors.textSecondary} />
                      <Text style={styles.noActivityTitle}>{t('no_leaderboard_data')}</Text>
                    </View>
                  </View>
                }
              />
            )}
          </View>
        ) : (
          loading ? (
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
              <ActivityIndicator size="large" color={colors.primary} />
            </View>
          ) : (
            <FlatList
              data={communityData}
              keyExtractor={(item) => item.id}
              renderItem={({ item }) => <SkiSessionCard session={item} />}
              contentContainerStyle={{ paddingBottom: 24 }}
              showsVerticalScrollIndicator={false}
              refreshing={loading}
              onRefresh={() => fetchCommunityData(feedFilter)}
              ListEmptyComponent={
                <View style={styles.loadingContainer}>
                  <View style={styles.loadingCard}>
                    <Users size={32} color={colors.textSecondary} />
                    <Text style={styles.noActivityTitle}>{t('no_activity_yet')}</Text>
                    <Text style={styles.noActivitySubtitle}>
                      {feedFilter === 'friends' ? (t('no_friends_yet') || 'Aún no tienes amigos agregados.') : t('no_community_sessions')}
                    </Text>
                  </View>
                </View>
              }
            />
          )
        )}
      </View>

      <FriendsModal
        visible={friendsModalVisible}
        onClose={() => setFriendsModalVisible(false)}
      />
    </SafeAreaView>
  );
}

const SkiSessionCard = ({ session }: { session: Session }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const router = useRouter();
  const { token } = useAuth();
  const [expanded, setExpanded] = useState(false);
  const [selectedPhotoUrl, setSelectedPhotoUrl] = useState<string | null>(null);
  const colors = useThemeColors();
  const styles = useMemo(() => getStyles(colors), [colors]);

  const toggleExpand = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpanded(!expanded);
  };

  const runsCount = session.runs?.length || 0;
  const activityConfig = ACTIVITY_CONFIGS[session.activity_type as ActivityType] || ACTIVITY_CONFIGS.ski;
  const firstName = session.user?.first_name || t('rider');
  const lastName = session.user?.last_name || '';
  const initials = `${firstName[0] || 'U'}${lastName[0] || ''}`.toUpperCase();

  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <View style={styles.userInfo}>
          <View style={styles.avatarContainer}>
            {session.user?.avatar_url ? (
              <Image
                source={{ uri: session.user?.avatar_url }}
                style={styles.avatarImage}
                resizeMode="cover"
              />) : (
              <Text style={styles.avatarText}>
                {initials}
              </Text>
            )}
          </View>

          <View style={styles.userMeta}>
            <Text style={styles.displayName} numberOfLines={1}>
              {session.user?.display_name || `${firstName} ${lastName}`.trim()}
            </Text>
            <View style={styles.dateRow}>
              <Calendar size={10} color={colors.textSecondary} />
              <Text style={styles.dateText}>
                {formatDate(session.start_time)}
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.headerRight}>
          <View style={styles.activityTypeBadge}>
            <Text style={styles.activityTypeIcon}>
              {activityConfig.icon}
            </Text>
            <Text style={styles.activityTypeText}>
              {t(activityConfig.labelKey)}
            </Text>
          </View>

          <TouchableOpacity
            style={styles.mapButton}
            onPress={() => {
              if (session.resort?.Latitude && session.resort?.Longitude) {
                router.push(`/map?sessionId=${session.id}&lat=${session.resort.Latitude}&lng=${session.resort.Longitude}&zoom=14`);
              } else if (session.points && session.points.length > 0) {
                const first = session.points[0];
                const match = typeof first.geom === 'string' ? first.geom.match(/POINT\s*(?:Z\s*)?\(\s*([-\d.eE+]+)\s+([-\d.eE+]+)/i) : null;
                const lon = match ? match[1] : (first.lon ?? first.lng ?? first.longitude);
                const lat = match ? match[2] : (first.lat ?? first.latitude);
                if (lat && lon) {
                  router.push(`/map?sessionId=${session.id}&lat=${lat}&lng=${lon}&zoom=14`);
                } else {
                  router.push(`/map?sessionId=${session.id}`);
                }
              } else {
                router.push(`/map?sessionId=${session.id}`);
              }
            }}
          >
            <MapIcon size={9} color={colors.textOnPrimary} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Dynamic Adaptive Stats Grid */}
      <View style={styles.statsGrid}>
        {renderSessionStatsGrid(session, styles, t, runsCount)}
      </View>

      {/* PHOTOS THUMBNAILS (UP TO 5) */}
      {session.photos && session.photos.length > 0 && (
        <View style={styles.photosRow}>
          {session.photos.slice(0, 5).map((photo) => {
            const imageUrl = `${API_BASE_URL}/ski-sessions/photos/${photo.photo_url}`;
            return (
              <TouchableOpacity
                key={photo.id}
                onPress={() => setSelectedPhotoUrl(imageUrl)}
                activeOpacity={0.8}
              >
                <Image
                  source={{
                    uri: imageUrl,
                    headers: token ? { Authorization: `Bearer ${token}` } : undefined
                  }}
                  style={styles.photoThumbnail}
                  contentFit="cover"
                />
              </TouchableOpacity>
            );
          })}
          {session.photos.length > 5 && (
            <TouchableOpacity
              style={styles.morePhotosBadge}
              onPress={toggleExpand}
              activeOpacity={0.8}
            >
              <Text style={styles.morePhotosText}>+{session.photos.length - 5}</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {/* SESSION RUNS */}
      {runsCount > 0 && (
        <View style={{ marginTop: 8, paddingTop: 4 }}>
          <TouchableOpacity
            style={styles.runsTrigger}
            onPress={toggleExpand}
            activeOpacity={0.7}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Activity size={12} color={colors.primaryDark} />
              <Text style={styles.runsTriggerText}>
                {expanded ? t('hide') : t('view_detailed_runs', { count: runsCount })}
              </Text>
            </View>
            {expanded ? (
              <ChevronUp size={14} color={colors.primaryDark} />
            ) : (
              <ChevronDown size={14} color={colors.primaryDark} />
            )}
          </TouchableOpacity>

          {expanded && (
            <View style={styles.runsContainer}>
              {/* ALL PHOTOS (when expanded) */}
              {session.photos && session.photos.length > 0 && (
                <View style={{ marginBottom: 16, paddingTop: 8 }}>
                  <Text style={styles.runsPhotosHeader}>{t('session_photos')}</Text>
                  <View style={styles.runsPhotosList}>
                    {session.photos.map((photo) => {
                      const imageUrl = `${API_BASE_URL}/ski-sessions/photos/${photo.photo_url}`;
                      return (
                        <TouchableOpacity
                          key={photo.id}
                          onPress={() => setSelectedPhotoUrl(imageUrl)}
                          activeOpacity={0.8}
                        >
                          <Image
                            source={{
                              uri: imageUrl,
                              headers: token ? { Authorization: `Bearer ${token}` } : undefined
                            }}
                            style={{ width: 72, height: 72, borderRadius: BORDER_RADIUS.sm }}
                            resizeMode="cover"
                          />
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              )}
              {/* Resort Exploration & Pistes Summary Banner */}
              {(() => {
                const runsList = session.runs || [];
                if (runsList.length === 0) return null;

                const diffCounts: Record<string, number> = {};
                const uniqueNamesSet = new Set<string>();

                runsList.forEach((r) => {
                  const d = (r.predominant_diff || r.matched_piste?.difficulty || r.MatchedPiste?.difficulty || 'other').toLowerCase();
                  diffCounts[d] = (diffCounts[d] || 0) + 1;
                  const pName = getPisteDisplayName(r);
                  if (pName) uniqueNamesSet.add(pName);
                });

                const uniquePistes = Array.from(uniqueNamesSet);
                const resortTotal = session.resort?.total_pistes || (session.resort as any)?.Tags?.statistics?.runs?.count || 0;
                const explorationPct = resortTotal > 0 && uniquePistes.length > 0
                  ? Math.min(100, Math.round((uniquePistes.length / resortTotal) * 100))
                  : null;

                return (
                  <View style={styles.explorationCard}>
                    {/* Header: Exploration Title and Percentage */}
                    <View style={styles.explorationHeader}>
                      <View style={styles.explorationTitleGroup}>
                        <Compass size={14} color={colors.primary} />
                        <Text style={styles.explorationTitle}>
                          {session.resort?.Name || (session.resort as any)?.name ? `Exploración de ${session.resort?.Name || (session.resort as any)?.name}` : 'Pistas de la jornada'}
                        </Text>
                      </View>
                      {explorationPct !== null ? (
                        <View style={styles.explorationPercentBadge}>
                          <Text style={styles.explorationPercentText}>{explorationPct}% completado</Text>
                        </View>
                      ) : (
                        <View style={styles.explorationPercentBadge}>
                          <Text style={styles.explorationPercentText}>{runsList.length} bajadas</Text>
                        </View>
                      )}
                    </View>

                    {/* Progress Bar if resortTotal is known */}
                    {explorationPct !== null && (
                      <View style={styles.explorationBarTrack}>
                        <View style={[styles.explorationBarFill, { width: `${Math.max(6, explorationPct)}%` }]} />
                      </View>
                    )}

                    {/* Difficulty Pills Breakdown */}
                    <View style={styles.diffPillsRow}>
                      {diffCounts.novice ? (
                        <View style={styles.diffPill}>
                          <View style={[styles.diffPillDot, { backgroundColor: '#00a859' }]} />
                          <Text style={styles.diffPillText}>{diffCounts.novice} Verde{diffCounts.novice > 1 ? 's' : ''}</Text>
                        </View>
                      ) : null}
                      {diffCounts.easy ? (
                        <View style={styles.diffPill}>
                          <View style={[styles.diffPillDot, { backgroundColor: '#0072bc' }]} />
                          <Text style={styles.diffPillText}>{diffCounts.easy} Azul{diffCounts.easy > 1 ? 'es' : ''}</Text>
                        </View>
                      ) : null}
                      {diffCounts.intermediate ? (
                        <View style={styles.diffPill}>
                          <View style={[styles.diffPillDot, { backgroundColor: '#f0141e' }]} />
                          <Text style={styles.diffPillText}>{diffCounts.intermediate} Roja{diffCounts.intermediate > 1 ? 's' : ''}</Text>
                        </View>
                      ) : null}
                      {(diffCounts.advanced || diffCounts.expert) ? (
                        <View style={styles.diffPill}>
                          <View style={[styles.diffPillDot, { backgroundColor: '#000000' }]} />
                          <Text style={styles.diffPillText}>{(diffCounts.advanced || 0) + (diffCounts.expert || 0)} Negra{((diffCounts.advanced || 0) + (diffCounts.expert || 0)) > 1 ? 's' : ''}</Text>
                        </View>
                      ) : null}
                      {diffCounts.freeride ? (
                        <View style={styles.diffPill}>
                          <View style={[styles.diffPillDot, { backgroundColor: '#ea580c' }]} />
                          <Text style={styles.diffPillText}>{diffCounts.freeride} Freeride</Text>
                        </View>
                      ) : null}
                    </View>

                    {/* Unique Pistes Skied Tags */}
                    {uniquePistes.length > 0 && (
                      <View style={styles.uniquePistesWrap}>
                        <Text style={styles.uniquePistesLabel}>
                          Pistas recorridas ({uniquePistes.length}{resortTotal > 0 ? `/${resortTotal}` : ''}):
                        </Text>
                        <View style={styles.uniquePistesList}>
                          {uniquePistes.map((pName) => (
                            <View key={pName} style={styles.uniquePisteTag}>
                              <Mountain size={10} color={colors.primary} />
                              <Text style={styles.uniquePisteTagText}>{pName}</Text>
                            </View>
                          ))}
                        </View>
                      </View>
                    )}
                  </View>
                );
              })()}

              {session.runs?.map((run, index) => {
                const diffMeta = getDifficultyMeta(run.predominant_diff || run.matched_piste?.difficulty || run.MatchedPiste?.difficulty || '', colors);
                const pisteName = getPisteDisplayName(run);

                return (
                  <View
                    key={run.id || index}
                    style={styles.runCard}
                  >
                    <View style={styles.runCardHeader}>
                      <View style={{ flex: 1, marginRight: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          {pisteName ? (
                            <Mountain size={13} color={diffMeta.dotBgColor || colors.primary} />
                          ) : null}
                          <Text style={styles.runTitle} numberOfLines={1}>
                            {pisteName ? `Pista ${pisteName}` : t('down_number', { index: index + 1 })}
                          </Text>
                        </View>
                        {pisteName ? (
                          <Text style={styles.runSubtitle}>
                            {t('down_number', { index: index + 1 })}
                          </Text>
                        ) : null}
                      </View>

                      <View style={[styles.diffBadge, { backgroundColor: diffMeta.badgeBgColor, borderColor: diffMeta.borderColor }]}>
                        <View style={[styles.diffDot, { backgroundColor: diffMeta.dotBgColor }]} />
                        <Text style={[styles.diffText, { color: diffMeta.textColor }]}>
                          {t(diffMeta.labelKey, { defaultValue: diffMeta.labelKey })}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.runStatsRow}>
                      <View style={styles.runStatItem}>
                        <Ruler size={11} color={colors.textSecondary} />
                        <Text style={styles.runStatText}>
                          {Math.round(run.total_distance)}m
                        </Text>
                      </View>

                      <View style={styles.runStatItem}>
                        <TrendingDown size={11} color={colors.textSecondary} />
                        <Text style={styles.runStatText}>
                          {Math.round(run.vertical_drop)}m
                        </Text>
                      </View>

                      <View style={styles.runStatItem}>
                        <Zap size={11} color={colors.textSecondary} />
                        <Text style={styles.runStatText}>
                          {msToKmh(run.max_speed)} {t('km_h')}
                        </Text>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      )}

      {/* Social Interactions (Reactions & Comments) */}
      <SessionInteractions
        sessionId={session.id}
        initialReactions={session.reactions}
        initialComments={session.comments}
      />

      {/* Fullscreen Photo Modal */}
      <Modal
        visible={selectedPhotoUrl !== null}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setSelectedPhotoUrl(null)}
        statusBarTranslucent={true}
      >
        <View style={styles.modalBackground}>
          <TouchableOpacity
            style={styles.modalCloseOverlay}
            activeOpacity={1}
            onPress={() => setSelectedPhotoUrl(null)}
          />
          <View style={styles.modalContent}>
            {selectedPhotoUrl && (
              <Image
                source={{
                  uri: selectedPhotoUrl,
                  headers: token ? { Authorization: `Bearer ${token}` } : undefined
                }}
                style={styles.fullscreenImage}
                resizeMode="contain"
              />
            )}

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalButton, styles.downloadButton]}
                onPress={async () => {
                  if (!selectedPhotoUrl) return;
                  if (Platform.OS === 'web') {
                    try {
                      const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
                      const response = await fetch(selectedPhotoUrl, { headers });
                      const blob = await response.blob();
                      const blobUrl = window.URL.createObjectURL(blob);
                      const link = document.createElement('a');
                      link.href = blobUrl;
                      link.download = selectedPhotoUrl.split('/').pop() || 'photo.png';
                      document.body.appendChild(link);
                      link.click();
                      document.body.removeChild(link);
                      window.URL.revokeObjectURL(blobUrl);
                    } catch (error) {
                      console.error("Failed to download image on web:", error);
                      window.open(selectedPhotoUrl, '_blank');
                    }
                  } else {
                    try {
                      const filename = selectedPhotoUrl.split('/').pop() || 'photo.jpg';
                      const localUri = `${FileSystem.cacheDirectory}${filename}`;
                      const headers: Record<string, string> = {};
                      if (token) {
                        headers['Authorization'] = `Bearer ${token}`;
                      }

                      const downloadResult = await FileSystem.downloadAsync(
                        selectedPhotoUrl,
                        localUri,
                        { headers }
                      );

                      if (downloadResult.status === 200) {
                        if (await Sharing.isAvailableAsync()) {
                          await Sharing.shareAsync(downloadResult.uri);
                        } else {
                          showToast(t('sharing_unavailable', 'No se puede compartir o guardar archivos en este dispositivo'), 'error');
                        }
                      } else {
                        showToast(t('download_error_status', 'Error al descargar la imagen: {{status}}', { status: downloadResult.status }), 'error');
                      }
                    } catch (error) {
                      console.error("Failed to download image on mobile:", error);
                      showToast(t('download_error', 'Error al descargar la imagen'), 'error');
                    }
                  }
                }}
              >
                <Text style={styles.modalButtonText}>{t('download', 'Descargar')}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.modalButton, styles.closeButton]}
                onPress={() => setSelectedPhotoUrl(null)}
              >
                <Text style={styles.modalButtonText}>{t('close', 'Cerrar')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const getStyles = (colors: typeof LIGHT_COLORS) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    padding: SPACING.md,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: colors.background,
    padding: SPACING.md,
  },
  loadingCard: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderWidth: 1,
    padding: 24,
    borderRadius: BORDER_RADIUS.xl,
    alignItems: 'center',
    maxWidth: 280,
    width: '100%',
    ...SHADOWS.md,
  },
  noActivityTitle: {
    color: colors.textPrimary,
    fontWeight: '700',
    fontSize: 16,
    marginTop: SPACING.sm,
  },
  noActivitySubtitle: {
    color: colors.textSecondary,
    fontSize: 12,
    textAlign: 'center',
    marginTop: 4,
  },
  headerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8',
    justifyContent: 'space-between',
    marginBottom: SPACING.md,
  },
  title: {
    fontSize: 24,
    fontWeight: '800',
    color: colors.textPrimary,
    lineHeight: 28,
  },
  subtitle: {
    fontSize: 12,
    color: colors.textSecondary,
    fontWeight: '500',
    marginTop: 2,
  },
  badge: {
    backgroundColor: colors.primaryLight,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: BORDER_RADIUS.round,
    borderWidth: 1,
    borderColor: colors.primary,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  badgeText: {
    fontSize: 12,
    color: colors.primaryDark,
    fontWeight: '700',
  },
  card: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    padding: SPACING.md,
    borderRadius: BORDER_RADIUS.xl,
    marginBottom: SPACING.md,
    ...SHADOWS.md,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  userInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  avatarContainer: {
    width: 36,
    height: 36,
    borderRadius: BORDER_RADIUS.round,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.primary,
    overflow: 'hidden',
  },
  avatarImage: {
    width: '100%',
    height: '100%',
  },
  avatarText: {
    color: colors.textPrimary,
    fontWeight: '800',
    fontSize: 12,
  },
  userMeta: {
    flex: 1,
  },
  displayName: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textPrimary,
    lineHeight: 18,
  },
  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  dateText: {
    fontSize: 11,
    color: colors.textSecondary,
    fontWeight: '500',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  activityTypeBadge: {
    backgroundColor: colors.surface,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: BORDER_RADIUS.round,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  activityTypeIcon: {
    fontSize: 12,
  },
  activityTypeText: {
    fontSize: 10,
    color: colors.textSecondary,
    fontWeight: '700',
    paddingRight: 2,
    includeFontPadding: false,
  },
  mapButton: {
    backgroundColor: colors.primary,
    padding: 8,
    borderRadius: BORDER_RADIUS.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  statsGrid: {
    backgroundColor: colors.surface,
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: 6,
  },
  statCol: {
    alignItems: 'center',
    flex: 1,
    paddingHorizontal: 2,
  },
  statLabel: {
    fontSize: 9.5,
    color: colors.textSecondary,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.3,
    marginBottom: 2,
  },
  statValue: {
    fontSize: 13.5,
    fontWeight: '800',
    color: colors.textPrimary,
  },
  statUnit: {
    fontSize: 9.5,
    fontWeight: '500',
    color: colors.textSecondary,
  },
  divider: {
    width: 1,
    height: 24,
    backgroundColor: colors.border,
  },
  photosRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 10,
    marginBottom: 4,
  },
  photoThumbnail: {
    width: 34,
    height: 34,
    borderRadius: BORDER_RADIUS.sm,
  },
  morePhotosBadge: {
    width: 34,
    height: 34,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  morePhotosText: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  runsTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    paddingHorizontal: 4,
    marginTop: 2,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  runsTriggerText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.primaryDark,
  },
  runsContainer: {
    marginTop: 8,
    gap: 8,
  },
  runsPhotosHeader: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 8,
  },
  runsPhotosList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 16,
  },
  runCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
    borderRadius: BORDER_RADIUS.md,
  },
  runCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  runTitle: {
    fontSize: 12.5,
    fontWeight: '800',
    color: colors.textPrimary,
  },
  runSubtitle: {
    fontSize: 10,
    color: colors.textSecondary,
    marginTop: 1,
  },
  explorationCard: {
    backgroundColor: colors.card,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
    gap: 8,
    marginBottom: 6,
  },
  explorationHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  explorationTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  explorationTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.textPrimary,
  },
  explorationPercentBadge: {
    backgroundColor: colors.primary + '18',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: BORDER_RADIUS.sm,
  },
  explorationPercentText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: colors.primary,
  },
  explorationBarTrack: {
    height: 5,
    borderRadius: 2.5,
    backgroundColor: colors.border,
    overflow: 'hidden',
  },
  explorationBarFill: {
    height: '100%',
    borderRadius: 2.5,
    backgroundColor: colors.primary,
  },
  diffPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  diffPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  diffPillDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  diffPillText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  uniquePistesWrap: {
    gap: 4,
    paddingTop: 2,
  },
  uniquePistesLabel: {
    fontSize: 10.5,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  uniquePistesList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
  },
  uniquePisteTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.surface,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.border,
  },
  uniquePisteTagText: {
    fontSize: 10,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  diffBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: BORDER_RADIUS.round,
    borderWidth: 1,
  },
  diffDot: {
    width: 7,
    height: 7,
    borderRadius: BORDER_RADIUS.round,
  },
  diffText: {
    fontSize: 10,
    fontWeight: '700',
  },
  runStatsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    backgroundColor: colors.card,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: BORDER_RADIUS.sm,
    borderWidth: 1,
    borderColor: colors.border,
  },
  runStatItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  runStatText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  modalBackground: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.9)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalCloseOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  modalContent: {
    width: '90%',
    height: '80%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  fullscreenImage: {
    width: '100%',
    height: '100%',
  },
  modalActions: {
    flexDirection: 'row',
    gap: 16,
    marginTop: 20,
  },
  modalButton: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: BORDER_RADIUS.md,
    justifyContent: 'center',
    alignItems: 'center',
    minWidth: 100,
  },
  downloadButton: {
    backgroundColor: colors.primary,
  },
  closeButton: {
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
  },
  modalButtonText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 14,
  },
  toggleBar: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: BORDER_RADIUS.md,
    padding: 4,
    marginBottom: SPACING.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  toggleBtn: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: BORDER_RADIUS.sm,
  },
  activeToggleBtn: {
    backgroundColor: colors.primary,
  },
  toggleText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  activeToggleText: {
    color: '#ffffff',
  },
  subFilterBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: SPACING.md,
    gap: 8,
    flexWrap: 'wrap',
  },
  pillGroup: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: BORDER_RADIUS.round,
    padding: 3,
  },
  smallPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: BORDER_RADIUS.round,
  },
  smallPillActive: {
    backgroundColor: colors.primary,
  },
  smallPillText: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  smallPillTextActive: {
    color: '#ffffff',
  },
  leaderboardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: SPACING.sm,
    backgroundColor: colors.card,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: 8,
    ...SHADOWS.sm,
  },
  leaderboardRowMe: {
    borderColor: colors.primary,
    borderWidth: 1.5,
    backgroundColor: colors.primaryLight,
  },
  leaderboardRankCol: {
    width: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rankNumber: {
    fontSize: 14,
    fontWeight: '800',
    color: colors.textSecondary,
  },
  leaderboardAvatarContainer: {
    width: 32,
    height: 32,
    borderRadius: BORDER_RADIUS.round,
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    marginRight: 12,
  },
  leaderboardAvatar: {
    width: '100%',
    height: '100%',
  },
  leaderboardAvatarText: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.textSecondary,
  },
  leaderboardInfoCol: {
    flex: 1,
  },
  leaderboardName: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  leaderboardNameMe: {
    color: colors.primaryDark,
  },
  leaderboardValueCol: {
    alignItems: 'flex-end',
  },
  leaderboardValueText: {
    fontSize: 14,
    fontWeight: '800',
    color: colors.primary,
  },
});