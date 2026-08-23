// esp-web-tools' default post-flash reset (and esptool-js's "classic
// reset", via esploader.after("hard_reset")) drives DTR+RTS together in
// this exact sequence -- the same one used to force the chip INTO the ROM
// bootloader for flashing in the first place. Confirmed on real hardware
// this session: after flashing, that sequence reliably leaves this board's
// chip sitting in the bootloader rather than booting the app, and only a
// manual press of the physical EN/RST button -- which pulls EN low alone,
// never touching IO0/DTR -- reliably brings it back up. These later
// attempts approximate that same "EN only" pulse, cycling through a couple
// of variants since the exact auto-reset circuit on this board clone is
// unverified.
//
// Same D/R/W mini-language as esptool-js's CustomReset (D=setDTR,
// R=setRTS, W=wait ms), applied directly via applyResetSequence() in
// src/lib/improv.ts against the raw SerialPort -- not esploader.after(),
// which hangs when reused repeatedly outside its one-shot connect-flash-
// reset design (confirmed live: disconnect() never returning after a
// second or third reset/reconnect cycle on this hardware).
export const RESET_ATTEMPTS: string[] = [
  "D0|R1|W100|D1|R0|W50|D0", // classic combined reset (the one that usually doesn't work here)
  "R1|W150|R0", // RTS-only, short pulse
  "R1|W300|R0", // RTS-only, longer pulse
  "D1|W150|D0", // DTR-only
  "R1|W150|R0", // RTS-only again
];
