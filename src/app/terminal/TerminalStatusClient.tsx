"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

type CodeStatus = {
  status: "working" | "ready" | "question";
  model: string | null;
  contextUsedPercent: number | null;
  costUsd: number | null;
  message: string | null;
  updatedAt: string;
};

// Short WebAudio beep — no audio files, no buzzer hardware required.
function beep(frequency: number) {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = frequency;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
    osc.onended = () => ctx.close();
  } catch {
    // ignore — audio is a nice-to-have, not required
  }
}

const LABELS: Record<CodeStatus["status"], string> = {
  working: "TRABAJANDO…",
  ready: "LISTO",
  question: "TE NECESITA",
};

const COLORS: Record<CodeStatus["status"], string> = {
  working: "#94a3b8",
  ready: "#34d399",
  question: "#fbbf24",
};

// token comes from the server component wrapper (page.tsx), which reads it
// straight off disk via monitor-token.ts -- /api/hook now rejects
// unauthenticated requests (see that route's isAuthorized() check), same
// shared secret the physical device gets during pairing.
export default function TerminalStatusClient({ token }: { token: string }) {
  const [data, setData] = useState<CodeStatus | null>(null);
  const [connected, setConnected] = useState(false);
  const prevStatus = useRef<CodeStatus["status"] | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function poll() {
      try {
        const res = await fetch("/api/hook", {
          cache: "no-store",
          headers: { Authorization: `Bearer ${token}` },
        });
        const json: CodeStatus = await res.json();
        if (cancelled) return;
        setConnected(true);
        if (prevStatus.current && prevStatus.current !== json.status) {
          if (json.status === "ready") beep(880);
          if (json.status === "question") beep(440);
        }
        prevStatus.current = json.status;
        setData(json);
      } catch {
        if (!cancelled) setConnected(false);
      }
    }
    poll();
    const id = setInterval(poll, 1000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [token]);

  const status = data?.status ?? "working";
  const color = COLORS[status];

  return (
    <div className="flex min-h-screen flex-col items-center gap-8 bg-neutral-950 px-6 py-14 text-neutral-100">
      <header className="w-full max-w-xl text-center">
        <Link href="/" className="mb-4 inline-block text-xs text-neutral-500 hover:text-neutral-300">
          ← Buzzy
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Claude Code — estado en vivo</h1>
        <p className="mt-2 text-sm text-neutral-400">
          Deja esta pestaña abierta mientras trabajas en la terminal. Solo funciona en
          local (<code>npm run dev</code>) — ver instrucciones de hooks abajo.
        </p>
      </header>

      <div
        className="flex w-full max-w-md flex-col items-center gap-2 rounded-2xl border p-10 transition-colors"
        style={{ borderColor: color, boxShadow: `0 0 40px -12px ${color}` }}
      >
        <span className="font-mono text-xs uppercase tracking-widest text-neutral-500">
          {connected ? (data ? "conectado" : "esperando datos…") : "sin conexión — corre npm run dev"}
        </span>
        <span
          className="text-5xl font-bold tracking-tight transition-colors"
          style={{ color, fontFamily: "var(--font-terminal)" }}
        >
          {LABELS[status]}
        </span>
        {status === "question" && data?.message && (
          <span className="mt-2 text-center text-sm text-amber-200">{data.message}</span>
        )}
      </div>

      <div className="grid w-full max-w-md grid-cols-3 gap-3 text-center">
        <div className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-3">
          <div className="text-[10px] uppercase tracking-wide text-neutral-500">modelo</div>
          <div className="mt-1 truncate text-sm text-neutral-100">{data?.model ?? "—"}</div>
        </div>
        <div className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-3">
          <div className="text-[10px] uppercase tracking-wide text-neutral-500">contexto</div>
          <div className="mt-1 text-sm text-neutral-100">
            {data?.contextUsedPercent != null ? `${Math.round(data.contextUsedPercent)}%` : "—"}
          </div>
        </div>
        <div className="rounded-lg border border-neutral-800 bg-neutral-900/60 p-3">
          <div className="text-[10px] uppercase tracking-wide text-neutral-500">costo</div>
          <div className="mt-1 text-sm text-neutral-100">
            {data?.costUsd != null ? `$${data.costUsd.toFixed(3)}` : "—"}
          </div>
        </div>
      </div>

      <details className="w-full max-w-md rounded-lg border border-neutral-800 bg-neutral-900/40 p-4 text-xs text-neutral-400">
        <summary className="cursor-pointer text-neutral-300">
          Configurar los hooks de Claude Code (una sola vez)
        </summary>
        <p className="mt-2 leading-relaxed">
          Pide a Claude (en cualquier sesión de Claude Code) que ejecute la skill{" "}
          <code>update-config</code> para registrar el <code>statusLine</code> y los hooks{" "}
          <code>Stop</code>, <code>Notification</code> y <code>UserPromptSubmit</code> en{" "}
          <code>~/.claude/settings.json</code>, apuntando a{" "}
          <code>http://localhost:3000/api/hook</code>.
        </p>
      </details>
    </div>
  );
}
