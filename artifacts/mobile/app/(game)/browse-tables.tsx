import React, { useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  ActivityIndicator,
  Alert,
  Platform,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter, useFocusEffect } from "expo-router";
import Animated, { FadeInDown, LinearTransition } from "react-native-reanimated";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useCreateMatch, useJoinOpenTable } from "@workspace/api-client-react";
import type { OpenTable } from "@workspace/api-client-react";
import Colors, { seatColorFor } from "@/constants/colors";
import { Gradients } from "@/constants/theme";
import { useAuth } from "@/lib/auth";
import { useOpenTables } from "@/lib/useOpenTables";
import { formatWaiting, seatsLabel, tableAction } from "@/lib/openTables";

const SEAT_CHOICES = [2, 3, 4] as const;

/**
 * Open lobby: tables waiting for players, like online Magic or poker. Join
 * one with a tap (no code), or host your own with 2-4 seats. A table starts
 * by itself when full; the host can start early once 2 are in.
 */
export default function BrowseTablesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const topInset = Platform.OS === "web" ? 67 : insets.top;
  const bottomInset = Platform.OS === "web" ? 34 : insets.bottom;

  const [focused, setFocused] = useState(true);
  useFocusEffect(
    React.useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  const { tables, loading, receivedAt } = useOpenTables(focused);
  const [seats, setSeats] = useState<number>(2);
  const [joiningId, setJoiningId] = useState<string | null>(null);

  const goTo = (match: { id: string; inviteCode: string; status: string }) => {
    if (match.status === "in_progress") {
      router.push({ pathname: "/(game)/match", params: { matchId: match.id } });
    } else {
      router.push({ pathname: "/(game)/waiting-room", params: { matchId: match.id, inviteCode: match.inviteCode } });
    }
  };

  const { mutate: createMatch, isPending: isHosting } = useCreateMatch({
    mutation: {
      onSuccess: (data) => goTo(data.match),
      onError: (err) => {
        const message = (err as { data?: { error?: string } })?.data?.error ?? "Couldn't host a table";
        Alert.alert("Error", message);
      },
    },
  });

  const { mutate: joinTable } = useJoinOpenTable({
    mutation: {
      onSuccess: (data) => {
        setJoiningId(null);
        goTo(data.match);
      },
      onError: (err) => {
        setJoiningId(null);
        const message = (err as { data?: { error?: string } })?.data?.error ?? "Couldn't join that table";
        Alert.alert("Table unavailable", message);
      },
    },
  });

  const handleHost = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    createMatch({ data: { visibility: "open", seats } });
  };

  const handleTable = (table: OpenTable) => {
    const action = tableAction(table, user?.id);
    if (action === "full") return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (action === "open") {
      router.push({ pathname: "/(game)/waiting-room", params: { matchId: table.matchId } });
      return;
    }
    setJoiningId(table.matchId);
    joinTable({ matchId: table.matchId });
  };

  return (
    <View style={styles.container}>
      <LinearGradient colors={Gradients.sanctum} style={StyleSheet.absoluteFill} />

      <View style={[styles.header, { paddingTop: topInset + 16 }]}>
        <Pressable
          onPress={() => router.back()}
          style={({ pressed }) => [styles.backBtn, pressed && { opacity: 0.6 }]}
          testID="browse-back"
        >
          <Ionicons name="chevron-back" size={24} color={Colors.textSecondary} />
        </Pressable>
        <Text style={styles.headerTitle}>Open Tables</Text>
        <View style={styles.backBtn} />
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[styles.body, { paddingBottom: bottomInset + 24 }]}
        showsVerticalScrollIndicator={false}
      >
        <Animated.View entering={FadeInDown.delay(80).duration(500)} style={styles.hostCard}>
          <View style={styles.hostHead}>
            <MaterialCommunityIcons name="table-chair" size={22} color={Colors.brand} />
            <View style={{ flex: 1 }}>
              <Text style={styles.hostTitle}>Host a table</Text>
              <Text style={styles.hostDesc}>Anyone can sit down. It starts when every seat is taken.</Text>
            </View>
          </View>
          <View style={styles.seatRow}>
            <Text style={styles.seatLabel}>Seats</Text>
            {SEAT_CHOICES.map((n) => (
              <Pressable
                key={n}
                onPress={() => {
                  Haptics.selectionAsync();
                  setSeats(n);
                }}
                style={[styles.seatChip, seats === n && styles.seatChipOn]}
                testID={`host-seats-${n}`}
              >
                <Text style={[styles.seatChipText, seats === n && styles.seatChipTextOn]}>{n}</Text>
              </Pressable>
            ))}
            <Pressable
              onPress={handleHost}
              disabled={isHosting}
              style={({ pressed }) => [styles.hostBtn, pressed && { opacity: 0.85 }]}
              testID="host-table-button"
            >
              {isHosting ? (
                <ActivityIndicator size="small" color={Colors.bgDeep} />
              ) : (
                <Text style={styles.hostBtnText}>Host</Text>
              )}
            </Pressable>
          </View>
        </Animated.View>

        <View style={styles.listHead}>
          <Text style={styles.listTitle}>Waiting for players</Text>
          {tables.length > 0 && <Text style={styles.listCount}>{tables.length}</Text>}
        </View>

        {loading ? (
          <ActivityIndicator color={Colors.brand} style={{ marginTop: 24 }} />
        ) : tables.length === 0 ? (
          <View style={styles.empty} testID="open-tables-empty">
            <MaterialCommunityIcons name="cards-outline" size={36} color={Colors.textMuted} />
            <Text style={styles.emptyTitle}>No open tables right now</Text>
            <Text style={styles.emptyDesc}>Host one above and other players will see it here.</Text>
          </View>
        ) : (
          tables.map((t) => {
            const action = tableAction(t, user?.id);
            const waited = t.waitingMs + (Date.now() - receivedAt);
            return (
              <Animated.View key={t.matchId} layout={LinearTransition} entering={FadeInDown.duration(300)}>
                <Pressable
                  onPress={() => handleTable(t)}
                  disabled={action === "full" || joiningId !== null}
                  style={({ pressed }) => [styles.tableCard, pressed && { opacity: 0.85 }]}
                  testID={`open-table-${t.matchId}`}
                >
                  <View style={{ flex: 1, gap: 6 }}>
                    <Text style={styles.tableHost} numberOfLines={1}>
                      {t.hostName}
                      {t.hostUserId === user?.id ? <Text style={styles.youTag}>  (your table)</Text> : null}
                    </Text>
                    <View style={styles.seatDots}>
                      {Array.from({ length: t.seats }).map((_, i) => (
                        <View
                          key={i}
                          style={[
                            styles.seatDot,
                            i < t.playerCount
                              ? { backgroundColor: seatColorFor(i), borderColor: seatColorFor(i) }
                              : styles.seatDotEmpty,
                          ]}
                        />
                      ))}
                      <Text style={styles.tableMeta}>
                        {seatsLabel(t.playerCount, t.seats)} · waiting {formatWaiting(waited)}
                      </Text>
                    </View>
                  </View>
                  {joiningId === t.matchId ? (
                    <ActivityIndicator color={Colors.brand} />
                  ) : (
                    <View style={[styles.joinPill, action !== "join" && styles.joinPillMuted]}>
                      <Text style={[styles.joinPillText, action !== "join" && { color: Colors.textSecondary }]}>
                        {action === "join" ? "Join" : action === "open" ? "Open" : "Full"}
                      </Text>
                    </View>
                  )}
                </Pressable>
              </Animated.View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.bgDeep },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  backBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  headerTitle: { fontSize: 18, fontFamily: "Cinzel_700Bold", color: Colors.textPrimary, letterSpacing: 1 },
  body: { paddingHorizontal: 20, gap: 14 },
  hostCard: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(200,155,60,0.4)",
    backgroundColor: "rgba(30,30,66,0.9)",
    padding: 14,
    gap: 12,
  },
  hostHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  hostTitle: { fontSize: 16, fontFamily: "Inter_700Bold", color: Colors.textPrimary },
  hostDesc: { fontSize: 12, fontFamily: "Inter_400Regular", color: Colors.textMuted, marginTop: 2 },
  seatRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  seatLabel: { fontSize: 13, fontFamily: "Inter_600SemiBold", color: Colors.textSecondary, marginRight: 2 },
  seatChip: {
    width: 38,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: Colors.border,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.bgCard,
  },
  seatChipOn: { borderColor: Colors.brand, backgroundColor: "rgba(200,155,60,0.18)" },
  seatChipText: { fontSize: 14, fontFamily: "Inter_700Bold", color: Colors.textMuted },
  seatChipTextOn: { color: Colors.brand },
  hostBtn: {
    marginLeft: "auto",
    backgroundColor: Colors.brand,
    borderRadius: 10,
    paddingHorizontal: 18,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  hostBtnText: { fontSize: 14, fontFamily: "Inter_700Bold", color: Colors.bgDeep },
  listHead: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 6 },
  listTitle: { fontSize: 15, fontFamily: "Inter_600SemiBold", color: Colors.textPrimary },
  listCount: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    color: Colors.bgDeep,
    backgroundColor: Colors.brand,
    borderRadius: 9,
    paddingHorizontal: 7,
    paddingVertical: 1,
    overflow: "hidden",
  },
  empty: { alignItems: "center", gap: 8, paddingVertical: 32 },
  emptyTitle: { fontSize: 15, fontFamily: "Inter_600SemiBold", color: Colors.textSecondary },
  emptyDesc: { fontSize: 13, fontFamily: "Inter_400Regular", color: Colors.textMuted, textAlign: "center" },
  tableCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: Colors.border,
    backgroundColor: "rgba(16,16,36,0.92)",
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  tableHost: { fontSize: 15, fontFamily: "Inter_700Bold", color: Colors.textPrimary },
  youTag: { fontSize: 12, fontFamily: "Inter_500Medium", color: Colors.brand },
  seatDots: { flexDirection: "row", alignItems: "center", gap: 5 },
  seatDot: { width: 10, height: 10, borderRadius: 5, borderWidth: 1 },
  seatDotEmpty: { borderColor: Colors.borderLight, backgroundColor: "transparent" },
  tableMeta: { fontSize: 12, fontFamily: "Inter_400Regular", color: Colors.textMuted, marginLeft: 4 },
  joinPill: { backgroundColor: Colors.brand, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 8 },
  joinPillMuted: { backgroundColor: Colors.bgSurface },
  joinPillText: { fontSize: 13, fontFamily: "Inter_700Bold", color: Colors.bgDeep },
});
