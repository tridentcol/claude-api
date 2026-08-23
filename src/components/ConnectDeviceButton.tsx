"use client";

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
    <button slot="activate" class="claude-monitor-connect-btn">Instalar</button>
    <span slot="unsupported" class="claude-monitor-connect-fallback">
      Requiere Chrome o Edge en una computadora.
    </span>
    <span slot="not-allowed" class="claude-monitor-connect-fallback">
      Requiere HTTPS — ábrelo desde el sitio publicado.
    </span>
  </esp-web-install-button>
`;

export default function ConnectDeviceButton() {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    if (containerRef.current.querySelector("esp-web-install-button")) return;
    containerRef.current.innerHTML = INSTALL_BUTTON_HTML;
  }, []);

  return (
    <>
      <style>{`
        .claude-monitor-connect-btn {
          display: inline-flex;
          align-items: center;
          padding: 14px 32px;
          font-family: var(--font-geist-sans, sans-serif);
          font-size: 15px;
          font-weight: 500;
          color: #07090c;
          background: #22d3ee;
          border: none;
          border-radius: 6px;
          cursor: pointer;
          transition: background 0.15s ease;
        }
        .claude-monitor-connect-btn:hover { background: #67e8f9; }
        .claude-monitor-connect-fallback {
          display: block;
          font-size: 13px;
          color: #a1a1aa;
        }
      `}</style>
      <Script
        type="module"
        src="https://unpkg.com/esp-web-tools@10/dist/web/install-button.js?module"
        strategy="afterInteractive"
      />
      <div ref={containerRef} />
    </>
  );
}
