"use client";

import { useEffect, useState } from "react";
import DeviceScreen, { type DeviceSkin } from "@/components/DeviceScreen";
import type { ClaudeAiUsage } from "@/lib/types";

const SKINS: DeviceSkin[] = ["lcd", "oled", "tft"];

function fakeUsage(fiveHour: number): ClaudeAiUsage {
  const reset = new Date(Date.now() + 58_000).toISOString();
  return {
    mode: "live",
    fiveHour: { utilization: fiveHour, resetsAt: reset },
    sevenDay: { utilization: Math.round(fiveHour * 0.6), resetsAt: null },
    sevenDaySonnet: null,
    sevenDayOpus: null,
  };
}

// Pure marketing eye-candy for the landing page: cycles through the three
// real screen skins with fabricated, ever-climbing numbers. No API calls.
export default function HeroPreview() {
  const [skinIndex, setSkinIndex] = useState(0);
  const [percent, setPercent] = useState(8);

  useEffect(() => {
    const id = setInterval(() => {
      setPercent((p) => (p >= 92 ? 8 : p + 4));
    }, 700);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const id = setInterval(
      () => setSkinIndex((i) => (i + 1) % SKINS.length),
      4200,
    );
    return () => clearInterval(id);
  }, []);

  return (
    <DeviceScreen
      skin={SKINS[skinIndex]}
      data={fakeUsage(percent)}
      connected
      loading={false}
    />
  );
}
