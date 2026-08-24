"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { ESPLoader, Transport } from "esptool-js";
import {
  ImprovError,
  applyResetSequence,
  encodeGetCurrentStateCommand,
  encodeGetWifiNetworksCommand,
  encodeWifiSettingsCommand,
  listenForImprov,
  reopenPort,
  writeToPort,
} from "@/lib/improv";
import { RESET_ATTEMPTS } from "@/lib/reset-attempts";
import { findLocalBridge } from "@/lib/whoami";

const MANIFEST_URL = "/firmware/claude-code-monitor-lcd.manifest.json";
const RESET_LISTEN_TIMEOUT_MS = 3000;
const RESET_SETTLE_MS = 350;
const WIFI_CONNECT_TIMEOUT_MS = 20000;

interface ManifestPart {
  path: string;
  offset: number;
}

interface Manifest {
  builds: { parts: ManifestPart[] }[];
}

type FlashPhase =
  | { step: "idle" }
  | { step: "erase-choice" }
  | { step: "flashing"; percent: number; label: string }
  | { step: "resetting"; attempt: number; maxAttempts: number }
  | { step: "wifi-form"; error?: string }
  | { step: "wifi-connecting" }
  | { step: "auto-configuring" }
  | { step: "success"; deviceUrl: string | null; bridgeUrl: string | null }
  | { step: "error"; message: string; canRetryResetOnly?: boolean };

interface Session {
  esploader: ESPLoader;
  device: SerialPort;
}

interface ScannedNetwork {
  ssid: string;
  secure: boolean;
}

// Same defaults the firmware itself falls back to (see draw() /
// ClaudeCodeMonitorLCD.ino) -- shown pre-filled so accepting them as-is is a
// no-op, not a special "skip" path.
interface ScreenLabels {
  watchProject: string;
  workingLabel: string;
  readyLabel: string;
  compactingLabel: string;
  endedLabel: string;
  questionFallbackLabel: string;
  idleLabel: string;
  toolBashLabel: string;
  toolReadLabel: string;
  toolWriteLabel: string;
  toolEditLabel: string;
  toolAskLabel: string;
  workingMelody: string;
  readyMelody: string;
  questionMelody: string;
  buzzerVolume: string;
  screenTokensEnabled: boolean;
  screenNetworkEnabled: boolean;
}

const DEFAULT_LABELS: ScreenLabels = {
  watchProject: "",
  workingLabel: "TRABAJANDO",
  readyLabel: "LISTO",
  compactingLabel: "COMPACTANDO...",
  endedLabel: "SESION TERMINADA",
  questionFallbackLabel: "TE NECESITA",
  idleLabel: "SIN SESION",
  toolBashLabel: "BASH",
  toolReadLabel: "LEYENDO",
  toolWriteLabel: "ESCRIBIENDO",
  toolEditLabel: "EDITANDO",
  toolAskLabel: "PREGUNTA",
  // "freq:ms" pairs, comma-separated, freq 0 = silence -- see the
  // firmware's playMelody() comment. Kept in sync with its compiled
  // defaults (workingMelody/readyMelody/questionMelody) by hand.
  workingMelody: "880:40",
  readyMelody: "659:90,0:30,880:90,0:30,1319:250",
  questionMelody: "880:80,0:50,659:80,0:50,880:80,0:50,659:80",
  // No physical volume knob on this board -- the firmware scales the
  // buzzer's PWM duty cycle instead. See playMelody()'s comment.
  buzzerVolume: "80",
  // Off by default -- opt-in extra screens that rotate with the main one.
  screenTokensEnabled: false,
  screenNetworkEnabled: false,
};

// Curated options for MelodyField's <select> below -- picking one just
// writes its .value into the same ScreenLabels field a raw "freq:ms" string
// would (see workingMelody etc. above), so the firmware needs no separate
// concept of "preset vs custom". "Personalizado..." reveals the raw text
// input for anyone who wants full control instead of picking from here.
const MELODY_PRESETS: Record<"working" | "ready" | "question", { label: string; value: string }[]> = {
  working: [
    { label: "Corto", value: "880:40" },
    { label: "Doble corto", value: "880:30,0:20,880:30" },
    { label: "Grave", value: "440:40" },
    { label: "Silencio", value: "0:1" },
  ],
  ready: [
    { label: "Carrillón", value: "659:90,0:30,880:90,0:30,1319:250" },
    { label: "Doble beep", value: "880:80,0:60,880:120" },
    { label: "Descendente", value: "1319:100,0:20,880:100,0:20,659:200" },
    { label: "Simple", value: "880:150" },
  ],
  question: [
    { label: "Alerta", value: "880:80,0:50,659:80,0:50,880:80,0:50,659:80" },
    { label: "Triple beep", value: "1047:100,0:80,1047:100,0:80,1047:200" },
    { label: "Sirena", value: "659:150,0:30,880:150,0:30,659:150,0:30,880:150" },
    { label: "Urgente", value: "1047:50,0:30,1047:50,0:30,1047:50,0:30,1047:50,0:30,1047:150" },
  ],
};

