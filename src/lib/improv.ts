// Minimal, from-scratch implementation of the Improv-over-serial protocol
// (https://www.improv-wifi.com/serial/) -- verified byte-for-byte against
// both sides during debugging: the Arduino `Improv_WiFi_Library`
// (ImprovTypes.h) and the official `improv-wifi-serial-sdk`. Deliberately
// not the third-party `improv-wifi-serial-sdk` npm package, since that's
// built around its own web component rather than standalone use.
//
// Talks to the raw `SerialPort` directly (not esptool-js's `Transport`)
// for everything below -- confirmed live that reusing Transport across
// repeated reset/reconnect/listen cycles (not its intended one-shot
// connect-flash-reset usage) leaves it in states where disconnect() hangs
// indefinitely. The plain Web Serial API is a small, well-specified
// surface that's easy to reason fully about instead.

const IMPROV_MAGIC = [0x49, 0x4d, 0x50, 0x52, 0x4f, 0x56]; // "IMPROV"
const IMPROV_VERSION = 1;

const TYPE_CURRENT_STATE = 0x01;
const TYPE_ERROR_STATE = 0x02;
const TYPE_RPC = 0x03;
const TYPE_RPC_RESPONSE = 0x04;

const COMMAND_WIFI_SETTINGS = 0x01;
const COMMAND_GET_CURRENT_STATE = 0x02;
const COMMAND_GET_WIFI_NETWORKS = 0x04;

export const ImprovState = {
  STOPPED: 0x00,
  AWAITING_AUTHORIZATION: 0x01,
  AUTHORIZED: 0x02,
  PROVISIONING: 0x03,
  PROVISIONED: 0x04,
} as const;

export const ImprovError = {
  NONE: 0x00,
  INVALID_RPC: 0x01,
  UNKNOWN_RPC: 0x02,
  UNABLE_TO_CONNECT: 0x03,
  NOT_AUTHORIZED: 0x04,
  UNKNOWN: 0xff,
} as const;

export type ImprovFrame =
  | { type: "state"; state: number }
  | { type: "error"; error: number }
  | { type: "rpcResponse"; command: number; values: string[] };

// `Uint8Array` is generic over its backing buffer type since TS 5.7; `.slice()`
// widens to `Uint8Array<ArrayBufferLike>`, so everything below is typed
// against that wider alias to avoid fighting the narrower `ArrayBuffer` default.
type Bytes = Uint8Array<ArrayBufferLike>;

function checksum(bytes: number[]): number {
  return bytes.reduce((sum, b) => (sum + b) & 0xff, 0);
}

function buildFrame(type: number, data: number[]): Uint8Array {
  const withoutChecksum = [...IMPROV_MAGIC, IMPROV_VERSION, type, data.length, ...data];
  return new Uint8Array([...withoutChecksum, checksum(withoutChecksum)]);
}

export function encodeWifiSettingsCommand(ssid: string, password: string): Uint8Array {
  const ssidBytes = Array.from(new TextEncoder().encode(ssid));
  const passBytes = Array.from(new TextEncoder().encode(password));
  const rpcPayload = [ssidBytes.length, ...ssidBytes, passBytes.length, ...passBytes];
  return buildFrame(TYPE_RPC, [COMMAND_WIFI_SETTINGS, rpcPayload.length, ...rpcPayload]);
}

export function encodeGetCurrentStateCommand(): Uint8Array {
  return buildFrame(TYPE_RPC, [COMMAND_GET_CURRENT_STATE, 0]);
}

// ImprovWiFiLibrary.cpp's getAvailableWifiNetworks() answers this with one
// TYPE_RPC_RESPONSE frame per network (values: [ssid, rssi, "YES"|"NO" for
// secured]), then a final frame with empty values as the end-of-scan
// marker -- already implemented library-side, just never asked for before.
export function encodeGetWifiNetworksCommand(): Uint8Array {
  return buildFrame(TYPE_RPC, [COMMAND_GET_WIFI_NETWORKS, 0]);
}

function decodeFramePayload(type: number, data: Bytes): ImprovFrame | null {
  if (type === TYPE_CURRENT_STATE && data.length >= 1) {
    return { type: "state", state: data[0] };
  }
  if (type === TYPE_ERROR_STATE && data.length >= 1) {
    return { type: "error", error: data[0] };
  }
  if (type === TYPE_RPC_RESPONSE && data.length >= 2) {
    const command = data[0];
    const totalLen = data[1];
    const values: string[] = [];
    let i = 2;
    const end = Math.min(data.length, 2 + totalLen);
    while (i < end) {
      const strLen = data[i];
      i += 1;
      values.push(new TextDecoder().decode(data.slice(i, i + strLen)));
      i += strLen;
    }
    return { type: "rpcResponse", command, values };
  }
  return null;
}

