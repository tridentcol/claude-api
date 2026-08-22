"use client";

import Link from "next/link";
import Script from "next/script";
import { useEffect, useRef } from "react";

const MANIFEST_URL = "/firmware/claude-code-monitor-lcd.manifest.json";

// esp-web-tools' <esp-web-install-button> supports a slot="activate" for a
// fully custom trigger button (confirmed from its source: a <slot
// name="activate"> wraps a default <button>, and a click anywhere inside
// that slot — including slotted content — triggers the connect flow) plus
// slot="unsupported" / slot="not-allowed" for on-brand fallback copy
// instead of the library's defaults. Built via a raw HTML string so the
// browser upgrades the custom element on insert; the content here is 100%
// static, authored by us.
const INSTALL_BUTTON_HTML = `
  <esp-web-install-button manifest="${MANIFEST_URL}">
    <button slot="activate" class="claude-monitor-connect-btn">
      <span class="claude-monitor-connect-btn-dot"></span>
      Conectar mi Claude Code Monitor
    </button>
    <span slot="unsupported" class="claude-monitor-connect-fallback">
      Tu navegador no soporta esto — abre esta página en <strong>Chrome</strong> o
      <strong> Edge</strong> de escritorio (no Safari, no celular).
    </span>
    <span slot="not-allowed" class="claude-monitor-connect-fallback">
      Esta función necesita HTTPS — ábrela desde el sitio publicado.
    </span>
  </esp-web-install-button>
`;

const STEPS = [
  {
    n: "01",
    title: "Conecta por USB",
    body: "Cable directo a tu computadora, sin hub de por medio. Cualquier ESP32 clásico de 30 pines sirve.",
  },
  {
    n: "02",
    title: "Dale a Conectar",
    body: "Elige el puerto en el diálogo del navegador. El firmware se instala solo, sin Arduino IDE ni librerías.",
  },
  {
    n: "03",
    title: "Configura desde tu celular",
    body: "El dispositivo abre su propia red WiFi. Eliges tu red real y listo — empieza a mostrar tu sesión de Claude Code.",
  },
];

