import { useRef, type ReactNode, type RefObject } from 'react';
import { Animated, RefreshControl, View, type ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '@/theme/ThemeProvider';

import { IconButton } from './Button';
import { HelpedNote } from './HelpedNote';
import { Text } from './Text';

const BAR = 64;

/**
 * Tab-root scaffold (prototype `.topbar.clear` + `.bigtitle.tuck`): a 64dp clear top bar with the
 * large display title tucked under it; once scrolled, the bar gets the background, a hairline and a
 * 22/28 title.
 */
export function LargeTitleScreen({
  title,
  actions,
  children,
  refreshing,
  onRefresh,
  bottomInset = 0,
  sticky,
  scrollRef,
}: {
  title: string;
  /** Pinned under the top bar once scrolled to (Library's search field). */
  sticky?: ReactNode;
  scrollRef?: RefObject<ScrollView | null>;
  actions?: ReactNode;
  children: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  bottomInset?: number;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const y = useRef(new Animated.Value(0)).current;
  const lift = y.interpolate({ inputRange: [24, 40], outputRange: [0, 1], extrapolate: 'clamp' });
  // The title block is 52dp and starts 28dp under the bar, so the sticky block reaches the bar after 24dp.
  const stick = y.interpolate({
    inputRange: [24, 25],
    outputRange: [0, 1],
    extrapolateLeft: 'clamp',
    extrapolateRight: 'extend',
  });

  return (
    <View className="flex-1 bg-bg">
      <Animated.ScrollView
        ref={scrollRef as never}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingTop: insets.top + BAR - 28,
          paddingBottom: 32 + bottomInset,
        }}
        scrollEventThrottle={16}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y } } }], {
          useNativeDriver: true,
        })}
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={!!refreshing}
              onRefresh={onRefresh}
              progressViewOffset={insets.top + BAR}
              colors={[colors.primary]}
              progressBackgroundColor={colors.surface}
            />
          ) : undefined
        }
      >
        <Text
          variant="display"
          accessibilityRole="header"
          className="px-4 pb-3"
          style={{ marginRight: actions ? 64 : 0 }}
        >
          {title}
        </Text>
        {sticky ? (
          <Animated.View
            style={{ zIndex: 10, backgroundColor: colors.bg, transform: [{ translateY: stick }] }}
          >
            {sticky}
          </Animated.View>
        ) : null}
        <View style={{ zIndex: 0 }}>
          <HelpedNote />
          {children}
        </View>
      </Animated.ScrollView>

      {/* Top bar: clear until the content scrolls under it. */}
      <View
        pointerEvents="box-none"
        style={{ position: 'absolute', top: 0, left: 0, right: 0, paddingTop: insets.top }}
      >
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            opacity: lift,
            backgroundColor: colors.bg,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
          }}
        />
        <View
          pointerEvents="box-none"
          className="flex-row items-center gap-1 px-1"
          style={{ height: BAR }}
        >
          <Animated.View style={{ flex: 1, marginLeft: 12, opacity: lift }} pointerEvents="none">
            <Text variant="bar-title" numberOfLines={1} importantForAccessibility="no">
              {title}
            </Text>
          </Animated.View>
          {actions}
        </View>
      </View>
    </View>
  );
}

/** Small top bar (64dp) for stack screens: back button + optional title. */
export function TopBar({
  title,
  subtitle,
  onBack,
  actions,
}: {
  title?: string;
  /** A line under the title */
  subtitle?: ReactNode;
  onBack?: () => void;
  actions?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View className="bg-bg" style={{ paddingTop: insets.top }}>
      <View className="flex-row items-center gap-1 px-1" style={{ height: BAR }}>
        {onBack ? <IconButton icon="back" label="Back" onPress={onBack} /> : null}
        <View className={`flex-1 ${subtitle ? 'ml-1' : 'ml-3'}`}>
          {title ? (
            <Text variant={subtitle ? 'body-strong' : 'bar-title'} numberOfLines={1}>
              {title}
            </Text>
          ) : null}
          {subtitle}
        </View>
        {actions}
      </View>
    </View>
  );
}