// Plays a "freq:ms,freq:ms,..." melody string right in the browser via a
// square-wave oscillator -- the same waveform shape the buzzer's PWM
// produces, so this is a reasonably accurate preview of what the physical
// device will actually sound like, without needing it connected.
function playMelodyPreview(melody: string) {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const gain = ctx.createGain();
    gain.gain.value = 0.12;
    gain.connect(ctx.destination);
    let t = ctx.currentTime;
    for (const token of melody.split(",")) {
      const [freqStr, durStr] = token.split(":");
      const freq = Number(freqStr);
      const dur = Number(durStr) / 1000;
      if (!Number.isFinite(freq) || !Number.isFinite(dur) || dur <= 0) continue;
      if (freq > 0) {
        const osc = ctx.createOscillator();
        osc.type = "square";
        osc.frequency.value = freq;
        osc.connect(gain);
        osc.start(t);
        osc.stop(t + dur);
      }
      t += dur;
    }
    const totalMs = (t - ctx.currentTime) * 1000 + 200;
    setTimeout(() => ctx.close(), totalMs);
  } catch {
    // ignore -- preview is a nice-to-have, never block the actual config
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Belt-and-suspenders alongside the raw-SerialPort rewrite below (see
// src/lib/improv.ts): a step here could in principle still hang instead of
// rejecting, which would otherwise stall the whole reset-retry loop on one
// attempt forever. Every awaited step in the loop is wrapped in this so a
// hang anywhere just fails that attempt and moves on to the next one.
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return "Ocurrió un error inesperado durante el flasheo.";
}

// ImprovWiFiLibrary.cpp already implements the scan (getAvailableWifiNetworks(),
// backed by WiFi.scanNetworks()) -- it just needed asking. Answers with one
// rpcResponse frame per network, then a final frame with empty values as
// the end-of-scan marker. Best-effort and short-timeout: an empty result
// just means the manual "Nombre de la red" field is the only option, same
// as before this existed.
async function scanNetworks(device: SerialPort): Promise<ScannedNetwork[]> {
  const found: ScannedNetwork[] = [];
  const seen = new Set<string>();
  try {
    console.log("[flash] scanning for WiFi networks...");
    await writeToPort(device, encodeGetWifiNetworksCommand());
    // getAvailableWifiNetworks() calls the blocking WiFi.scanNetworks()
    // before sending anything back -- a full channel scan commonly takes
    // several seconds on its own, on top of however long the reset/reopen
    // cycle already took, so this needs real margin.
    await listenForImprov(device, 10000, (frame) => {
      if (frame.type !== "rpcResponse") return false;
      const ssid = frame.values[0];
      if (!ssid) return true; // end-of-scan marker
      if (!seen.has(ssid)) {
        seen.add(ssid);
        found.push({ ssid, secure: frame.values[2] === "YES" });
      }
      return false; // keep listening -- more networks may follow
    });
  } catch (err) {
    console.log("[flash] network scan failed:", err);
  }
  console.log(`[flash] scan found ${found.length} network(s):`, found.map((n) => n.ssid));
  return found;
}

// Best-effort: finds this Mac's local bridge, then POSTs whatever it found
// together with the screen labels to the device's own /save endpoint over
// the LAN -- the same form the onboard /setup page submits, so the labels
// save even when no local bridge is running to auto-detect. `no-cors` means
// we can't read the response, so a resolved fetch is treated as "sent", not
// as a confirmed save; the manual "Visitar dispositivo" link stays
// available as a fallback either way.
async function finishDeviceConfig(
  deviceUrl: string,
  labels: ScreenLabels,
): Promise<{ bridgeUrl: string | null }> {
  const found = await findLocalBridge();
  const bridgeUrl = found ? `http://${found.ip}:${found.port}` : null;

  const params = new URLSearchParams();
  if (bridgeUrl) params.set("bridge", bridgeUrl);
  // Required for every poll once found -- the bridge now rejects
  // unauthenticated GET/POST /api/hook (see monitor-token.ts /
  // bridge-server.js's AUTH_TOKEN). No bridge found means no token either,
  // which is fine: the device just won't have anything to poll yet.
  if (found?.token) params.set("token", found.token);
  params.set("project", labels.watchProject);
  params.set("workLbl", labels.workingLabel);
  params.set("readyLbl", labels.readyLabel);
  params.set("compLbl", labels.compactingLabel);
  params.set("endLbl", labels.endedLabel);
  params.set("qLbl", labels.questionFallbackLabel);
  params.set("idleLbl", labels.idleLabel);
  params.set("workMel", labels.workingMelody);
  params.set("readyMel", labels.readyMelody);
  params.set("qMel", labels.questionMelody);
  params.set("volume", labels.buzzerVolume);
  params.set("toolBash", labels.toolBashLabel);
  params.set("toolRead", labels.toolReadLabel);
  params.set("toolWrite", labels.toolWriteLabel);
  params.set("toolEdit", labels.toolEditLabel);
  params.set("toolAsk", labels.toolAskLabel);
  // Checkboxes, not text fields -- the device's hasArg()-based check means
  // presence (any value) is "checked", so these are only set at all when
  // true, matching how an unchecked HTML checkbox is simply absent from a
  // real form POST (see ClaudeCodeMonitorLCD.ino's checkboxField comment).
  if (labels.screenTokensEnabled) params.set("screenTokens", "1");
  if (labels.screenNetworkEnabled) params.set("screenNetwork", "1");

  try {
    const saveUrl = deviceUrl.replace(/\/setup\/?$/, "/save");
    console.log("[flash] POSTing config to", saveUrl, "body:", params.toString());
    await fetch(saveUrl, {
      method: "POST",
      mode: "no-cors",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });
    console.log("[flash] config POST fetch resolved (no-cors: can't see status/body)");
  } catch (err) {
    console.log("[flash] config POST threw:", err);
  }
  return { bridgeUrl };
}

function describeImprovError(code: number): string {
  switch (code) {
    case ImprovError.UNABLE_TO_CONNECT:
      return "El dispositivo no pudo conectarse a esa red — revisa el nombre y la contraseña.";
    case ImprovError.NOT_AUTHORIZED:
      return "El dispositivo no está autorizado para recibir credenciales ahora.";
    default:
      return "El dispositivo reportó un error al intentar conectarse.";
  }
}

// Browser-only feature checks. Assumes support/secure during SSR and the
// first client paint (matches this product's target audience -- Chrome/Edge
// desktop over HTTPS) so there's no flash of the fallback copy for the
// common case; useSyncExternalStore corrects it post-hydration without the
// setState-in-effect cascading-render footgun (no subscription needed since
// neither value changes during the component's lifetime).
const noopSubscribe = () => () => {};

function useSerialSupported(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => "serial" in navigator,
    () => true,
  );
}

