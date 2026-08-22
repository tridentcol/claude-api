"use client";

import { useEffect, useState } from "react";
import type { SessionUsage } from "@/lib/types";

export type DeviceSkin = "oled" | "tft" | "lcd";

type Props = {
  skin: DeviceSkin;
  data: SessionUsage | null;
  sessionTokens: number;
  connected: boolean;
  loading: boolean;
};

function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

function formatCountdown(resetIso: string | null | undefined): string {
  if (!resetIso) return "--:--";
  const diff = Math.max(0, Math.round((new Date(resetIso).getTime() - Date.now()) / 1000));
  const mm = String(Math.floor(diff / 60)).padStart(2, "0");
  const ss = String(diff % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function useCountdown(resetIso: string | null | undefined): string {
  const [label, setLabel] = useState(() => formatCountdown(resetIso));

  useEffect(() => {
    const id = setInterval(() => {
      setLabel(formatCountdown(resetIso));
    }, 1000);
    return () => clearInterval(id);
  }, [resetIso]);

  return label;
}

function shortModel(model: string): string {
  if (model.includes("opus")) return "OPUS 5";
  if (model.includes("sonnet")) return "SONNET 5";
  if (model.includes("haiku")) return "HAIKU 4.5";
  if (model.includes("fable")) return "FABLE 5";
  return model.toUpperCase();
}

export default function DeviceScreen({
  skin,
  data,
  sessionTokens,
  connected,
  loading,
}: Props) {
  const percent = data?.rateLimits.tokens.percentUsed ?? 0;
  const reqPercent = data?.rateLimits.requests.percentUsed ?? 0;
  const countdown = useCountdown(data?.rateLimits.tokens.reset);
  const model = data ? shortModel(data.model) : "----";

  if (skin === "oled") {
    return (
      <div className="inline-flex flex-col items-center gap-3">
        <div className="relative rounded-[18px] bg-neutral-800 p-4 shadow-[0_0_0_2px_#000,0_20px_40px_-10px_rgba(0,0,0,0.6)]">
          <div className="flex justify-between px-1 pb-2">
            <span className="h-1.5 w-1.5 rounded-full bg-neutral-600" />
            <span className="h-1.5 w-1.5 rounded-full bg-neutral-600" />
          </div>
          <div
            className="scanline relative overflow-hidden bg-black"
            style={{
              width: 384,
              height: 192,
              boxShadow: "inset 0 0 12px rgba(0,0,0,0.9)",
            }}
          >
            <div
              className="pixelated absolute inset-0 flex flex-col justify-between p-3 text-cyan-300"
              style={{ fontFamily: "var(--font-pixel)" }}
            >
              <div className="flex items-center justify-between text-[10px] oled-glow">
                <span>CLAUDE·{model}</span>
                <span
                  className={
                    connected
                      ? "text-cyan-300 oled-glow"
                      : "text-cyan-700"
                  }
                >
                  {connected ? (loading ? "SYNC" : "●") : "○"}
                </span>
              </div>

              <div className="flex flex-col gap-1">
                <div className="text-[9px] text-cyan-500">SESSION TOKENS</div>
                <div className="text-[22px] leading-none oled-glow">
                  {formatNumber(sessionTokens)}
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[9px] text-cyan-500">
                  <span>RATE LIMIT USED</span>
                  <span className="oled-glow">{percent}%</span>
                </div>
                <div className="h-3 w-full border border-cyan-700 p-[1.5px]">
                  <div
                    className="h-full bg-cyan-300 oled-glow"
                    style={{ width: `${percent}%` }}
                  />
                </div>
              </div>

              <div className="flex items-center justify-between text-[8px] text-cyan-500">
                <span>REQ {reqPercent}%</span>
                <span>RESET {countdown}</span>
              </div>
            </div>
          </div>
        </div>
        <span className="text-xs text-neutral-500">
          Emulación · SSD1306 128×64 I²C
        </span>
      </div>
    );
  }

  if (skin === "lcd") {
    // Mirrors firmware/lcd1602-esp32c3 exactly: row 0 is "TOK <tokens><status>",
    // row 1 is a 10-cell analog bar (5 fill levels per cell, like the real
    // HD44780 custom-character bar) + a right-justified percent field.
    const statusChar = !data ? "?" : data.mode === "mock" ? "D" : "*";
    let tok = String(sessionTokens);
    if (tok.length > 10) tok = tok.slice(0, 10);
    tok = tok.padEnd(10, " ");
    const row0 = `TOK ${tok}${statusChar}`;

    const subUnits = Math.round((50 * percent) / 100);
    const levels = [" ", "▎", "▌", "▊", "▉", "█"];
    let bar = "";
    for (let i = 0; i < 10; i++) {
      const cellUnits = Math.max(0, Math.min(5, subUnits - i * 5));
      bar += levels[cellUnits];
    }
    const pct = `${String(percent).padStart(3, " ")}%`;
    const row1 = `[${bar}]${pct}`;

    return (
      <div className="inline-flex flex-col items-center gap-3">
        <div className="rounded-xl bg-neutral-900 p-4 shadow-[0_0_0_2px_#000,0_20px_40px_-10px_rgba(0,0,0,0.6)]">
          <div
            className="relative overflow-hidden rounded-sm px-3 py-3"
            style={{
              width: 336,
              background: "linear-gradient(180deg,#a6d15a,#8fc24a)",
              boxShadow: "inset 0 2px 6px rgba(0,0,0,0.35)",
            }}
          >
            <div
              className="pointer-events-none absolute inset-0 opacity-[0.15]"
              style={{
                backgroundImage:
                  "repeating-linear-gradient(90deg, #14290a 0, #14290a 1px, transparent 1px, transparent 19.5px)",
              }}
            />
            <pre
              className="relative m-0 whitespace-pre text-[19px] leading-[1.7] tracking-[0.12em]"
              style={{
                fontFamily: "var(--font-geist-mono)",
                color: "#14290a",
                textShadow: "0 1px 0 rgba(255,255,255,0.15)",
              }}
            >
              {row0}
              {"\n"}
              {row1}
            </pre>
          </div>
        </div>
        <span className="text-xs text-neutral-500">
          Emulación · LCD 16×2 HD44780 I²C
        </span>
      </div>
    );
  }

  const barColor =
    percent < 60 ? "#34d399" : percent < 85 ? "#fbbf24" : "#f87171";

  return (
    <div className="inline-flex flex-col items-center gap-3">
      <div className="relative rounded-[28px] bg-neutral-900 p-3 shadow-[0_0_0_2px_#111,0_25px_50px_-12px_rgba(0,0,0,0.7)]">
        <div
          className="relative overflow-hidden rounded-[20px] bg-[#0b1120] p-5"
          style={{ width: 300, height: 300 }}
        >
          <div className="flex items-center justify-between">
            <span className="font-mono text-[11px] tracking-widest text-slate-400">
              CLAUDE SESSION
            </span>
            <span
              className={`h-2 w-2 rounded-full ${
                connected
                  ? loading
                    ? "animate-pulse bg-amber-400"
                    : "bg-emerald-400"
                  : "bg-slate-600"
              }`}
            />
          </div>

          <div className="mt-2 font-mono text-[11px] text-slate-500">
            {model}
          </div>

          <div className="mt-8 text-center">
            <div className="font-mono text-5xl font-semibold text-white">
              {formatNumber(sessionTokens)}
            </div>
            <div className="mt-1 font-mono text-[11px] tracking-wide text-slate-400">
              tokens esta sesión
            </div>
          </div>

          <div className="mt-9">
            <div className="mb-1 flex justify-between font-mono text-[11px] text-slate-400">
              <span>rate limit</span>
              <span style={{ color: barColor }}>{percent}%</span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{ width: `${percent}%`, background: barColor }}
              />
            </div>
          </div>

          <div className="mt-4 flex justify-between font-mono text-[10px] text-slate-500">
            <span>reqs {reqPercent}%</span>
            <span>reset {countdown}</span>
          </div>
        </div>
      </div>
      <span className="text-xs text-neutral-500">
        Emulación · TFT SPI 1.3&quot; 240×240 (ST7789)
      </span>
    </div>
  );
}