export default function FlashPage() {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    if (containerRef.current.querySelector("esp-web-install-button")) return;
    containerRef.current.innerHTML = INSTALL_BUTTON_HTML;
  }, []);

  return (
    <div className="relative flex min-h-screen flex-col items-center overflow-x-clip bg-[#07090c] px-6 py-16 text-neutral-100">
      <style>{`
        .claude-monitor-connect-btn {
          position: relative;
          display: inline-flex;
          align-items: center;
          gap: 10px;
          padding: 16px 32px;
          font-family: var(--font-geist-sans, sans-serif);
          font-size: 15px;
          font-weight: 600;
          color: #07090c;
          background: #22d3ee;
          border: none;
          border-radius: 10px;
          cursor: pointer;
          box-shadow: 0 0 0 1px rgba(34,211,238,0.4), 0 0 40px -8px rgba(34,211,238,0.7);
          transition: transform 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
        }
        .claude-monitor-connect-btn:hover {
          background: #67e8f9;
          transform: translateY(-1px);
          box-shadow: 0 0 0 1px rgba(34,211,238,0.6), 0 0 56px -6px rgba(34,211,238,0.9);
        }
        .claude-monitor-connect-btn:active { transform: translateY(0); }
        .claude-monitor-connect-btn-dot {
          width: 8px;
          height: 8px;
          border-radius: 9999px;
          background: #07090c;
          animation: claude-monitor-pulse 1.6s ease-in-out infinite;
        }
        @keyframes claude-monitor-pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.25; }
        }
        .claude-monitor-connect-fallback {
          display: block;
          max-width: 22rem;
          text-align: center;
          font-size: 13px;
          line-height: 1.6;
          color: #fcd34d;
        }
      `}</style>

      <Script
        type="module"
        src="https://unpkg.com/esp-web-tools@10/dist/web/install-button.js?module"
        strategy="afterInteractive"
      />

      <div
        className="pointer-events-none fixed inset-0 z-0 opacity-[0.35]"
        style={{
          background:
            "radial-gradient(60rem 30rem at 15% -10%, rgba(34,211,238,0.14), transparent), radial-gradient(50rem 25rem at 110% 10%, rgba(163,209,90,0.10), transparent)",
        }}
      />

      <nav className="relative z-10 mb-10 flex w-full max-w-3xl items-center justify-between">
        <Link
          href="/"
          className="text-lg tracking-wider text-cyan-300"
          style={{ fontFamily: "var(--font-pixel)", fontSize: "11px" }}
        >
          CLAUDE_MONITOR
        </Link>
        <Link href="/terminal" className="text-xs text-neutral-500 hover:text-neutral-300">
          Ver estado en vivo →
        </Link>
      </nav>

      <header className="relative z-10 w-full max-w-xl text-center">
        <span className="inline-block rounded-full border border-neutral-800 px-3 py-1 font-mono text-[11px] tracking-wide text-neutral-400">
          {"// conecta tu dispositivo"}
        </span>
        <h1
          className="mt-6 text-5xl leading-[0.95] text-neutral-50 sm:text-6xl"
          style={{ fontFamily: "var(--font-terminal)" }}
        >
          Conecta tu Claude Code Monitor
        </h1>
        <p className="mt-5 max-w-md text-balance mx-auto text-sm leading-relaxed text-neutral-400">
          Un clic desde este navegador y tu dispositivo queda listo — nada que instalar en tu
          computadora, nada que compilar.
        </p>
      </header>

      <section className="relative z-10 mt-14 flex w-full max-w-md flex-col items-center gap-6 rounded-2xl border border-cyan-500/20 bg-cyan-500/[0.03] p-10">
        <div ref={containerRef} className="flex justify-center" />
        <p className="text-center text-[11px] text-neutral-500">
          Te va a pedir elegir el puerto de tu dispositivo — es el único paso manual.
        </p>
      </section>

      <section className="relative z-10 mt-16 grid w-full max-w-3xl grid-cols-1 gap-8 sm:grid-cols-3">
        {STEPS.map((s) => (
          <div key={s.n}>
            <div className="text-3xl text-cyan-500/60" style={{ fontFamily: "var(--font-terminal)" }}>
              {s.n}
            </div>
            <h3 className="mt-2 text-base font-semibold text-neutral-100">{s.title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-neutral-400">{s.body}</p>
          </div>
        ))}
      </section>

      <section className="relative z-10 mt-16 w-full max-w-md">
        <p className="mb-3 text-center text-[11px] uppercase tracking-widest text-neutral-600">
          Después de configurarlo
        </p>
        <div className="rounded-xl border border-neutral-800 bg-neutral-950/60 p-5 text-center text-sm leading-relaxed text-neutral-400">
          Instala el{" "}
          <a
            href="https://github.com/tridentcol/claude-api/tree/main/claude-code-monitor-plugin"
            target="_blank"
            rel="noreferrer"
            className="text-cyan-300 underline decoration-cyan-700 underline-offset-4 hover:text-cyan-200"
          >
            plugin de Claude Code
          </a>{" "}
          en tu Mac para que el puente de datos arranque solo — dos comandos, sin tocar ningún
          archivo de configuración a mano.
        </div>
      </section>

      <details className="relative z-10 mt-10 w-full max-w-md text-xs text-neutral-500">
        <summary className="cursor-pointer text-center text-neutral-400 hover:text-neutral-200">
          Detalles técnicos y solución de problemas
        </summary>
        <div className="mt-4 space-y-4 rounded-lg border border-neutral-800 bg-neutral-900/40 p-5 leading-relaxed">
          <div>
            <p className="font-semibold text-neutral-300">Requisitos</p>
            <p className="mt-1">
              Chrome o Edge de escritorio (Web Serial no existe en Safari ni en móvil). Un ESP32
              clásico de 30 pines + LCD 16×2 con backpack I²C + buzzer activo — ver el{" "}
              <a
                href="https://github.com/tridentcol/claude-api/blob/main/firmware/README.md"
                target="_blank"
                rel="noreferrer"
                className="underline hover:text-neutral-300"
              >
                bill of materials completo
              </a>
              .
            </p>
          </div>
          <div>
            <p className="font-semibold text-neutral-300">Si la verificación falla a mitad de camino</p>
            <p className="mt-1">
              Mantén presionado el botón <strong>BOOT</strong> de la placa hasta que la barra de
              progreso empiece a avanzar — común en varios clones de ESP32, no indica ningún daño.
            </p>
          </div>
          <div>
            <p className="font-semibold text-neutral-300">Wiring</p>
            <p className="mt-1">
              LCD: SDA→GPIO21, SCL→GPIO22, VCC→5V, GND→GND. Buzzer: +→GPIO13, −→GND.
            </p>
          </div>
          <div>
            <p className="font-semibold text-neutral-300">Fuente del firmware</p>
            <p className="mt-1">
              <code>firmware/lcd1602-esp32c3/arduino-ide/ClaudeCodeMonitorLCD</code> — el binario
              que se flashea aquí se regenera desde ese mismo código.
            </p>
          </div>
        </div>
      </details>
    </div>
  );
}