function useSecureContext(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => window.isSecureContext,
    () => true,
  );
}

export default function ConnectDeviceButton() {
  const supported = useSerialSupported();
  const secure = useSecureContext();
  const [phase, setPhase] = useState<FlashPhase>({ step: "idle" });
  const [ssid, setSsid] = useState("");
  const [password, setPassword] = useState("");
  const sessionRef = useRef<Session | null>(null);
  // Captured on the pre-flash screen, applied once WiFi connects (see
  // submitWifi) -- a ref, not state, since nothing needs to re-render off it
  // in between.
  const labelsRef = useRef<ScreenLabels>(DEFAULT_LABELS);
  // Populated by scanNetworks() right before the wifi-form phase renders --
  // a ref rather than state for the same reason as labelsRef, and because
  // it's written just before the setPhase() that makes WifiFormStep render
  // for the first time, so the value is already current by then.
  const networksRef = useRef<ScannedNetwork[]>([]);

  function closeAndReset() {
    sessionRef.current = null;
    labelsRef.current = DEFAULT_LABELS;
    networksRef.current = [];
    setSsid("");
    setPassword("");
    setPhase({ step: "idle" });
  }

  async function handleInstallClick() {
    let port: SerialPort;
    try {
      port = await navigator.serial.requestPort();
    } catch {
      return; // user cancelled the browser's port picker
    }
    const esploader = new ESPLoader({
      transport: new Transport(port, false),
      baudrate: 115200,
      terminal: {
        clean: () => {},
        write: () => {},
        writeLine: (line: string) => console.log("[flash]", line),
      },
    });
    sessionRef.current = { esploader, device: port };
    setPhase({ step: "erase-choice" });
  }

  async function startFlashing(eraseAll: boolean) {
    const session = sessionRef.current;
    if (!session) return;
    const { esploader } = session;
    try {
      setPhase({ step: "flashing", percent: 0, label: "Conectando..." });
      await esploader.main();

      const manifest: Manifest = await fetch(MANIFEST_URL).then((r) => r.json());
      const manifestParts = manifest.builds[0].parts;
      const fileArray = await Promise.all(
        manifestParts.map(async (part) => {
          const buffer = await fetch(part.path).then((r) => r.arrayBuffer());
          return { data: new Uint8Array(buffer), address: part.offset };
        }),
      );
      // written/total from esptool-js are COMPRESSED bytes for the file
      // currently being written -- comparing them straight against raw file
      // sizes undercounts (compressed is much smaller), and weighting every
      // file equally overcounts the three tiny parts (~3% of real bytes,
      // ~2% of real time) against the ~1.15MB app image. Blend the two: use
      // written/total as a dimensionless 0..1 fraction *within* the current
      // file, then apply that fraction to the file's own share of the raw
      // byte total -- proportional to what's actually being transferred.
      const rawSizes = fileArray.map((f) => f.data.length);
      const totalRawBytes = rawSizes.reduce((sum, n) => sum + n, 0);
      const rawBytesBeforeFile = rawSizes.map((_, i) => rawSizes.slice(0, i).reduce((sum, n) => sum + n, 0));

      setPhase({ step: "flashing", percent: 0, label: "Escribiendo firmware..." });
      await esploader.writeFlash({
        fileArray,
        flashMode: "dio",
        flashFreq: "80m",
        flashSize: "keep",
        eraseAll,
        compress: true,
        reportProgress: (fileIndex, written, total) => {
          const fileFraction = total > 0 ? written / total : 0;
          const doneRawEquivalent = rawBytesBeforeFile[fileIndex] + fileFraction * rawSizes[fileIndex];
          const percent =
            totalRawBytes > 0 ? Math.min(100, Math.round((doneRawEquivalent / totalRawBytes) * 100)) : 0;
          setPhase({ step: "flashing", percent, label: "Escribiendo firmware..." });
        },
      });

      // esploader's own Transport (used internally for the SLIP-framed
      // flashing protocol) keeps a persistent reader locked on
      // device.readable for its whole lifetime, released only via its own
      // disconnect() -- confirmed live: our raw device.close() otherwise
      // fails with "Cannot cancel a locked stream" on the very first
      // post-flash attempt, every time. This is the ORIGINAL, properly
      // connect()-ed transport (not a wrapper skipping that setup, which is
      // what hung before) so its disconnect() should behave normally; still
      // timed out and best-effort in case it doesn't.
      try {
        await withTimeout(esploader.transport.disconnect(), 5000, "post-flash disconnect");
      } catch (err) {
        console.log("[flash] post-flash disconnect issue (continuing):", err);
      }

      await reconnectAfterFlash(session);
    } catch (err) {
      setPhase({ step: "error", message: describeError(err) });
    }
  }

  async function reconnectAfterFlash(session: Session) {
    const { device } = session;
    for (let i = 0; i < RESET_ATTEMPTS.length; i++) {
      setPhase({ step: "resetting", attempt: i + 1, maxAttempts: RESET_ATTEMPTS.length });
      try {
        // Port starts closed on the first attempt (esploader's transport
        // was disconnected right after flashing) and open on every attempt
        // after (left that way at the end of a prior iteration) --
        // reopenPort() handles both by checking readable/writable first.
        // setSignals() requires the port to already be open, so this has
        // to run before applyResetSequence(), not after.
        await withTimeout(reopenPort(device, 115200), 4000, "reopen");
        await withTimeout(applyResetSequence(device, RESET_ATTEMPTS[i]), 4000, "reset");
        await sleep(RESET_SETTLE_MS);

        let alive = false;
        await withTimeout(writeToPort(device, encodeGetCurrentStateCommand()), 3000, "write");
        await listenForImprov(device, RESET_LISTEN_TIMEOUT_MS, (frame) => {
          console.log("[flash] got improv frame", frame);
          if (frame.type === "state" || frame.type === "error") {
            alive = true;
            return true;
          }
          return false;
        });
        console.log(`[flash] attempt ${i + 1} (${RESET_ATTEMPTS[i]}) alive=${alive}`);
        if (alive) {
          networksRef.current = await scanNetworks(device);
          setPhase({ step: "wifi-form" });
          return;
        }
      } catch (err) {
        console.log(`[flash] attempt ${i + 1} threw:`, err);
      }
    }
    setPhase({
      step: "error",
      canRetryResetOnly: true,
      message:
        "El dispositivo quedó flasheado, pero no respondió tras varios intentos de reinicio automático. Prueba presionando el botón EN/RST de la placa, o reintenta.",
    });
  }

  async function submitWifi(e: React.FormEvent) {
    e.preventDefault();
    const session = sessionRef.current;
    if (!session) return;
    const { device } = session;
    setPhase({ step: "wifi-connecting" });
    try {
      let gotResponse = false;
      let errorMessage: string | null = null;
      let deviceUrl: string | null = null;
      await writeToPort(device, encodeWifiSettingsCommand(ssid, password));
      await listenForImprov(device, WIFI_CONNECT_TIMEOUT_MS, (frame) => {
        if (frame.type === "error" && frame.error !== ImprovError.NONE) {
          gotResponse = true;
          errorMessage = describeImprovError(frame.error);
          return true;
        }
        if (frame.type === "rpcResponse") {
          gotResponse = true;
          deviceUrl = frame.values[0] ?? null;
          return true;
        }
        return false;
      });
      if (!gotResponse) {
        setPhase({ step: "wifi-form", error: "No hubo respuesta del dispositivo. Intenta de nuevo." });
      } else if (errorMessage) {
        setPhase({ step: "wifi-form", error: errorMessage });
      } else {
        setPhase({ step: "auto-configuring" });
        const { bridgeUrl } = deviceUrl
          ? await finishDeviceConfig(deviceUrl, labelsRef.current)
          : { bridgeUrl: null };
        setPhase({ step: "success", deviceUrl, bridgeUrl });
      }
    } catch {
      setPhase({ step: "wifi-form", error: "Se perdió la conexión con el dispositivo. Intenta de nuevo." });
    }
  }

  if (!supported) {
    return <span className="block text-sm text-neutral-400">Requiere Chrome o Edge en una computadora.</span>;
  }
  if (!secure) {
    return (
      <span className="block text-sm text-neutral-400">Requiere HTTPS — ábrelo desde el sitio publicado.</span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={handleInstallClick}
        className="inline-flex items-center rounded-md bg-cyan-400 px-8 py-3.5 text-[15px] font-medium text-[#07090c] transition-colors hover:bg-cyan-300"
      >
        Instalar
      </button>

      {phase.step !== "idle" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4">
          <div className="max-h-[85vh] w-full max-w-sm overflow-y-auto rounded-lg border border-neutral-800 bg-neutral-950 p-6 text-neutral-100 shadow-xl">
            {phase.step === "erase-choice" && (
              <EraseChoiceStep
                onCancel={closeAndReset}
                onContinue={(eraseAll, labels) => {
                  labelsRef.current = labels;
                  startFlashing(eraseAll);
                }}
              />
            )}
            {phase.step === "flashing" && <FlashingStep percent={phase.percent} label={phase.label} />}
            {phase.step === "resetting" && (
              <ResettingStep attempt={phase.attempt} maxAttempts={phase.maxAttempts} />
            )}
            {phase.step === "wifi-form" && (
              <WifiFormStep
                ssid={ssid}
                password={password}
                error={phase.error}
                networks={networksRef.current}
                onSsidChange={setSsid}
                onPasswordChange={setPassword}
                onSubmit={submitWifi}
                onCancel={closeAndReset}
              />
            )}
            {phase.step === "wifi-connecting" && <WifiConnectingStep />}
            {phase.step === "auto-configuring" && <AutoConfiguringStep />}
            {phase.step === "success" && (
              <SuccessStep deviceUrl={phase.deviceUrl} bridgeUrl={phase.bridgeUrl} onClose={closeAndReset} />
            )}
            {phase.step === "error" && (
              <ErrorStep
                message={phase.message}
                canRetryResetOnly={phase.canRetryResetOnly}
                onRetryReset={() => sessionRef.current && reconnectAfterFlash(sessionRef.current)}
                onClose={closeAndReset}
              />
            )}
          </div>
        </div>
      )}
    </>
  );
}