// Looks for one complete, checksum-valid frame starting at the magic bytes
// anywhere in `buffer`. Returns null if no complete frame is present yet
// (caller should accumulate more bytes and retry).
function tryParseImprovFrame(buffer: Bytes): { frame: ImprovFrame; consumed: number } | null {
  for (let start = 0; start <= buffer.length - IMPROV_MAGIC.length; start++) {
    if (!IMPROV_MAGIC.every((b, i) => buffer[start + i] === b)) continue;
    const headerEnd = start + 6 + 1 + 1 + 1; // magic + version + type + dataLen
    if (buffer.length < headerEnd) return null;
    if (buffer[start + 6] !== IMPROV_VERSION) continue;
    const type = buffer[start + 7];
    const dataLen = buffer[start + 8];
    const frameEnd = headerEnd + dataLen + 1; // + checksum byte
    if (buffer.length < frameEnd) return null;
    const withoutChecksum = buffer.slice(start, frameEnd - 1);
    if (checksum(Array.from(withoutChecksum)) !== buffer[frameEnd - 1]) continue;
    const frame = decodeFramePayload(type, buffer.slice(headerEnd, headerEnd + dataLen));
    if (!frame) continue;
    return { frame, consumed: frameEnd };
  }
  return null;
}

function concatBytes(a: Bytes, b: Bytes): Bytes {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

// Closes `device` if it's currently open (ignoring errors -- it may already
// be closed, or mid-close), then opens it fresh at `baudRate`. Always going
// through a real close()+open() cycle (rather than trying to detect and
// skip it) keeps this one code path that's easy to reason about, instead
// of divergent behavior depending on prior state.
export async function reopenPort(device: SerialPort, baudRate: number): Promise<void> {
  if (device.readable || device.writable) {
    try {
      await device.close();
    } catch (err) {
      console.log("[improv] close() before reopen failed (continuing):", err);
    }
  }
  await device.open({ baudRate });
}

export async function writeToPort(device: SerialPort, data: Uint8Array): Promise<void> {
  if (!device.writable) throw new Error("port not open for writing");
  const writer = device.writable.getWriter();
  try {
    await writer.write(data);
  } finally {
    writer.releaseLock();
  }
}

// D/R/W step sequence, same mini-language esptool-js's CustomReset uses
// (see reset.d.ts): D=setDTR, R=setRTS, W=wait(ms). Driven directly via the
// Web Serial API's setSignals() instead of esptool-js's Transport.
export async function applyResetSequence(device: SerialPort, sequence: string): Promise<void> {
  for (const step of sequence.split("|")) {
    const code = step[0];
    const arg = step.slice(1);
    if (code === "W") {
      await new Promise((resolve) => setTimeout(resolve, Number(arg)));
    } else if (code === "D") {
      await device.setSignals({ dataTerminalReady: arg === "1" });
    } else if (code === "R") {
      await device.setSignals({ requestToSend: arg === "1" });
    }
  }
}

// Reads raw bytes off `device` until `onFrame` returns true for some parsed
// frame, or `timeoutMs` elapses. A timeout resolves (not rejects) --
// callers check whether they got what they needed via `onFrame`'s side
// effects. Owns the reader for its entire lifetime: always cancels it on
// the way out (aborting a still-pending read()) and releases the lock in a
// `finally`, so the port is guaranteed usable again by the time this
// resolves -- no reliance on a wrapper library to do that cleanup.
export function listenForImprov(
  device: SerialPort,
  timeoutMs: number,
  onFrame: (frame: ImprovFrame) => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    if (!device.readable) {
      resolve();
      return;
    }
    let done = false;
    let buffer: Bytes = new Uint8Array(0);
    const reader = device.readable.getReader();
    const timer = setTimeout(() => {
      done = true;
      reader.cancel().catch(() => {});
    }, timeoutMs);

    (async () => {
      try {
        for (;;) {
          const { value, done: streamDone } = await reader.read();
          if (streamDone || done) break;
          if (!value || value.length === 0) continue;
          console.log(
            `[improv] rx ${value.length} bytes:`,
            Array.from(value)
              .map((b) => b.toString(16).padStart(2, "0"))
              .join(" "),
          );
          buffer = concatBytes(buffer, value);
          for (;;) {
            const result = tryParseImprovFrame(buffer);
            if (!result) break;
            buffer = buffer.slice(result.consumed);
            if (onFrame(result.frame)) {
              done = true;
              break;
            }
          }
          if (done) break;
        }
      } catch (err) {
        console.log("[improv] read error:", err);
      } finally {
        clearTimeout(timer);
        try {
          reader.releaseLock();
        } catch (err) {
          console.log("[improv] releaseLock failed:", err);
        }
        resolve();
      }
    })();
  });
}
