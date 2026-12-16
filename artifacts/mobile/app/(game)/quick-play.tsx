import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  AppState,
  Platform,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import Animated, {
  FadeIn,
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useAuth as useClerkAuth } from "@clerk/clerk-expo";
import {
  joinQuickPlay,
  leaveQuickPlay,
  getQuickPlayStatus,
  createMatch,
  getMatch,
} from "@workspace/api-client-react";
import type { QuickPlayStatus } from "@workspace/api-client-react";
import Colors from "@/constants/colors";
import { Gradients } from "@/constants/theme";

/** After this long with no opponent, offer a game against the AI (search keeps going). */
const OFFER_AI_AFTER_S = 30;
/** Status poll: a fallback for a dropped socket, and it keeps us in the queue. */
const STATUS_POLL_MS = 4000;

type Phase = "joining" | "searching" | "paused" | "error";

function formatElapsed(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function errorMessage(err: unknown, fallback: string): string {
  return (err as { data?: { error?: string } })?.data?.error ?? fallback;
}

/**
 * Quick Play: searches for one stranger to play 1v1, first come first served.
 * Searching only runs while this screen is open and the app is in the
 * foreground; backgrounding the app pauses (leaves) the search.
 */
export default function QuickPlayScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { getToken } = useClerkAuth();

  const [phase, setPhase] = useState<Phase>("joining");
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [appActive, setAppActive] = useState(AppState.currentState !== "background");
  const [busy, setBusy] = useState<"cancel" | "ai" | null>(null);

  const searchStartRef = useRef(Date.now());
  /** Set once we leave this screen on purpose (match found, cancel, AI), so nothing re-joins. */
  const doneRef = useRef(false);
  const phaseRef = useRef<Phase>("joining");
  phaseRef.current = phase;

  const pulse = useSharedValue(1);
  const pulseStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulse.value }],
    opacity: 2 - pulse.value,
  }));
  useEffect(() => {
    pulse.value = withRepeat(
      withSequence(withTiming(1.35, { duration: 1100 }), withTiming(1, { duration: 0 })),
      -1,
    );
  }, []);

  const goToMatch = useCallback(
    (matchId: string) => {
      if (doneRef.current) return;
      doneRef.current = true;
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.replace({ pathname: "/(game)/match", params: { matchId } });
    },
    [router],
  );

  const startSearch = useCallback(async () => {
    if (doneRef.current) return;
    setPhase("joining");
    setError(null);
    try {
      const status = await joinQuickPlay();
      if (doneRef.current) return;
      if (status.status === "matched" && status.matchId) {
        goToMatch(status.matchId);
        return;
      }
      searchStartRef.current = status.queuedAt ? new Date(status.queuedAt).getTime() : Date.now();
      setElapsed(Math.max(0, Math.floor((Date.now() - searchStartRef.current) / 1000)));
      setPhase("searching");
    } catch (err) {
      if (doneRef.current) return;
      setError(errorMessage(err, "Couldn't start searching. Check your connection and try again."));
      setPhase("error");
    }
  }, [goToMatch]);

  const handleStatus = useCallback(
    (status: QuickPlayStatus) => {
      if (doneRef.current) return;
      if (status.status === "matched" && status.matchId) {
        // Safety net: only ever go to a game that is still being played, never
        // back to one that just finished.
        const matchId = status.matchId;
        getMatch(matchId)
          .then((data) => {
            if (data.match.status === "in_progress") goToMatch(matchId);
          })
          .catch(() => goToMatch(matchId));
      } else if (status.status === "idle" && phaseRef.current === "searching") {
        // The server lost our place (e.g. it restarted). Join again.
        void startSearch();
      }
    },
    [goToMatch, startSearch],
  );

  // Join on open; leave if the screen goes away without a match (e.g. back gesture).
  useEffect(() => {
    void startSearch();
    return () => {
      if (!doneRef.current) {
        doneRef.current = true;
        leaveQuickPlay().catch(() => {});
      }
    };
  }, []);

  // Searching only while the app is open: pause on background, resume on return.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      if (doneRef.current) return;
      if (next === "background") {
        setAppActive(false);
        setPhase("paused");
        leaveQuickPlay()
          .then((status) => {
            if (status.status === "matched" && status.matchId) goToMatch(status.matchId);
          })
          .catch(() => {});
      } else if (next === "active") {
        setAppActive(true);
        if (phaseRef.current === "paused") void startSearch();
      }
    });
    return () => sub.remove();
  }, [goToMatch, startSearch]);

  // Search timer.
  useEffect(() => {
    if (phase !== "searching") return;
    const id = setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - searchStartRef.current) / 1000)));
    }, 1000);
    return () => clearInterval(id);
  }, [phase]);

  // Status poll fallback.
  useEffect(() => {
    if (phase !== "searching") return;
    const id = setInterval(() => {
      getQuickPlayStatus().then(handleStatus).catch(() => {});
    }, STATUS_POLL_MS);
    return () => clearInterval(id);
  }, [phase, handleStatus]);

  // Real-time "match found" over a queue socket. Closing it (app backgrounded
  // or screen left) takes us out of the queue on the server.
  const handleStatusRef = useRef(handleStatus);
  handleStatusRef.current = handleStatus;
  useEffect(() => {
    if (!appActive) return;
    let mounted = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    async function connect() {
      const domain = process.env.EXPO_PUBLIC_DOMAIN ?? "";
      if (!domain) return; // polling covers it
      let token: string | null = null;
      try {
        token = await getToken();
      } catch {
        // the server rejects the socket; polling covers it
      }
      if (!mounted) return;
      ws = new WebSocket(`wss://${domain}/ws?queue=quick`, token ? [`bearer-${token}`] : undefined);
      ws.onmessage = (event) => {
        if (!mounted) return;
        try {
          const msg = JSON.parse(event.data as string) as { type: string; matchId?: string } & QuickPlayStatus;
          if (msg.type === "quick_match_found" && msg.matchId) {
            handleStatusRef.current({ status: "matched", matchId: msg.matchId });
          } else if (msg.type === "queue_status") {
            handleStatusRef.current(msg);
          }
        } catch {
          // ignore malformed frames
        }
      };
      ws.onclose = () => {
        ws = null;
        if (mounted && !doneRef.current) reconnectTimer = setTimeout(connect, 2500);
      };
      ws.onerror = () => {
        try {
          ws?.close();
        } catch {
          // onclose retries
        }
      };
    }

    void connect();
    return () => {
      mounted = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        try {
          ws.close();
        } catch {
          // already closed
        }
      }
    };
  }, [appActive]);

  const handleCancel = async () => {
    if (busy) return;
    Haptics.selectionAsync();
    setBusy("cancel");
    doneRef.current = true;
    try {
      const status = await leaveQuickPlay();
      if (status.status === "matched" && status.matchId) {
        // An opponent was found at the same moment and is waiting in the game.
        doneRef.current = false;
        goToMatch(status.matchId);
        return;
      }
    } catch {
      // The server also drops us when our socket closes.
    }
    router.back();
  };

  const handlePlayAi = async () => {
    if (busy) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setBusy("ai");
    doneRef.current = true;
    try {
      const status = await leaveQuickPlay();
      if (status.status === "matched" && status.matchId) {
        doneRef.current = false;
        goToMatch(status.matchId);
        return;
      }
      const created = await createMatch({ vsAi: true, botPersona: "random" });
      router.replace({ pathname: "/(game)/match", params: { matchId: created.match.id } });
    } catch (err) {
      // We already left the queue; show the error and let them search again.
      setBusy(null);
      doneRef.current = false;
      setError(errorMessage(err, "Couldn't start a game against the AI. Please try again."));
      setPhase("error");
    }
  };

  const topInset = Platform.OS === "web" ? 67 : insets.top;
  const bottomInset = Platform.OS === "web" ? 34 : insets.bottom;
  const showAiOffer = phase === "searching" && elapsed >= OFFER_AI_AFTER_S;

  return (
    <View style={styles.container}>
      <LinearGradient colors={Gradients.sanctum} style={StyleSheet.absoluteFill} />

      <View style={[styles.header, { paddingTop: topInset + 16 }]}>
        <View style={styles.headerSide} />
        <Text style={styles.headerTitle}>Quick Play</Text>
        <View style={styles.headerSide} />
      </View>

      <View style={styles.body}>
        <Animated.View entering={FadeInDown.delay(100).duration(600)} style={styles.radarWrap}>
          {phase === "searching" && <Animated.View style={[styles.radarRing, pulseStyle]} />}
          <View style={styles.radarCore}>
            {phase === "error" ? (
              <Ionicons name="cloud-offline-outline" size={44} color={Colors.accentRedSoft} />
            ) : (
              <MaterialCommunityIcons name="sword-cross" size={44} color={Colors.brand} />
            )}
          </View>
        </Animated.View>

        <Animated.View entering={FadeInDown.delay(200).duration(600)} style={styles.statusBlock}>
          {phase === "error" ? (
            <>
              <Text style={styles.statusTitle}>Search stopped</Text>
              <Text style={styles.statusSub}>{error}</Text>
            </>
          ) : phase === "paused" ? (
            <>
              <Text style={styles.statusTitle}>Search paused</Text>
              <Text style={styles.statusSub}>We only search while the app is open.</Text>
            </>
          ) : (
            <>
              <Text style={styles.statusTitle}>Finding an opponent…</Text>
              <Text style={styles.timer} testID="quick-play-timer">
                {phase === "joining" ? "0:00" : formatElapsed(elapsed)}
              </Text>
              <Text style={styles.statusSub}>1v1 against another player</Text>
            </>
          )}
        </Animated.View>

        {showAiOffer && (
          <Animated.View entering={FadeIn.duration(500)} style={styles.aiOffer}>
            <Text style={styles.aiOfferText}>No one's free right now.</Text>
            <Pressable
              onPress={handlePlayAi}
              disabled={!!busy}
              style={({ pressed }) => [styles.aiBtn, pressed && { opacity: 0.85 }]}
              testID="quick-play-ai-button"
            >
              {busy === "ai" ? (
                <ActivityIndicator color="#9B59B6" size="small" />
              ) : (
                <>
                  <MaterialCommunityIcons name="robot" size={20} color="#9B59B6" />
                  <Text style={styles.aiBtnText}>Play the AI instead</Text>
                </>
              )}
            </Pressable>
            <Text style={styles.aiOfferHint}>Your search stops and you play the AI Mage.</Text>
          </Animated.View>
        )}
      </View>

      <View style={[styles.footer, { paddingBottom: bottomInset + 16 }]}>
        {phase === "error" && (
          <Pressable
            onPress={() => void startSearch()}
            style={({ pressed }) => [styles.retryBtn, pressed && { opacity: 0.85 }]}
            testID="quick-play-retry-button"
          >
            <Ionicons name="refresh" size={18} color={Colors.bgDeep} />
            <Text style={styles.retryBtnText}>Try again</Text>
          </Pressable>
        )}
        <Pressable
          onPress={handleCancel}
          disabled={!!busy}
          style={({ pressed }) => [styles.cancelBtn, pressed && { opacity: 0.6 }]}
          testID="quick-play-cancel-button"
        >
          {busy === "cancel" ? (
            <ActivityIndicator size="small" color={Colors.textSecondary} />
          ) : (
            <Text style={styles.cancelBtnText}>Cancel</Text>
          )}
        </Pressable>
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
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  headerSide: {
    width: 40,
  },
  headerTitle: {
    fontSize: 18,
    fontFamily: "Cinzel_700Bold",
    color: Colors.textPrimary,
    letterSpacing: 2,
  },
  body: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    gap: 28,
  },
  radarWrap: {
    width: 160,
    height: 160,
    alignItems: "center",
    justifyContent: "center",
  },
  radarRing: {
    position: "absolute",
    width: 120,
    height: 120,
    borderRadius: 60,
    borderWidth: 2,
    borderColor: Colors.brand,
  },
  radarCore: {
    width: 110,
    height: 110,
    borderRadius: 55,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(200,155,60,0.12)",
    borderWidth: 1,
    borderColor: Colors.border,
  },
  statusBlock: {
    alignItems: "center",
    gap: 8,
  },
  statusTitle: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    color: Colors.textPrimary,
    textAlign: "center",
  },
  timer: {
    fontSize: 40,
    fontFamily: "Inter_700Bold",
    color: Colors.brand,
    fontVariant: ["tabular-nums"],
    letterSpacing: 2,
  },
  statusSub: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    color: Colors.textSecondary,
    textAlign: "center",
    lineHeight: 20,
  },
  aiOffer: {
    alignItems: "center",
    gap: 10,
    alignSelf: "stretch",
  },
  aiOfferText: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    color: Colors.textMuted,
  },
  aiBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    alignSelf: "stretch",
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(155,89,182,0.5)",
    backgroundColor: "rgba(155,89,182,0.12)",
  },
  aiBtnText: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
    color: "#C39BD3",
  },
  aiOfferHint: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: Colors.textMuted,
    textAlign: "center",
  },
  footer: {
    paddingHorizontal: 24,
    gap: 12,
  },
  retryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: Colors.brand,
    borderRadius: 14,
    paddingVertical: 16,
  },
  retryBtnText: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
    color: Colors.bgDeep,
  },
  cancelBtn: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 16,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: Colors.borderLight,
  },
  cancelBtnText: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
    color: Colors.textSecondary,
  },
});