function LabelInput({
  label,
  value,
  onChange,
  maxLength = 16,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
}) {
  return (
    <div className="space-y-1">
      <label className="block text-xs text-neutral-400">{label}</label>
      <input
        type="text"
        maxLength={maxLength}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm outline-none focus:border-cyan-400"
      />
    </div>
  );
}

// A preset dropdown + "▶" preview button for one sound, with the raw
// "freq:ms" editor only shown once "Personalizado..." is picked -- keeps
// the common case (pick one, done) from ever showing the encoding format.
function MelodyField({
  stateKey,
  label,
  value,
  onChange,
}: {
  stateKey: "working" | "ready" | "question";
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const presets = MELODY_PRESETS[stateKey];
  const isPreset = presets.some((p) => p.value === value);
  const [showCustom, setShowCustom] = useState(!isPreset);

  return (
    <div className="space-y-1">
      <label className="block text-xs text-neutral-400">{label}</label>
      <div className="flex gap-2">
        <select
          value={showCustom ? "custom" : value}
          onChange={(e) => {
            if (e.target.value === "custom") {
              setShowCustom(true);
            } else {
              setShowCustom(false);
              onChange(e.target.value);
            }
          }}
          className="flex-1 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm outline-none focus:border-cyan-400"
        >
          {presets.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
          <option value="custom">Personalizado…</option>
        </select>
        <button
          type="button"
          onClick={() => playMelodyPreview(value)}
          title="Escuchar"
          className="rounded-md border border-neutral-700 px-3 text-sm text-neutral-300 transition hover:border-cyan-400 hover:text-cyan-300"
        >
          ▶
        </button>
      </div>
      {showCustom && (
        <input
          type="text"
          maxLength={127}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="659:90,0:30,880:90"
          className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm outline-none focus:border-cyan-400"
        />
      )}
    </div>
  );
}

function EraseChoiceStep({
  onCancel,
  onContinue,
}: {
  onCancel: () => void;
  onContinue: (eraseAll: boolean, labels: ScreenLabels) => void;
}) {
  const [erase, setErase] = useState(false);
  const [labels, setLabels] = useState<ScreenLabels>(DEFAULT_LABELS);

  function setLabel<K extends keyof ScreenLabels>(key: K, value: ScreenLabels[K]) {
    setLabels((prev) => ({ ...prev, [key]: value }));
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onContinue(erase, labels);
      }}
      className="space-y-4"
    >
      <h2 className="text-lg font-semibold">Antes de instalar</h2>
      <label className="flex items-start gap-2 text-sm text-neutral-300">
        <input
          type="checkbox"
          checked={erase}
          onChange={(e) => setErase(e.target.checked)}
          className="mt-1"
        />
        Borrar el dispositivo antes de instalar (se pierden el WiFi y el Bridge URL guardados)
      </label>

      <div className="space-y-3 border-t border-neutral-800 pt-4">
        <p className="text-sm text-neutral-400">
          Solo si vas a correr varias sesiones de Claude Code a la vez en ese Mac — deja vacío para mostrar
          la más reciente, como siempre.
        </p>
        <LabelInput
          label="Proyecto a monitorear (opcional)"
          value={labels.watchProject}
          onChange={(v) => setLabel("watchProject", v)}
          maxLength={63}
        />
      </div>

      <div className="space-y-3 border-t border-neutral-800 pt-4">
        <p className="text-sm text-neutral-400">
          Qué muestra la fila de abajo del LCD en cada estado — déjalo así si prefieres lo de siempre (máx.
          16 caracteres). Se guarda apenas conecte al WiFi, sin pasos extra.
        </p>
        <LabelInput label="Trabajando (sin herramienta activa)" value={labels.workingLabel} onChange={(v) => setLabel("workingLabel", v)} />
        <LabelInput label="Listo" value={labels.readyLabel} onChange={(v) => setLabel("readyLabel", v)} />
        <LabelInput label="Compactando" value={labels.compactingLabel} onChange={(v) => setLabel("compactingLabel", v)} />
        <LabelInput label="Sesión terminada" value={labels.endedLabel} onChange={(v) => setLabel("endedLabel", v)} />
        <LabelInput
          label="Esperando tu respuesta (sin detalle)"
          value={labels.questionFallbackLabel}
          onChange={(v) => setLabel("questionFallbackLabel", v)}
        />
        <LabelInput
          label="Sin sesión (solo si filtras por proyecto)"
          value={labels.idleLabel}
          onChange={(v) => setLabel("idleLabel", v)}
        />
      </div>

      <div className="space-y-3 border-t border-neutral-800 pt-4">
        <p className="text-sm text-neutral-400">
          Sonidos — elige uno y dale a ▶ para escucharlo, o &quot;Personalizado…&quot; para escribir el
          tuyo (notas &quot;frecuencia:milisegundos&quot; separadas por coma).
        </p>
        <MelodyField
          stateKey="working"
          label="Trabajando"
          value={labels.workingMelody}
          onChange={(v) => setLabel("workingMelody", v)}
        />
        <MelodyField
          stateKey="ready"
          label="Listo"
          value={labels.readyMelody}
          onChange={(v) => setLabel("readyMelody", v)}
        />
        <MelodyField
          stateKey="question"
          label="Esperando tu respuesta"
          value={labels.questionMelody}
          onChange={(v) => setLabel("questionMelody", v)}
        />
        <div className="space-y-1">
          <label className="block text-xs text-neutral-400">
            Volumen (0-100 — no hay potenciómetro, esto escala el PWM)
          </label>
          <input
            type="number"
            min={0}
            max={100}
            value={labels.buzzerVolume}
            onChange={(e) => setLabel("buzzerVolume", e.target.value)}
            className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm outline-none focus:border-cyan-400"
          />
        </div>
        <div className="space-y-2">
          <p className="text-xs text-neutral-400">
            Pantallas adicionales — rotan cada 4s junto con la principal mientras hay una sesión
            trabajando o lista:
          </p>
          <label className="flex items-center gap-2 text-sm text-neutral-200">
            <input
              type="checkbox"
              checked={labels.screenTokensEnabled}
              onChange={(e) => setLabel("screenTokensEnabled", e.target.checked)}
              className="h-4 w-4"
            />
            Tokens y modelo
          </label>
          <label className="flex items-center gap-2 text-sm text-neutral-200">
            <input
              type="checkbox"
              checked={labels.screenNetworkEnabled}
              onChange={(e) => setLabel("screenNetworkEnabled", e.target.checked)}
              className="h-4 w-4"
            />
            Red e IP
          </label>
        </div>
      </div>

      <div className="space-y-3 border-t border-neutral-800 pt-4">
        <p className="text-sm text-neutral-400">Nombre de herramientas comunes mientras trabaja:</p>
        <LabelInput label="Bash" value={labels.toolBashLabel} onChange={(v) => setLabel("toolBashLabel", v)} />
        <LabelInput label="Read" value={labels.toolReadLabel} onChange={(v) => setLabel("toolReadLabel", v)} />
        <LabelInput label="Write" value={labels.toolWriteLabel} onChange={(v) => setLabel("toolWriteLabel", v)} />
        <LabelInput label="Edit" value={labels.toolEditLabel} onChange={(v) => setLabel("toolEditLabel", v)} />
        <LabelInput
          label="AskUserQuestion"
          value={labels.toolAskLabel}
          onChange={(v) => setLabel("toolAskLabel", v)}
        />
      </div>

      <div className="flex justify-end gap-3 pt-2 text-sm">
        <button type="button" onClick={onCancel} className="text-neutral-400 hover:text-neutral-200">
          Cancelar
        </button>
        <button
          type="submit"
          className="rounded-md bg-cyan-400 px-4 py-2 font-medium text-[#07090c] hover:bg-cyan-300"
        >
          Instalar
        </button>
      </div>
    </form>
  );
}

