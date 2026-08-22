"use client";

import { useEffect, useState } from "react";

// Same visual chrome as DeviceScreen's "lcd" skin, reused here so the two
// products (claude.ai monitor / Claude Code monitor) read as one family —
// just cycling through terminal-status frames instead of usage percentages.
const FRAMES = [
  { row0: "claude-api", row1: "Bash        47%" },
  { row0: "claude-api", row1: "LISTO       47%" },
  { row0: "claude-api", row1: "TE NECESITA" },
];

export default function TerminalDevicePreview() {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setFrame((f) => (f + 1) % FRAMES.length), 2200);
    return () => clearInterval(id);
  }, []);

  const f = FRAMES[frame];
  const row0 = `${f.row0}${" ".repeat(15)}`.slice(0, 15) + "*";
  const row1 = `${f.row1}${" ".repeat(16)}`.slice(0, 16);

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
      <span className="text-xs text-neutral-500">Vista real · LCD 16×2</span>
    </div>
  );
}
