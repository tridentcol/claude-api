// Minimal, from-scratch implementation of the Improv-over-serial protocol
// (https://www.improv-wifi.com/serial/) -- verified byte-for-byte against
// both sides during debugging: the Arduino `Improv_WiFi_Library`
// (ImprovTypes.h) and the official `improv-wifi-serial-sdk`. Deliberately
// not the third-party `improv-wifi-serial-sdk` npm package, since that's
// built around its own web component rather than standalone use.
import type { Transport } from "esptool-js";

const IMPROV_MAGIC = [0x49, 0x4d, 0x50, 0x52, 0x4f, 0x56]; // "IMPROV"
const IMPROV_VERSION = 1;

const TYPE_CURRENT_STATE = 0x01;
const TYPE_ERROR_STATE = 0x02;
const TYPE_RPC = 0x03;
const TYPE_RPC_RESPONSE = 0x04;

const COMMAND_WIFI_SETTINGS = 0x01;
const COMMAND_GET_CURRENT_STATE = 0x02;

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

// Reads raw bytes off `transport` until `onFrame` returns true for some
// parsed frame, or `timeoutMs` elapses. A timeout resolves (not rejects) --
// callers check whether they got what they needed via `onFrame`'s side
// effects. Relies on Transport.disconnect() being able to cancel a pending
// rawRead(), which is documented behavior (see webserial.d.ts).
export function listenForImprov(
  transport: Transport,
  timeoutMs: number,
  onFrame: (frame: ImprovFrame) => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let buffer: Bytes = new Uint8Array(0);
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    transport
      .rawRead(
        (chunk) => {
          console.log(
            `[improv] rx ${chunk.length} bytes:`,
            Array.from(chunk)
              .map((b) => b.toString(16).padStart(2, "0"))
              .join(" "),
          );
          buffer = concatBytes(buffer, chunk);
          for (;;) {
            const result = tryParseImprovFrame(buffer);
            if (!result) break;
            buffer = buffer.slice(result.consumed);
            if (onFrame(result.frame)) {
              clearTimeout(timer);
              finish();
              return;
            }
          }
        },
        () => done,
      )
      .catch((err) => {
        console.log("[improv] rawRead error:", err);
        clearTimeout(timer);
        finish();
      });
  });
}
