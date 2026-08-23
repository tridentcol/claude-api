import type { ESPLoader } from "esptool-js";

// esp-web-tools' default post-flash reset (esploader.after("hard_reset"))
// drives DTR+RTS together -- the same "classic" combined sequence used to
// force the chip INTO the ROM bootloader for flashing. Confirmed on real
// hardware this session: after flashing, that sequence reliably leaves this
// board's chip sitting in the bootloader rather than booting the app, and
// only a manual press of the board's physical EN/RST button -- which pulls
// EN low alone, never touching IO0/DTR -- reliably brings it back up.
// These later attempts approximate that same "EN only" pulse in software,
// cycling through a couple of variants since the exact auto-reset circuit
// on this board clone is unverified.
export type ResetAttempt = { mode: "hard_reset" } | { mode: "custom_reset"; sequence: string };

export const RESET_ATTEMPTS: ResetAttempt[] = [
  { mode: "hard_reset" },
  { mode: "custom_reset", sequence: "R1|W150|R0" },
  { mode: "custom_reset", sequence: "R1|W300|R0" },
  { mode: "custom_reset", sequence: "D1|W150|D0" },
  { mode: "custom_reset", sequence: "R1|W150|R0" },
];

export async function performResetAttempt(esploader: ESPLoader, attempt: ResetAttempt): Promise<void> {
  if (attempt.mode === "hard_reset") {
    await esploader.after("hard_reset");
  } else {
    await esploader.after("custom_reset", false, attempt.sequence);
  }
}