function FlashingStep({ percent, label }: { percent: number; label: string }) {
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">{label}</h2>
      <div className="h-2 w-full overflow-hidden rounded-full bg-neutral-800">
        <div className="h-full bg-cyan-400 transition-all" style={{ width: `${percent}%` }} />
      </div>
      <p className="text-sm text-neutral-400">{percent}% — no cierres esta pestaña.</p>
    </div>
  );
}

function ResettingStep({ attempt, maxAttempts }: { attempt: number; maxAttempts: number }) {
  return (
    <div className="space-y-3">
      <h2 className="text-lg font-semibold">Reiniciando el dispositivo…</h2>
      <p className="text-sm text-neutral-400">
        Intento {attempt}/{maxAttempts} — no hace falta que hagas nada.
      </p>
    </div>
  );
}

function WifiFormStep({
  ssid,
  password,
  error,
  networks,
  onSsidChange,
  onPasswordChange,
  onSubmit,
  onCancel,
}: {
  ssid: string;
  password: string;
  error?: string;
  networks: ScannedNetwork[];
  onSsidChange: (v: string) => void;
  onPasswordChange: (v: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
}) {
  const OTHER = "__other__";
  const matchesScanned = networks.some((n) => n.ssid === ssid);

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <h2 className="text-lg font-semibold">Configura el WiFi</h2>
      {error && <p className="text-sm text-red-400">{error}</p>}
      {networks.length > 0 && (
        <div className="space-y-2">
          <label className="block text-xs text-neutral-400">Red detectada</label>
          <select
            value={matchesScanned ? ssid : OTHER}
            onChange={(e) => onSsidChange(e.target.value === OTHER ? "" : e.target.value)}
            className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm outline-none focus:border-cyan-400"
          >
            {networks.map((n) => (
              <option key={n.ssid} value={n.ssid}>
                {n.ssid} {n.secure ? "🔒" : ""}
              </option>
            ))}
            <option value={OTHER}>Otra red (escribir abajo)</option>
          </select>
        </div>
      )}
      <div className="space-y-2">
        <label className="block text-xs text-neutral-400">Nombre de la red</label>
        <input
          type="text"
          required
          value={ssid}
          onChange={(e) => onSsidChange(e.target.value)}
          className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm outline-none focus:border-cyan-400"
        />
      </div>
      <div className="space-y-2">
        <label className="block text-xs text-neutral-400">Contraseña</label>
        <input
          type="password"
          value={password}
          onChange={(e) => onPasswordChange(e.target.value)}
          className="w-full rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm outline-none focus:border-cyan-400"
        />
      </div>
      <div className="flex justify-end gap-3 pt-2 text-sm">
        <button type="button" onClick={onCancel} className="text-neutral-400 hover:text-neutral-200">
          Cancelar
        </button>
        <button type="submit" className="rounded-md bg-cyan-400 px-4 py-2 font-medium text-[#07090c] hover:bg-cyan-300">
          Conectar
        </button>
      </div>
    </form>
  );
}

