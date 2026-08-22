"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import DeviceScreen, { type DeviceSkin } from "@/components/DeviceScreen";
import type { ClaudeAiUsage } from "@/lib/types";

const SESSION_KEY_STORAGE = "claude-monitor:session-key";
const ORG_ID_STORAGE = "claude-monitor:org-id";

// Ephemeral by design: sessionStorage clears when the tab closes, and both
// values are only ever sent to our own /api/session route (which proxies
// them to claude.ai for a single request), never stored there.
function readStored(key: string): string {
  if (typeof window === "undefined") return "";
  try {
    return sessionStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export default function ProbarPage() {
  const [skin, setSkin] = useState<DeviceSkin>("lcd");
  const [sessionKey, setSessionKey] = useState(() => readStored(SESSION_KEY_STORAGE));
  const [orgId, setOrgId] = useState(() => readStored(ORG_ID_STORAGE));
  const [showKey, setShowKey] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [data, setData] = useState<ClaudeAiUsage | null>(null);
  const [turn, setTurn] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  function updateStored(key: string, setter: (v: string) => void, value: string) {
    setter(value);
    try {
      if (value) sessionStorage.setItem(key, value);
      else sessionStorage.removeItem(key);
    } catch {
      // ignore
    }
  }

  async function refresh(forceMock = false) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          turn,
          mock: forceMock,
          sessionKey: sessionKey || undefined,
          orgId: orgId || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? "Error consultando claude.ai");
        return;
      }
      setData(json as ClaudeAiUsage);
      setTurn((t) => t + 1);
    } catch {
      setError("No se pudo contactar /api/session");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (autoRefresh && sessionKey && orgId) {
      timerRef.current = setInterval(() => refresh(false), 30000);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRefresh, sessionKey, orgId]);

  return (
    <div className="flex min-h-screen flex-col items-center gap-10 bg-neutral-950 px-6 py-14 text-neutral-100">
      <header className="w-full max-w-xl text-center">
        <Link
          href="/"
          className="mb-4 inline-block text-xs text-neutral-500 hover:text-neutral-300"
        >
          ← Claude Session Monitor
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">
          Mira el consumo de tu propia cuenta claude.ai
        </h1>
        <p className="mt-2 text-sm text-neutral-400">
          Nada que instalar ni desplegar: pega dos valores de tu navegador y
          ve el % de tus ventanas de 5 horas / 7 días en tiempo real, tal
          como se vería en el dispositivo físico.
        </p>
      </header>

      <div className="w-full max-w-md rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 text-xs leading-relaxed text-amber-200">
        <p className="font-semibold text-amber-300">⚠ Esto no es una API oficial de Anthropic.</p>
        <p className="mt-1">
          Usa un endpoint interno de claude.ai sin documentar (el mismo que su
          web usa para mostrar tu límite). Puede cambiar o dejar de funcionar
          sin aviso. Tu <code>sessionKey</code> equivale a estar logueado
          como tú — no la compartas con nadie más que este formulario, y
          asume que se puede romper en cualquier momento.
        </p>
      </div>

      <div className="w-full max-w-md space-y-4 rounded-lg border border-neutral-800 bg-neutral-900/60 p-4">
        <div>
          <p className="text-xs font-medium text-neutral-300">Cómo conseguir estos dos valores</p>
          <ol className="mt-2 list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-neutral-500">
            <li>
              Abre <a href="https://claude.ai" target="_blank" rel="noreferrer" className="underline hover:text-neutral-300">claude.ai</a> en este navegador, con tu sesión iniciada.
            </li>
            <li>Abre DevTools (⌘⌥I en Mac, F12 en Windows) → pestaña Application (Chrome) o Storage (Firefox) → Cookies → https://claude.ai.</li>
            <li>Copia el valor de la cookie <code>sessionKey</code> (empieza con <code>sk-ant-sid...</code>) al primer campo.</li>
            <li>Copia el valor de la cookie <code>lastActiveOrg</code> al segundo campo (Org ID).</li>
          </ol>
        </div>

        <div className="space-y-1">
          <label className="block text-xs font-medium text-neutral-400">
            sessionKey
          </label>
          <div className="flex gap-2">
            <input
              type={showKey ? "text" : "password"}
              value={sessionKey}
              onChange={(e) => updateStored(SESSION_KEY_STORAGE, setSessionKey, e.target.value)}
              placeholder="sk-ant-sid..."
              autoComplete="off"
              className="flex-1 rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-2 font-mono text-sm outline-none focus:border-cyan-500"
            />
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              className="rounded-lg border border-neutral-800 px-3 text-xs text-neutral-400 hover:border-neutral-600"
            >
              {showKey ? "ocultar" : "ver"}
            </button>
          </div>
        </div>

        <div className="space-y-1">
          <label className="block text-xs font-medium text-neutral-400">Org ID</label>
          <input
            type="text"
            value={orgId}
            onChange={(e) => updateStored(ORG_ID_STORAGE, setOrgId, e.target.value)}
            placeholder="00000000-0000-0000-0000-000000000000"
            autoComplete="off"
            className="w-full rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-2 font-mono text-sm outline-none focus:border-cyan-500"
          />
        </div>

        <p className="text-[11px] text-neutral-600">
          Ambos valores solo viven en sessionStorage de este navegador (se
          borran al cerrar la pestaña) y viajan únicamente a nuestro propio
          endpoint para reenviarse a claude.ai — nunca se guardan en el
          servidor.
        </p>
      </div>

      <div className="flex items-center gap-2 rounded-full bg-neutral-900 p-1 text-sm">
        {(
          [
            ["lcd", "LCD 16×2"],
            ["oled", "OLED 128×64"],
            ["tft", "TFT color"],
          ] as [DeviceSkin, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            onClick={() => setSkin(value)}
            className={`rounded-full px-4 py-1.5 transition ${
              skin === value
                ? "bg-cyan-400 text-black"
                : "text-neutral-400 hover:text-neutral-200"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <DeviceScreen skin={skin} data={data} connected={data !== null} loading={loading} />

      {data?.mode === "mock" && (
        <p className="max-w-md text-center text-xs text-amber-400">
          {data.note ??
            "Modo demo: los números son simulados. Pega tu sessionKey y Org ID arriba para conectar con tu consumo real."}
        </p>
      )}
      {error && <p className="max-w-md text-center text-xs text-red-400">{error}</p>}

      <div className="flex w-full max-w-md flex-col items-center gap-3">
        <div className="flex gap-2">
          <button
            onClick={() => refresh(false)}
            disabled={loading}
            className="rounded-lg bg-cyan-400 px-6 py-2 text-sm font-medium text-black transition hover:bg-cyan-300 disabled:opacity-50"
          >
            {loading ? "Consultando…" : "Ver mi consumo"}
          </button>
          <button
            onClick={() => refresh(true)}
            disabled={loading}
            className="rounded-lg border border-neutral-700 px-4 py-2 text-sm text-neutral-300 transition hover:border-neutral-500 disabled:opacity-50"
            title="Genera datos simulados sin llamar a claude.ai"
          >
            Simular
          </button>
        </div>
        <label className="flex items-center gap-2 text-xs text-neutral-500">
          <input
            type="checkbox"
            checked={autoRefresh}
            onChange={(e) => setAutoRefresh(e.target.checked)}
            className="accent-cyan-400"
          />
          Auto-actualizar cada 30s
        </label>
      </div>

      <footer className="max-w-md text-center text-xs text-neutral-600">
        Cada consulta llama a <code>GET claude.ai/api/organizations/&#123;orgId&#125;/usage</code>{" "}
        (endpoint interno, no documentado) a través de nuestro propio proxy.
        El dispositivo físico (firmware en <code>/firmware</code>) sondea{" "}
        <code>/api/session</code> por WiFi y dibuja lo mismo en una pantalla
        LCD, OLED o TFT real.
      </footer>
    </div>
  );
}
