import Image from "next/image";
import Link from "next/link";
import ConnectDeviceButton from "@/components/ConnectDeviceButton";
import TerminalDevicePreview from "@/components/TerminalDevicePreview";

const STEPS = [
  {
    n: "01",
    title: "Conecta por USB",
    body: "Un ESP32 clásico de 30 pines, un LCD 16×2 con backpack I²C, y un buzzer. Sin soldadura.",
  },
  {
    n: "02",
    title: "Instala desde el navegador",
    body: "Un clic desde Chrome o Edge escribe el firmware directo por USB. No hace falta Arduino IDE ni instalar nada.",
  },
  {
    n: "03",
    title: "Configura el WiFi ahí mismo",
    body: "Eliges tu red y confirmas la dirección de tu Mac en la misma pestaña — todo por el mismo cable, sin celular.",
  },
];

const STATES = [
  ["Trabajando", "Claude está respondiendo o ejecutando una herramienta."],
  ["Listo", "Terminó y espera tu siguiente mensaje."],
  ["Te necesita", "Pide un permiso o lleva un rato sin respuesta tuya."],
];

export default function Home() {
  return (
    <div className="flex min-h-screen flex-col bg-[#07090c] text-neutral-100">
      <nav className="flex flex-wrap items-center justify-between gap-4 px-6 py-6 sm:px-10">
        <a
          href="#top"
          className="text-cyan-300"
          style={{ fontFamily: "var(--font-pixel)", fontSize: "11px", letterSpacing: "0.1em" }}
        >
          CLAUDE_MONITOR
        </a>
        <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
          <a
            href="#como"
            className="rounded-full border border-neutral-800 px-3 py-1.5 text-neutral-400 transition hover:border-neutral-600 hover:text-neutral-200"
          >
            Cómo instalar
          </a>
          <a
            href="#muestra"
            className="rounded-full border border-neutral-800 px-3 py-1.5 text-neutral-400 transition hover:border-neutral-600 hover:text-neutral-200"
          >
            Qué muestra
          </a>
          <a
            href="#datos"
            className="rounded-full border border-neutral-800 px-3 py-1.5 text-neutral-400 transition hover:border-neutral-600 hover:text-neutral-200"
          >
            Datos
          </a>
          <Link
            href="/terminal"
            className="rounded-full border border-neutral-800 px-3 py-1.5 text-neutral-400 transition hover:border-neutral-600 hover:text-neutral-200"
          >
            Ver en vivo
          </Link>
          <a
            href="#instalar"
            className="rounded-full border border-cyan-800/60 bg-cyan-950/30 px-3 py-1.5 text-cyan-300 transition hover:border-cyan-500 hover:text-cyan-200"
          >
            Instalar
          </a>
        </div>
      </nav>

      {/* Hero */}
      <section
        id="top"
        className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 items-center gap-16 px-6 py-16 sm:px-10 lg:grid-cols-[1.05fr_1fr] lg:py-24"
      >
        <div>
          <h1
            className="text-5xl leading-[1.05] text-neutral-50 sm:text-6xl"
            style={{ fontFamily: "var(--font-terminal)" }}
          >
            Claude Code Monitor
          </h1>
          <p className="mt-6 max-w-md text-base leading-relaxed text-neutral-400">
            Una pantalla física en tu escritorio que muestra, en vivo, si Claude Code está
            trabajando, listo, o esperando algo de ti — sin mirar la terminal.
          </p>
          <div className="mt-9">
            <ConnectDeviceButton />
          </div>
        </div>

        <div className="flex justify-center lg:justify-end">
          <Image
            src="/images/claude-code-monitor-front.png"
            alt="Claude Code Monitor"
            width={1400}
            height={1560}
            className="h-auto w-full max-w-[480px]"
            priority
          />
        </div>
      </section>

      {/* How it works */}
      <section id="como" className="scroll-mt-24 border-t border-neutral-900 px-6 py-20 sm:px-10">
        <div className="mx-auto max-w-6xl">
          <h2 className="text-3xl text-neutral-50" style={{ fontFamily: "var(--font-terminal)" }}>
            Cómo se instala
          </h2>
          <div className="mt-10 grid grid-cols-1 gap-10 sm:grid-cols-3">
            {STEPS.map((s) => (
              <div key={s.n}>
                <div className="text-2xl text-neutral-600" style={{ fontFamily: "var(--font-terminal)" }}>
                  {s.n}
                </div>
                <h3 className="mt-2 text-base font-semibold text-neutral-100">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-neutral-400">{s.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* What it shows */}
      <section id="muestra" className="scroll-mt-24 border-t border-neutral-900 px-6 py-20 sm:px-10">
        <div className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-14 lg:grid-cols-[1fr_1fr]">
          <div className="order-2 lg:order-1">
            <h2 className="text-3xl text-neutral-50" style={{ fontFamily: "var(--font-terminal)" }}>
              Qué muestra
            </h2>
            <p className="mt-3 max-w-lg text-sm leading-relaxed text-neutral-400">
              Tres estados, cada uno con su propio patrón de sonido en el buzzer integrado.
            </p>
            <div className="mt-10 space-y-8">
              {STATES.map(([title, body]) => (
                <div key={title} className="border-l border-neutral-800 pl-5">
                  <h3 className="text-base font-semibold text-neutral-100">{title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-neutral-400">{body}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="order-1 flex flex-col items-center gap-10 lg:order-2">
            <Image
              src="/images/claude-code-monitor-angle.png"
              alt="Claude Code Monitor, vista lateral"
              width={1280}
              height={1560}
              className="h-auto w-full max-w-[360px]"
            />
            <TerminalDevicePreview />
          </div>
        </div>
      </section>

      {/* Install */}
      <section id="instalar" className="scroll-mt-24 border-t border-neutral-900 px-6 py-20 sm:px-10">
        <div className="mx-auto max-w-6xl">
          <h2 className="text-3xl text-neutral-50" style={{ fontFamily: "var(--font-terminal)" }}>
            Instalar
          </h2>
          <p className="mt-3 max-w-lg text-sm leading-relaxed text-neutral-400">
            Conecta el dispositivo por USB a esta computadora antes de continuar.
          </p>
          <div className="mt-8">
            <ConnectDeviceButton />
          </div>
          <p className="mt-4 max-w-md text-xs leading-relaxed text-neutral-600">
            Chrome o Edge, en una computadora — Web Serial no existe en Safari ni en celular. Wiring
            del LCD/buzzer y bill of materials en{" "}
            <a
              href="https://github.com/tridentcol/claude-api/blob/main/firmware/README.md"
              target="_blank"
              rel="noreferrer"
              className="underline decoration-neutral-700 underline-offset-2 hover:text-neutral-400"
            >
              firmware/README.md
            </a>
            .
          </p>
        </div>
      </section>

      {/* Data source */}
      <section id="datos" className="scroll-mt-24 border-t border-neutral-900 px-6 py-20 sm:px-10">
        <div className="mx-auto max-w-6xl">
          <h2 className="text-3xl text-neutral-50" style={{ fontFamily: "var(--font-terminal)" }}>
            De dónde vienen los datos
          </h2>
          <p className="mt-3 max-w-lg text-sm leading-relaxed text-neutral-400">
            El dispositivo consulta un puente local en tu Mac por WiFi — nunca sale de tu red.
            Instálalo con el plugin de Claude Code:
          </p>
          <pre className="mt-6 max-w-md overflow-x-auto rounded-lg border border-neutral-800 bg-neutral-950 p-4 text-xs leading-relaxed text-neutral-300">
            <code>{`/plugin marketplace add tridentcol/claude-api\n/plugin install claude-code-monitor@claude-api`}</code>
          </pre>
          <p className="mt-4 text-xs text-neutral-600">
            Arranca solo, sin editar ningún archivo de configuración — ver{" "}
            <Link href="https://github.com/tridentcol/claude-api/blob/main/claude-code-monitor-plugin/README.md" className="underline decoration-neutral-700 underline-offset-2 hover:text-neutral-400">
              claude-code-monitor-plugin
            </Link>
            .
          </p>
          <p className="mt-2 text-xs text-neutral-600">
            ¿Cambiaste de red o de Mac? Mantén presionado el botón BOOT del dispositivo al
            reiniciarlo para reabrir su página de configuración y actualizar la dirección.
          </p>
        </div>
      </section>

      <footer className="border-t border-neutral-900 px-6 py-10 text-center text-xs text-neutral-600 sm:px-10">
        <a
          href="https://github.com/tridentcol/claude-api"
          target="_blank"
          rel="noreferrer"
          className="underline decoration-neutral-800 underline-offset-2 hover:text-neutral-400"
        >
          github.com/tridentcol/claude-api
        </a>
      </footer>
    </div>
  );
}
