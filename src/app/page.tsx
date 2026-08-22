import Link from "next/link";
import HeroPreview from "@/components/HeroPreview";
import TerminalDevicePreview from "@/components/TerminalDevicePreview";

const STEPS = [
  {
    n: "01",
    title: "Despliega tu backend",
    body: "Un clic en Vercel — no necesita ninguna key de por vida, solo actúa de proxy hacia claude.ai. Nunca toca el dispositivo ni este repo.",
  },
  {
    n: "02",
    title: "Flashea el firmware",
    body: "Mismo binario para todos — nada de WiFi ni URLs hardcodeadas. Elige la variante: LCD 16×2, OLED o TFT.",
  },
  {
    n: "03",
    title: "Configura desde el celular",
    body: "Al encender, el dispositivo abre su propio portal WiFi. Eliges tu red y pegas tu sessionKey de claude.ai + la URL de tu backend. Listo, para siempre.",
  },
];

const SCREENS = [
  {
    name: "LCD 16×2",
    tag: "el MVP",
    specs: "HD44780 · I²C · monocromo",
    cost: "~$3",
    note: "Barra de progreso analógica de 50 pasos con caracteres personalizados — no es solo texto plano.",
  },
  {
    name: "OLED 128×64",
    tag: "el clásico",
    specs: "SSD1306 · I²C · 0.96\"",
    cost: "~$4",
    note: "El más pequeño y nítido. Perfecto si quieres el dispositivo más discreto posible.",
  },
  {
    name: "TFT color 240×240",
    tag: "el premium",
    specs: "ST7789 · SPI · IPS · 1.3\"",
    cost: "~$6",
    note: "A color, con buzzer y 2 botones (refresh / cambiar vista). Para cuando quieres que se note.",
  },
];

const FEATURES = [
  ["Cero credenciales hardcodeadas", "Ni WiFi ni sessionKey viven en el firmware o el repo. Cada quien configura las suyas."],
  ["El mismo dato que ves en claude.ai", "Lee directamente el endpoint que usa la propia web para tu banner de límite — ventanas de 5h y 7 días, no una estimación."],
  ["Alerta con buzzer", "Beep cuando tu sesión cruza el 80% de la ventana de 5h, para que no te enteres a la mala."],
  ["Reproducible por cualquiera", "Portal de configuración WiFi de fábrica. Flashea una vez, cualquiera lo hace suyo."],
];

const RISK_NOTE =
  "Esto usa un endpoint interno de claude.ai, no una API oficial de Anthropic. No está documentado, no tiene garantía de soporte, y Anthropic puede cambiarlo o bloquearlo sin aviso. Tu sessionKey equivale a tu sesión iniciada — nunca lo compartas fuera de tu propio backend.";

