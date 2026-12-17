import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  Alert,
  Platform,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import Animated, {
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  withSequence,
} from "react-native-reanimated";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import * as Clipboard from "expo-clipboard";
import {
  useGetMatch,
  useStartMatch,
  useAbandonMatch,
  getGetMatchQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth as useClerkAuth } from "@clerk/clerk-expo";
import Colors, { seatColorFor } from "@/constants/colors";
import { Gradients } from "@/constants/theme";
import { useAuth } from "@/lib/auth";

export default function WaitingRoomScreen() {
  const { matchId, inviteCode } = useLocalSearchParams<{
    matchId: string;
    inviteCode: string;
  }>();
  const { user } = useAuth();
  const { getToken } = useClerkAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const leftRef = useRef(false);
  const insets = useSafeAreaInsets();
  const [copied, setCopied] = useState(false);

  const pulseOpacity = useSharedValue(1);
  const pulseStyle = useAnimatedStyle(() => ({ opacity: pulseOpacity.value }));

  const startBtnScale = useSharedValue(1);
  const startBtnStyle = useAnimatedStyle(() => ({ transform: [{ scale: startBtnScale.value }] }));

  useEffect(() => {
    pulseOpacity.value = withRepeat(
      withSequence(
        withTiming(0.4, { duration: 800 }),
        withTiming(1, { duration: 800 }),
      ),
      -1,
    );
  }, []);

  const { data: matchData, isLoading } = useGetMatch(matchId ?? "", {
    query: {
      queryKey: getGetMatchQueryKey(matchId ?? ""),
      refetchInterval: 3000,
      enabled: !!matchId,
    },
  });

  const players = matchData?.players ?? [];
  const matchStatus = matchData?.match?.status;
  const isOpenTable = matchData?.match?.visibility === "open";
  const seats = matchData?.match?.seats ?? 4;

  // Live room: joins, leaves, the start (an open table starts by itself when
  // full) and the table closing. Being connected here is also how the server
  // knows the host is still in the waiting room.
  useEffect(() => {
    if (!matchId) return;
    let mounted = true;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => queryClient.invalidateQueries({ queryKey: getGetMatchQueryKey(matchId) });

    async function connect() {
      const domain = process.env.EXPO_PUBLIC_DOMAIN ?? "";
      if (!domain) return;
      let token: string | null = null;
      try {
        token = await getToken();
      } catch {
        // polling covers it
      }
      if (!mounted) return;
      ws = new WebSocket(`wss://${domain}/ws?matchId=${matchId}`, token ? [`bearer-${token}`] : undefined);
      ws.onmessage = (event) => {
        if (!mounted) return;
        try {
          const msg = JSON.parse(event.data as string) as { type: string; reason?: string };
          if (msg.type === "player_joined" || msg.type === "player_left") refresh();
          if (msg.type === "game_started") {
            leftRef.current = true;
            router.replace({ pathname: "/(game)/match", params: { matchId } });
          }
          if (msg.type === "table_closed" && !leftRef.current) {
            leftRef.current = true;
            Alert.alert(
              "Table closed",
              msg.reason === "expired"
                ? "Nobody started this table within 10 minutes, so it closed."
                : "The host left, so the table closed.",
            );
            router.replace({ pathname: "/(game)/lobby" });
          }
        } catch {
          // ignore malformed frames
        }
      };
      ws.onclose = () => {
        if (!mounted) return;
        retry = setTimeout(connect, 2500);
      };
      ws.onerror = () => {
        try {
          ws?.close();
        } catch {
          // onclose retries
        }
      };
    }
    connect();
    return () => {
      mounted = false;
      if (retry) clearTimeout(retry);
      if (ws) {
        ws.onclose = null;
        ws.onmessage = null;
        try {
          ws.close();
        } catch {
          // already closed
        }
      }
    };
  }, [matchId]);
  // Fall back to the polled match data when no code was passed in the route
  // (e.g. rematch entries that only carry matchId).
  const displayCode = inviteCode ?? matchData?.match?.inviteCode ?? "";
  const isHost = !!user?.id && matchData?.match?.createdBy === user.id;

  useEffect(() => {
    if (matchStatus === "in_progress") {
      leftRef.current = true;
      router.replace({ pathname: "/(game)/match", params: { matchId } });
    } else if (matchStatus === "finished" && !leftRef.current) {
      leftRef.current = true;
      router.replace({ pathname: "/(game)/lobby" });
    }
  }, [matchStatus, matchId]);

  const { mutate: abandonMatchMutate, isPending: isEnding } = useAbandonMatch({
    mutation: {
      onSuccess: () => {
        leftRef.current = true;
        router.replace({ pathname: "/(game)/lobby" });
      },
      onError: (err) => {
        const message = (err as { data?: { error?: string } })?.data?.error ?? "Failed to end match";
        Alert.alert("Error", message);
      },
    },
  });

  const handleEndMatch = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    Alert.alert(
      isOpenTable ? "Close table" : "End Match",
      isOpenTable
        ? "This closes the table for everyone sitting at it. Are you sure?"
        : "This will end the match for all players. Are you sure?",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: isOpenTable ? "Close table" : "End Match",
          style: "destructive",
          onPress: () => {
            if (matchId) abandonMatchMutate({ matchId });
          },
        },
      ],
    );
  };


  const { mutate: startMatchMutate, isPending: isStarting } = useStartMatch({
    mutation: {
      onSuccess: () => {
        router.replace({ pathname: "/(game)/match", params: { matchId } });
      },
      onError: (err) => {
        const message = (err as { data?: { error?: string } })?.data?.error ?? "Failed to start match";
        Alert.alert("Error", message);
      },
    },
  });

  const handleStartGame = () => {
    if (players.length < 2) {
      Alert.alert("Not enough players", "Need at least 2 players to start.");
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    startBtnScale.value = withSequence(
      withTiming(0.94, { duration: 100 }),
      withTiming(1, { duration: 100 }),
    );
    startMatchMutate({ matchId });
  };

  const handleCopyCode = async () => {
    if (displayCode) {
      try {
        await Clipboard.setStringAsync(displayCode);
      } catch (e) {
        console.warn("Clipboard copy failed:", e);
      }
    }
    Haptics.selectionAsync();
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const topInset = Platform.OS === "web" ? 67 : insets.top;
  const bottomInset = Platform.OS === "web" ? 34 : insets.bottom;

  const canStart = isHost && players.length >= 2 && players.length <= seats;

  const handleLeaveTable = () => {
    Haptics.selectionAsync();
    if (matchId) abandonMatchMutate({ matchId });
  };

  return (
    <View style={styles.container}>
      <LinearGradient
        colors={Gradients.sanctum}
        style={StyleSheet.absoluteFill}
      />

      <View style={[styles.header, { paddingTop: topInset + 16 }]}>
        <Pressable
          onPress={() => router.back()}
          style={({ pressed }) => [styles.backBtn, pressed && { opacity: 0.6 }]}
        >
          <Ionicons name="chevron-back" size={24} color={Colors.textSecondary} />
        </Pressable>
        <Text style={styles.headerTitle}>{isOpenTable ? "Open Table" : "Waiting Room"}</Text>
        <View style={styles.backBtn} />
      </View>

      <View style={styles.body}>
        <Animated.View entering={FadeInDown.delay(100).duration(600)} style={styles.codeSection}>
          <Text style={styles.codeLabel}>Invite Code</Text>
          <Pressable
            onPress={handleCopyCode}
            style={({ pressed }) => [styles.codeCard, pressed && { opacity: 0.85 }]}
            testID="invite-code-display"
          >
            <LinearGradient
              colors={["#1E1830", "#12101E"]}
              style={styles.codeGradient}
            >
              <Text style={styles.codeText}>{displayCode}</Text>
              <View style={styles.copyBtn}>
                <Ionicons
                  name={copied ? "checkmark" : "copy-outline"}
                  size={18}
                  color={copied ? Colors.accentGreen : Colors.textSecondary}
                />
              </View>
            </LinearGradient>
          </Pressable>
          <Text style={styles.codeHint}>
            {isOpenTable
              ? "Listed in Open Tables for anyone to join. Friends can also use this code."
              : "Share this code with friends"}
          </Text>
          {isOpenTable && (
            <Text style={styles.codeHint} testID="open-table-rules">
              Starts by itself when all {seats} seats are taken. Closes if not started within 10 minutes.
            </Text>
          )}
        </Animated.View>

        <Animated.View entering={FadeInDown.delay(200).duration(600)} style={styles.playersSection}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Players</Text>
            <View style={styles.playerCount}>
              <Animated.View style={[styles.liveDot, pulseStyle]} />
              <Text style={styles.playerCountText}>{players.length} / {seats}</Text>
            </View>
          </View>

          {isLoading && players.length === 0 ? (
            <ActivityIndicator color={Colors.brand} style={{ marginTop: 20 }} />
          ) : (
            <View style={styles.playersGrid}>
              {players.map((player, idx) => {
                const isMe = player.userId === user?.id;
                const isPlayerHost = player.userId === matchData?.match?.createdBy;
                const color = seatColorFor(idx);

                return (
                  <Animated.View
                    key={player.userId}
                    entering={FadeInDown.delay(300 + idx * 80).duration(500)}
                    style={[styles.playerSlot, styles.playerSlotFilled, { borderColor: color }]}
                  >
                    <View style={[styles.playerAvatar, { borderWidth: 2, borderColor: color }]}>
                      <MaterialCommunityIcons
                        name="account-circle"
                        size={28}
                        color={color}
                      />
                    </View>
                    <Text style={[styles.playerName, { color }]} numberOfLines={1}>
                      {player.displayName}
                    </Text>
                    <View style={styles.badgeRow}>
                      {isMe && <Text style={styles.youBadge}>You</Text>}
                      {isPlayerHost && <Text style={styles.hostBadge}>Host</Text>}
                    </View>
                  </Animated.View>
                );
              })}
              {players.length < seats && (
                <Animated.View
                  entering={FadeInDown.delay(300 + players.length * 80).duration(500)}
                  style={[styles.playerSlot, styles.playerSlotEmpty]}
                >
                  <Pressable onPress={handleCopyCode} style={styles.inviteTile}>
                    <View style={styles.emptySlot}>
                      <Ionicons name="person-add" size={22} color={Colors.brand} />
                    </View>
                    <Text style={styles.emptySlotText}>
                      {isOpenTable
                        ? `${seats - players.length} seat${seats - players.length === 1 ? "" : "s"} open`
                        : players.length < 2
                        ? "Invite a friend to start"
                        : "Room for more"}
                    </Text>
                    <Text style={styles.inviteTileCode}>
                      {copied ? "✓ copied" : `tap to copy ${displayCode}`}
                    </Text>
                  </Pressable>
                </Animated.View>
              )}
            </View>
          )}
        </Animated.View>
      </View>

      <View style={[styles.footer, { paddingBottom: bottomInset + 16 }]}>
        {isHost ? (
          <Animated.View style={[styles.startBtnWrapper, startBtnStyle]}>
            <Pressable
              onPress={handleStartGame}
              disabled={!canStart || isStarting}
              style={({ pressed }) => [
                styles.startBtn,
                !canStart && styles.startBtnDisabled,
                pressed && canStart && { opacity: 0.85 },
              ]}
              testID="start-game-button"
            >
              {isStarting ? (
                <View style={styles.loadingBtn}>
                  <ActivityIndicator color={Colors.bgDeep} />
                </View>
              ) : (
                <LinearGradient
                  colors={canStart ? [Colors.brand, Colors.brandDim] : [Colors.bgSurface, Colors.bgCard]}
                  style={styles.startBtnGradient}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                >
                  <Ionicons name="flash" size={22} color={canStart ? Colors.bgDeep : Colors.textMuted} />
                  <Text style={[styles.startBtnText, !canStart && { color: Colors.textMuted }]}>
                    {canStart
                      ? `Start with ${players.length} players`
                      : `Need ${Math.max(0, 2 - players.length)} more player${players.length === 1 ? "" : "s"}`}
                  </Text>
                </LinearGradient>
              )}
            </Pressable>
          </Animated.View>
        ) : (
          <View style={styles.waitingBanner}>
            <ActivityIndicator size="small" color={Colors.brand} />
            <Text style={styles.waitingBannerText}>
              {isOpenTable ? "Starts when the table fills, or when the host starts it" : "Waiting for host to start..."}
            </Text>
          </View>
        )}

        {!isHost && isOpenTable && (
          <Pressable
            onPress={handleLeaveTable}
            disabled={isEnding}
            style={({ pressed }) => [styles.endBtn, pressed && { opacity: 0.6 }]}
            testID="leave-table-button"
          >
            {isEnding ? (
              <ActivityIndicator size="small" color={Colors.textSecondary} />
            ) : (
              <>
                <Ionicons name="exit-outline" size={18} color={Colors.textSecondary} />
                <Text style={[styles.endBtnText, { color: Colors.textSecondary }]}>Leave table</Text>
              </>
            )}
          </Pressable>
        )}

        {isHost && (
          <Pressable
            onPress={handleEndMatch}
            disabled={isEnding}
            style={({ pressed }) => [styles.endBtn, pressed && { opacity: 0.6 }]}
            testID="end-match-button"
          >
            {isEnding ? (
              <ActivityIndicator size="small" color={Colors.accentRed} />
            ) : (
              <>
                <Ionicons name="close-circle-outline" size={18} color={Colors.accentRed} />
                <Text style={styles.endBtnText}>{isOpenTable ? "Close table" : "End Match"}</Text>
              </>
            )}
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.bgDeep,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingBottom: 16,
  },
  backBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    fontSize: 18,
    fontFamily: "Cinzel_700Bold",
    color: Colors.textPrimary,
    letterSpacing: 1,
  },
  body: {
    flex: 1,
    paddingHorizontal: 24,
    gap: 28,
  },
  codeSection: {
    alignItems: "center",
    gap: 10,
  },
  codeLabel: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
    color: Colors.textMuted,
    textTransform: "uppercase",
    letterSpacing: 2,
  },
  codeCard: {
    width: "100%",
    borderRadius: 16,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: Colors.border,
  },
  codeGradient: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 24,
    paddingVertical: 18,
  },
  codeText: {
    fontSize: 32,
    fontFamily: "Inter_700Bold",
    color: Colors.brand,
    letterSpacing: 8,
  },
  copyBtn: {
    padding: 8,
  },
  codeHint: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: Colors.textMuted,
  },
  playersSection: {
    gap: 16,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionTitle: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
    color: Colors.textPrimary,
  },
  playerCount: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Colors.accentGreen,
  },
  playerCountText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    color: Colors.textSecondary,
  },
  playersGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  playerSlot: {
    width: "47%",
    borderRadius: 16,
    padding: 16,
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    minHeight: 120,
    justifyContent: "center",
  },
  playerSlotFilled: {
    backgroundColor: Colors.bgCard,
    borderColor: Colors.border,
  },
  playerSlotEmpty: {
    backgroundColor: "transparent",
    borderColor: Colors.border,
    borderStyle: "dashed",
  },
  playerAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: Colors.bgSurface,
    alignItems: "center",
    justifyContent: "center",
  },
  playerAvatarMe: {
    backgroundColor: "rgba(200,155,60,0.15)",
    borderWidth: 1,
    borderColor: Colors.brand,
  },
  playerName: {
    fontSize: 13,
    fontFamily: "Inter_600SemiBold",
    color: Colors.textSecondary,
    textAlign: "center",
  },
  badgeRow: {
    flexDirection: "row",
    gap: 4,
  },
  youBadge: {
    fontSize: 10,
    fontFamily: "Inter_600SemiBold",
    color: Colors.brand,
    backgroundColor: "rgba(200,155,60,0.15)",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  hostBadge: {
    fontSize: 10,
    fontFamily: "Inter_600SemiBold",
    color: Colors.textMuted,
    backgroundColor: Colors.bgSurface,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  emptySlot: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: Colors.bgSurface,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: Colors.border,
    borderStyle: "dashed",
  },
  emptySlotText: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: Colors.textMuted,
  },
  inviteTile: {
    alignItems: "center",
    gap: 8,
  },
  inviteTileCode: {
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    color: Colors.brand,
    letterSpacing: 1,
  },
  waitingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingTop: 4,
  },
  waitingText: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: Colors.textMuted,
  },
  footer: {
    paddingHorizontal: 24,
  },
  startBtnWrapper: {
    width: "100%",
  },
  startBtn: {
    borderRadius: 16,
    overflow: "hidden",
  },
  startBtnDisabled: {
    opacity: 1,
  },
  startBtnGradient: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 18,
  },
  loadingBtn: {
    paddingVertical: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.bgSurface,
  },
  startBtnText: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
    color: Colors.bgDeep,
  },
  endBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    marginTop: 12,
  },
  endBtnText: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: Colors.accentRed,
  },
  waitingBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingVertical: 18,
  },
  waitingBannerText: {
    fontSize: 15,
    fontFamily: "Inter_500Medium",
    color: Colors.textSecondary,
  },
});
