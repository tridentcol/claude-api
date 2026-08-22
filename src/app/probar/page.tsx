"use client";

import Link from "next/link";
import { useState } from "react";
import DeviceScreen, { type DeviceSkin } from "@/components/DeviceScreen";
import type { SessionUsage } from "@/lib/types";

const API_KEY_STORAGE_KEY = "claude-monitor:api-key";

// Ephemeral by design: sessionStorage clears when the tab closes, and the
// key is only ever sent to our own /api/session route, never stored there.
// Guarded for SSR (sessionStorage doesn't exist on the server) and for
// private-mode browsers that throw on access.
function readStoredApiKey(): string {
  if (typeof window === "undefined") return "";
  try {
    return sessionStorage.getItem(API_KEY_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export default function ProbarPage() {
  const [skin, setSkin] = useState<DeviceSkin>("lcd");
  const [message, setMessage] = useState("");
  const [apiKey, setApiKey] = useState(readStoredApiKey);
  const [showKey, setShowKey] = useState(false);
  const [data, setData] = useState<SessionUsage | null>(null);
  const [sessionTokens, setSessionTokens] = useState(0);
  const [turn, setTurn] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<{ role: "user" | "claude"; text: string }[]>(
    [],
  );

  function updateApiKey(value: string) {
    setApiKey(value);
    try {
      if (value) sessionStorage.setItem(API_KEY_STORAGE_KEY, value);
      else sessionStorage.removeItem(API_KEY_STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  async function send(forceMock = false) {
    setLoading(true);
    setError(null);
    const outgoing = message.trim() || "Responde solo con 'ok'.";
    try {
      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: outgoing,
          turn,
          mock: forceMock,
          apiKey: apiKey || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.message ?? "Error llamando a la API de Claude");
        return;
      }
      const usage: SessionUsage = json;
      setData(usage);
      setSessionTokens(
        (prev) =>
          prev +
          usage.usage.inputTokens +
          usage.usage.outputTokens +
          usage.usage.cacheCreationInputTokens +
          usage.usage.cacheReadInputTokens,
      );
      setTurn((t) => t + 1);
      setLog((prev) => [
        ...prev,
        { role: "user", text: outgoing },
        { role: "claude", text: usage.reply },
      ]);
      setMessage("");
    } catch {
      setError("No se pudo contactar /api/session");
    } finally {
      setLoading(false);
    }
  }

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
          Pruébalo con tu propia API key
        </h1>
        <p className="mt-2 text-sm text-neutral-400">
          Nada que instalar ni desplegar: pega tu Anthropic API key, mándale
          un mensaje a Claude, y mira el % de tu rate limit consumido en
          tiempo real, tal como se vería en el dispositivo físico.
        </p>
      </header>

      <div className="w-full max-w-md space-y-2">
        <label className="block text-xs font-medium text-neutral-400">
          Tu Anthropic API key (opcional — sin ella, corre en modo demo)
        </label>
        <div className="flex gap-2">
          <input
            type={showKey ? "text" : "password"}
            value={apiKey}
            onChange={(e) => updateApiKey(e.target.value)}
            placeholder="sk-ant-..."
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
        <p className="text-[11px] text-neutral-600">
          Se usa solo en tu navegador para esta prueba (guardada en
          sessionStorage, se borra al cerrar la pestaña) y viaja únicamente a
          nuestro propio endpoint — nunca se guarda en el servidor. Consigue
          una en{" "}
          <a
            href="https://platform.claude.com/settings/keys"
            target="_blank"
            rel="noreferrer"
            className="underline hover:text-neutral-400"
          >
            platform.claude.com/settings/keys
          </a>
          .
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

      <DeviceScreen
        skin={skin}
        data={data}
        sessionTokens={sessionTokens}
        connected={data !== null}
        loading={loading}
      />

      {data?.mode === "mock" && (
        <p className="max-w-md text-center text-xs text-amber-400">
          {data.note ??
            "Modo demo: los números son simulados. Pega tu API key arriba para conectar con la API real de Claude."}
        </p>
      )}
      {error && (
        <p className="max-w-md text-center text-xs text-red-400">{error}</p>
      )}

      <div className="w-full max-w-md space-y-3">
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Escribe un mensaje para Claude (o deja vacío para un ping corto)…"
          rows={3}
          className="w-full resize-none rounded-lg border border-neutral-800 bg-neutral-900 p-3 text-sm outline-none focus:border-cyan-500"
        />
        <div className="flex gap-2">
          <button
            onClick={() => send(false)}
            disabled={loading}
            className="flex-1 rounded-lg bg-cyan-400 py-2 text-sm font-medium text-black transition hover:bg-cyan-300 disabled:opacity-50"
          >
            {loading ? "Enviando…" : "Enviar a Claude"}
          </button>
          <button
            onClick={() => send(true)}
            disabled={loading}
            className="rounded-lg border border-neutral-700 px-4 py-2 text-sm text-neutral-300 transition hover:border-neutral-500 disabled:opacity-50"
            title="Genera datos simulados sin llamar a la API"
          >
            Simular
          </button>
        </div>
      </div>

      {log.length > 0 && (
        <div className="w-full max-w-md space-y-2 rounded-lg border border-neutral-800 bg-neutral-900/60 p-3 text-sm">
          {log
            .slice()
            .reverse()
            .slice(0, 6)
            .map((entry, i) => (
              <div
                key={i}
                className={
                  entry.role === "user" ? "text-neutral-300" : "text-cyan-300"
                }
              >
                <span className="text-neutral-500">
                  {entry.role === "user" ? "tú » " : "claude » "}
                </span>
                {entry.text}
              </div>
            ))}
        </div>
      )}

      <footer className="max-w-md text-center text-xs text-neutral-600">
        Cada envío hace una llamada real a{" "}
        <code>client.messages.create</code> y lee los headers{" "}
        <code>anthropic-ratelimit-*</code> de la respuesta. El dispositivo
        físico (firmware en <code>/firmware</code>) sondea{" "}
        <code>/api/session</code> por WiFi y dibuja lo mismo en una pantalla
        LCD, OLED o TFT real.
      </footer>
    </div>
  );
}
