import React from "react";
import { View, Text, StyleSheet, Pressable } from "react-native";
import Animated, { FadeInDown, FadeOut } from "react-native-reanimated";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import Colors from "@/constants/colors";

interface Props {
  /** How many other players are searching (from usePlayersSearching). */
  count: number;
  onJoin: () => void;
  /** Shows a close button when given. */
  onDismiss?: () => void;
  testID?: string;
}

/** "A player is looking for a match - Join" (in-app only, never push). */
export function QuickPlayInviteBanner({ count, onJoin, onDismiss, testID }: Props) {
  if (count <= 0) return null;
  const label =
    count === 1 ? "A player is looking for a match" : `${count} players are looking for a match`;
  return (
    <Animated.View entering={FadeInDown.duration(350)} exiting={FadeOut.duration(200)} style={styles.banner} testID={testID}>
      <View style={styles.iconBg}>
        <MaterialCommunityIcons name="sword-cross" size={18} color={Colors.brand} />
      </View>
      <Text style={styles.text} numberOfLines={2}>
        {label}
      </Text>
      <Pressable
        onPress={onJoin}
        style={({ pressed }) => [styles.joinBtn, pressed && { opacity: 0.85 }]}
        testID={testID ? `${testID}-join` : undefined}
      >
        <Text style={styles.joinText}>Join</Text>
      </Pressable>
      {onDismiss && (
        <Pressable onPress={onDismiss} hitSlop={10} style={styles.closeBtn} accessibilityLabel="Dismiss">
          <Ionicons name="close" size={16} color={Colors.textMuted} />
        </Pressable>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "rgba(24,24,54,0.96)",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(200,155,60,0.55)",
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  iconBg: {
    width: 32,
    height: 32,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(200,155,60,0.15)",
  },
  text: {
    flex: 1,
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: Colors.textPrimary,
  },
  joinBtn: {
    backgroundColor: Colors.brand,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  joinText: {
    fontSize: 13,
    fontFamily: "Inter_700Bold",
    color: Colors.bgDeep,
  },
  closeBtn: {
    padding: 2,
  },
});
