import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, type TextStyle } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Colors from "@/constants/colors";
import { CLOCK_WARN_SECONDS, formatClock } from "@/lib/turnClock";

interface Props {
  /** Local epoch ms when the holder's time runs out. */
  deadline: number;
  /** True when the time running is the viewer's own. */
  isMine: boolean;
  /** Seat color of the player whose time is running. */
  color: string;
  testID?: string;
}

/** Countdown shown in the match header for public matches (90 s per turn). */
export default function TurnClockPill({ deadline, isMine, color, testID }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [deadline]);

  const left = deadline - now;
  const warn = left <= CLOCK_WARN_SECONDS * 1000;
  const tint = warn ? Colors.accentRedSoft : isMine ? Colors.brand : color;

  return (
    <View
      style={[styles.pill, { borderColor: tint }, warn && styles.pillWarn]}
      accessibilityLabel={`${isMine ? "Your" : "Their"} time left ${formatClock(left)}`}
      testID={testID}
    >
      <Ionicons name="hourglass-outline" size={11} color={tint} />
      <Text style={[styles.text, { color: tint }]}>{formatClock(left)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 2,
    minWidth: 52,
    justifyContent: "center",
    backgroundColor: "rgba(10,10,26,0.7)",
  },
  pillWarn: {
    backgroundColor: "rgba(229,57,53,0.18)",
  },
  text: {
    fontSize: 12,
    fontFamily: "Inter_700Bold",
    fontVariant: ["tabular-nums"],
  },
});

/** Inline m:ss countdown to a local deadline, for notices. */
export function Countdown({ deadline, style }: { deadline: number; style?: TextStyle }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  return <Text style={style}>{formatClock(deadline - now)}</Text>;
}