export default function Home() {
  return (
    <div className="relative flex min-h-screen flex-col overflow-x-clip bg-[#07090c] text-neutral-100">
      <div
        className="pointer-events-none fixed inset-0 z-0 opacity-[0.35]"
        style={{
          background:
            "radial-gradient(60rem 30rem at 15% -10%, rgba(34,211,238,0.14), transparent), radial-gradient(50rem 25rem at 110% 10%, rgba(163,209,90,0.10), transparent)",
        }}
      />

      <nav className="relative z-10 flex items-center justify-between px-6 py-5 sm:px-10">
        <span
          className="text-lg tracking-wider text-cyan-300"
          style={{ fontFamily: "var(--font-pixel)", fontSize: "11px" }}
        >
          CLAUDE_MONITOR
        </span>
        <div className="flex items-center gap-4">
          <Link href="/flash" className="text-sm text-neutral-400 transition hover:text-neutral-200">
            Conectar dispositivo
          </Link>
          <Link
            href="/probar"
            className="rounded-full border border-cyan-500/40 px-4 py-1.5 text-sm text-cyan-300 transition hover:bg-cyan-500/10"
          >
            Pruébalo →
          </Link>
        </div>
      </nav>

      {/* Hero */}
      <section className="relative z-10 mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 items-center gap-14 px-6 py-16 sm:px-10 lg:grid-cols-[1.1fr_1fr] lg:py-24">
        <div>
          <span className="inline-block rounded-full border border-neutral-800 px-3 py-1 font-mono text-[11px] tracking-wide text-neutral-400">
            {"// hardware casero · ESP32 + WiFi"}
          </span>
          <h1
            className="mt-6 text-6xl leading-[0.95] text-neutral-50 sm:text-7xl"
            style={{ fontFamily: "var(--font-terminal)" }}
          >
            El consumo de tu sesión, clavado en la pared.
          </h1>
          <p className="mt-6 max-w-md text-base leading-relaxed text-neutral-400">
            Un dispositivo diminuto con WiFi que se conecta directo a tu
            cuenta de claude.ai y muestra, en vivo, qué tan cerca estás de tu
            límite de sesión (5h) y de la ventana semanal — desde un LCD de
            tienda de barrio hasta un TFT a color. Sin nada hardcodeado: cada
            persona lo configura para sí misma en un minuto.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-4">
            <Link
              href="/probar"
              className="rounded-lg bg-cyan-400 px-6 py-3 text-sm font-semibold text-black transition hover:bg-cyan-300"
            >
              Pruébalo ahora con tu cuenta
            </Link>
            <a
              href="#como-funciona"
              className="text-sm text-neutral-400 underline decoration-neutral-700 underline-offset-4 hover:text-neutral-200"
            >
              Ver cómo funciona ↓
            </a>
          </div>
        </div>

        <div className="flex justify-center lg:justify-end">
          <HeroPreview />
        </div>
      </section>

      {/* Claude Code Monitor — the terminal-status device */}
      <section className="relative z-10 border-t border-neutral-900 px-6 py-20 sm:px-10">
        <div className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-12 lg:grid-cols-[1fr_1fr]">
          <div className="flex justify-center lg:order-2 lg:justify-end">
            <TerminalDevicePreview />
          </div>
          <div className="lg:order-1">
            <span className="inline-block rounded-full border border-neutral-800 px-3 py-1 font-mono text-[11px] tracking-wide text-neutral-400">
              {"// nuevo · monitor de terminal"}
            </span>
            <h2
              className="mt-6 text-4xl text-neutral-50 sm:text-5xl"
              style={{ fontFamily: "var(--font-terminal)" }}
            >
              Claude Code Monitor
            </h2>
            <p className="mt-4 max-w-md text-sm leading-relaxed text-neutral-400">
              El mismo dispositivo, otra fuente de datos: en vez de claude.ai, muestra el estado
              en vivo de tu terminal de Claude Code — trabajando, listo, o esperando tu
              respuesta — con un ritmo de beep distinto para cada uno. Sin sessionKey, sin
              backend público: todo corre en tu propia red.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-4">
              <Link
                href="/flash"
                className="rounded-lg bg-cyan-400 px-6 py-3 text-sm font-semibold text-black transition hover:bg-cyan-300"
              >
                Conecta tu dispositivo →
              </Link>
              <Link
                href="/terminal"
                className="text-sm text-neutral-400 underline decoration-neutral-700 underline-offset-4 hover:text-neutral-200"
              >
                Probarlo en el navegador
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* How it works */}
      <section id="como-funciona" className="relative z-10 border-t border-neutral-900 px-6 py-20 sm:px-10">
        <div className="mx-auto max-w-6xl">
          <h2
            className="text-4xl text-neutral-50"
            style={{ fontFamily: "var(--font-terminal)" }}
          >
            Cómo funciona
          </h2>
          <div className="mt-10 grid grid-cols-1 gap-8 sm:grid-cols-3">
            {STEPS.map((s) => (
              <div key={s.n}>
                <div
                  className="text-3xl text-cyan-500/60"
                  style={{ fontFamily: "var(--font-terminal)" }}
                >
                  {s.n}
                </div>
                <h3 className="mt-2 text-lg font-semibold text-neutral-100">
                  {s.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-neutral-400">
                  {s.body}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Screens */}
      <section className="relative z-10 border-t border-neutral-900 px-6 py-20 sm:px-10">
        <div className="mx-auto max-w-6xl">
          <h2
            className="text-4xl text-neutral-50"
            style={{ fontFamily: "var(--font-terminal)" }}
          >
            Elige tu pantalla
          </h2>
          <p className="mt-3 max-w-lg text-sm text-neutral-400">
            Mismo firmware base, mismo backend. Compras lo que consigas en la
            tienda que esté abierta.
          </p>
          <div className="mt-10 grid grid-cols-1 gap-5 sm:grid-cols-3">
            {SCREENS.map((s) => (
              <div
                key={s.name}
                className="rounded-2xl border border-neutral-800 bg-neutral-950/60 p-6"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-widest text-cyan-400">
                    {s.tag}
                  </span>
                  <span className="font-mono text-xs text-neutral-500">
                    {s.cost}
                  </span>
                </div>
                <h3 className="mt-3 text-xl font-semibold text-neutral-100">
                  {s.name}
                </h3>
                <p className="mt-1 font-mono text-[11px] text-neutral-500">
                  {s.specs}
                </p>
                <p className="mt-4 text-sm leading-relaxed text-neutral-400">
                  {s.note}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Features */}
      <section id="firmware" className="relative z-10 border-t border-neutral-900 px-6 py-20 sm:px-10">
        <div className="mx-auto max-w-6xl">
          <h2
            className="text-4xl text-neutral-50"
            style={{ fontFamily: "var(--font-terminal)" }}
          >
            Pensado para que otros lo repitan
          </h2>
          <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2">
            {FEATURES.map(([title, body]) => (
              <div key={title} className="flex gap-4">
                <span className="mt-1 text-cyan-400">▸</span>
                <div>
                  <h3 className="font-semibold text-neutral-100">{title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-neutral-400">
                    {body}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Risk disclosure */}
      <section className="relative z-10 border-t border-neutral-900 px-6 py-16 sm:px-10">
        <div className="mx-auto max-w-6xl rounded-2xl border border-amber-500/25 bg-amber-500/5 p-8">
          <h2 className="text-sm font-semibold uppercase tracking-widest text-amber-300">
            ⚠ No es una API oficial de Anthropic
          </h2>
          <p className="mt-3 max-w-3xl text-sm leading-relaxed text-amber-100/80">
            {RISK_NOTE}
          </p>
        </div>
      </section>

      {/* Final CTA */}
      <section className="relative z-10 border-t border-neutral-900 px-6 py-20 sm:px-10">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 rounded-2xl border border-cyan-500/20 bg-cyan-500/5 p-10 sm:flex-row sm:items-center">
          <div>
            <h2
              className="text-3xl text-neutral-50"
              style={{ fontFamily: "var(--font-terminal)" }}
            >
              ¿Quieres ver tu propio consumo?
            </h2>
            <p className="mt-2 text-sm text-neutral-400">
              Pruébalo ahora mismo, sin desplegar nada — un minuto y ya ves
              tu propio consumo en vivo.
            </p>
          </div>
          <Link
            href="/probar"
            className="shrink-0 rounded-lg bg-cyan-400 px-6 py-3 text-sm font-semibold text-black transition hover:bg-cyan-300"
          >
            Pruébalo ahora →
          </Link>
        </div>
      </section>

      <footer className="relative z-10 border-t border-neutral-900 px-6 py-10 text-center text-xs text-neutral-600 sm:px-10">
        <p>
          Código abierto en{" "}
          <a
            href="https://github.com/tridentcol/claude-api"
            target="_blank"
            rel="noreferrer"
            className="underline hover:text-neutral-400"
          >
            github.com/tridentcol/claude-api
          </a>{" "}
          · firmware, wiring y bill of materials incluidos.
        </p>
      </footer>
    </div>
  );
}