function WifiConnectingStep() {
  return (
    <div className="space-y-3">
      <h2 className="text-lg font-semibold">Conectando a la red…</h2>
      <p className="text-sm text-neutral-400">Puede tardar unos segundos.</p>
    </div>
  );
}

function AutoConfiguringStep() {
  return (
    <div className="space-y-3">
      <h2 className="text-lg font-semibold">Buscando el puente de datos…</h2>
      <p className="text-sm text-neutral-400">
        Revisando si el plugin o `npm run dev` ya están corriendo en esta Mac, para configurar el Bridge URL
        solo. Si Chrome te pide permiso para acceder a la red local, acéptalo — puede tardar unos segundos.
      </p>
    </div>
  );
}

function SuccessStep({
  deviceUrl,
  bridgeUrl,
  onClose,
}: {
  deviceUrl: string | null;
  bridgeUrl: string | null;
  onClose: () => void;
}) {
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold text-cyan-300">¡Dispositivo conectado!</h2>
      {bridgeUrl ? (
        <p className="text-sm text-neutral-300">
          Bridge URL configurado automáticamente en <span className="text-cyan-300">{bridgeUrl}</span>. Ya
          debería estar mostrando tu sesión de Claude Code.
        </p>
      ) : (
        <p className="text-sm text-neutral-300">
          No encontré el plugin ni `npm run dev` corriendo en esta Mac para configurar el Bridge URL solo —
          termina el setup manualmente en la página del dispositivo.
        </p>
      )}
      {deviceUrl && (
        <a
          href={deviceUrl}
          target="_blank"
          rel="noreferrer"
          className="block rounded-md bg-cyan-400 px-4 py-2 text-center font-medium text-[#07090c] hover:bg-cyan-300"
        >
          {bridgeUrl ? "Ver dispositivo" : "Visitar dispositivo"}
        </a>
      )}
      <button type="button" onClick={onClose} className="w-full text-center text-sm text-neutral-400 hover:text-neutral-200">
        Cerrar
      </button>
    </div>
  );
}

function ErrorStep({
  message,
  canRetryResetOnly,
  onRetryReset,
  onClose,
}: {
  message: string;
  canRetryResetOnly?: boolean;
  onRetryReset: () => void;
  onClose: () => void;
}) {
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold text-red-400">Algo falló</h2>
      <p className="text-sm text-neutral-300">{message}</p>
      <div className="flex justify-end gap-3 pt-2 text-sm">
        <button type="button" onClick={onClose} className="text-neutral-400 hover:text-neutral-200">
          Cerrar
        </button>
        {canRetryResetOnly && (
          <button
            type="button"
            onClick={onRetryReset}
            className="rounded-md bg-cyan-400 px-4 py-2 font-medium text-[#07090c] hover:bg-cyan-300"
          >
            Reintentar
          </button>
        )}
      </div>
    </div>
  );
}
