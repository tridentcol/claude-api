import Link from "next/link";
import ConnectDeviceButton from "@/components/ConnectDeviceButton";
import BridgeTokenReveal from "@/components/BridgeTokenReveal";

const STEPS = [
  {
    n: "01",
    title: "Conecta por USB",
    body: "Cable directo a tu computadora, sin hub de por medio.",
  },
  {
    n: "02",
    title: "Instala",
    body: "Elige el puerto en el diálogo del navegador. El firmware se escribe solo.",
  },
  {
    n: "03",
    title: "Configura el WiFi ahí mismo",
    body: "Elige tu red, en la misma pestaña. El Bridge URL se detecta y configura solo.",
  },
];

export default function FlashPage() {
  return (
    <div className="flex min-h-screen flex-col items-center bg-[#07090c] px-6 py-16 text-neutral-100">
      <nav className="mb-16 flex w-full max-w-3xl items-center justify-between">
        <Link
          href="/"
          className="text-cyan-300"
          style={{ fontFamily: "var(--font-pixel)", fontSize: "11px", letterSpacing: "0.1em" }}
        >
          BUZZY
        </Link>
        <Link href="/terminal" className="text-sm text-neutral-500 hover:text-neutral-300">
          Ver estado en vivo
        </Link>
      </nav>

      <header className="w-full max-w-lg text-center">
        <h1 className="text-4xl text-neutral-50 sm:text-5xl" style={{ fontFamily: "var(--font-terminal)" }}>
          Instalar
        </h1>
        <p className="mt-4 text-sm leading-relaxed text-neutral-400">
          Conecta el dispositivo por USB a esta computadora antes de continuar.
        </p>
      </header>

      <div className="mt-10">
        <ConnectDeviceButton />
      </div>

      <section className="mt-16 grid w-full max-w-3xl grid-cols-1 gap-10 sm:grid-cols-3">
        {STEPS.map((s) => (
          <div key={s.n}>
            <div className="text-2xl text-neutral-600" style={{ fontFamily: "var(--font-terminal)" }}>
              {s.n}
            </div>
            <h3 className="mt-2 text-base font-semibold text-neutral-100">{s.title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-neutral-400">{s.body}</p>
          </div>
        ))}
      </section>

      <section className="mt-16 w-full max-w-lg border-t border-neutral-900 pt-10 text-center">
        <p className="text-sm leading-relaxed text-neutral-400">
          Instala el{" "}
          <a
            href="https://github.com/tridentcol/claude-api/tree/main/claude-code-monitor-plugin"
            target="_blank"
            rel="noreferrer"
            className="text-cyan-300 underline decoration-cyan-700 underline-offset-4 hover:text-cyan-200"
          >
            plugin de Claude Code
          </a>{" "}
          en tu Mac para que el puente de datos arranque solo.
        </p>
      </section>

      <details className="mt-10 w-full max-w-lg text-xs text-neutral-500">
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
            <p className="font-semibold text-neutral-300">Si el emparejamiento por USB no funciona</p>
            <p className="mt-1">
              El dispositivo se queda esperando indefinidamente en modo Improv — no abre ninguna red
              propia como respaldo (esa opción existía antes, pero la quitamos: era una red WiFi
              abierta sin ninguna contraseña ni autenticación en su portal de configuración,
              accesible para cualquiera en el rango). Vuelve a intentar el flasheo desde{" "}
              <code>/flash</code> las veces que haga falta — el reintento automático de reset ya
              cubre la mayoría de los casos.
            </p>
          </div>
          <div>
            <p className="font-semibold text-neutral-300">Cambiar el Bridge URL o los mensajes más adelante</p>
            <p className="mt-1">
              Una vez configurado, su página de setup ya no está disponible por defecto. Para
              volver a abrirla — por ejemplo si cambia de red, de Mac, del puerto 3000 al 4317
              del plugin, o quiere editar los mensajes de la pantalla — conecte el cable USB
              primero (sin tocar ningún botón) y, apenas quede conectado, presione y mantenga el
              botón <strong>BOOT</strong> unos 3 segundos. (No lo mantenga presionado mientras
              conecta el cable — eso fuerza modo de flasheo y el firmware nunca arranca.) Se
              reconecta al WiFi guardado y reabre su página de configuración, mostrando en el LCD
              una dirección del tipo <code>buzzy-xxxx.local</code> y, unos segundos después, su IP
              cruda — abra la que le resuelva en el navegador (en Windows hace falta tener Bonjour
              instalado para la primera; en Mac funciona sin nada extra, y la IP siempre sirve como
              respaldo). El navegador va a pedir usuario y contraseña — usuario <code>buzzy</code>,
              contraseña el token del bridge.
            </p>
            <BridgeTokenReveal />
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
