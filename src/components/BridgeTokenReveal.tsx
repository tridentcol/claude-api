"use client";

import { useState } from "react";
import { findLocalBridge } from "@/lib/whoami";

type State =
  | { step: "idle" }
  | { step: "loading" }
  | { step: "found"; token: string; ip: string; port: number }
  | { step: "not-found" };

export default function BridgeTokenReveal() {
  const [state, setState] = useState<State>({ step: "idle" });
  const [copied, setCopied] = useState(false);

  async function reveal() {
    setState({ step: "loading" });
    const bridge = await findLocalBridge();
    if (bridge?.token) {
      setState({ step: "found", token: bridge.token, ip: bridge.ip, port: bridge.port });
    } else {
      setState({ step: "not-found" });
    }
  }

  async function copy(token: string) {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API can be unavailable (e.g. non-secure context) -- the
      // token is still selectable as plain text either way.
    }
  }

  if (state.step === "idle" || state.step === "loading") {
    return (
      <button
        type="button"
        onClick={reveal}
        disabled={state.step === "loading"}
        className="mt-1 rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-300 hover:border-neutral-500 hover:text-neutral-100 disabled:opacity-50"
      >
        {state.step === "loading" ? "Buscando..." : "Mostrar contraseña del panel"}
      </button>
    );
  }

  if (state.step === "not-found") {
    return (
      <p className="mt-1">
        No encontré un bridge activo en esta Mac. Corre esto en Terminal, en la Mac que tiene el
        bridge corriendo: <code>cat ~/.claude/claude-code-monitor-token</code>
      </p>
    );
  }

  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <code className="rounded bg-neutral-950 px-2 py-1 text-neutral-200 select-all">{state.token}</code>
      <button
        type="button"
        onClick={() => copy(state.token)}
        className="rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-300 hover:border-neutral-500 hover:text-neutral-100"
      >
        {copied ? "Copiado" : "Copiar"}
      </button>
    </div>
  );
}
