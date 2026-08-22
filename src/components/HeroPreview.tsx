"use client";

import { useEffect, useState } from "react";
import DeviceScreen, { type DeviceSkin } from "@/components/DeviceScreen";
import type { SessionUsage } from "@/lib/types";

const SKINS: DeviceSkin[] = ["lcd", "oled", "tft"];

function fakeUsage(percent: number): SessionUsage {
  const reset = new Date(Date.now() + 58_000).toISOString();
  return {
    mode: "live",
    model: "claude-opus-5",
    reply: "",
    requestId: null,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
    },
    rateLimits: {
      requests: {
        limit: 1000,
        remaining: 1000 - percent * 3,
        reset,
        percentUsed: Math.min(100, Math.round(percent * 0.6)),
      },
      tokens: {
        limit: 2_000_000,
        remaining: 2_000_000,
        reset,
        percentUsed: percent,
      },
      inputTokens: {
        limit: 2_000_000,
        remaining: 2_000_000,
        reset: null,
        percentUsed: percent,
      },
      outputTokens: {
        limit: 400_000,
        remaining: 400_000,
        reset: null,
        percentUsed: percent,
      },
    },
    retryAfterSeconds: null,
  };
}

// Pure marketing eye-candy for the landing page: cycles through the three
// real screen skins with fabricated, ever-climbing numbers. No API calls.
export default function HeroPreview() {
  const [skinIndex, setSkinIndex] = useState(0);
  const [percent, setPercent] = useState(8);
  const [tokens, setTokens] = useState(1240);

  useEffect(() => {
    const id = setInterval(() => {
      setPercent((p) => (p >= 92 ? 8 : p + 4));
      setTokens((t) => t + 340);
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
      sessionTokens={tokens}
      connected
      loading={false}
    />
  );
}
