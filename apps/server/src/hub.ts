// The Wi-Fi hub (A18). When the laptop runs the server itself (pnpm dev), phones on the same
// Wi-Fi, or on the laptop's own hotspot, connect a WebSocket to /api/link and the hub passes
// frames along: the laptop's to every phone in the room, each phone's to the laptop. It never
// reads a frame: the link above addresses phones (peer byte), recovers loss and checks
// versions exactly as it does over sound, so Wi-Fi is just a faster, quieter air.
//
// Not on Vercel: a serverless function cannot hold sockets. /api/health says whether a hub is
// here, so the console can say why Wi-Fi is unavailable.

import { randomBytes } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Http2SecureServer, Http2Server } from "node:http2";
import { networkInterfaces } from "node:os";
import type { Duplex } from "node:stream";
import { type WebSocket, WebSocketServer } from "ws";

export interface HubOptions {
  /** Largest message accepted; a frame is at most 140 bytes. */
  maxFrameBytes?: number;
  /** Most phones in one room. */
  maxPhones?: number;
  /** Ping every connection this often and drop the ones that stop answering. */
  pingMs?: number;
  /** Frames one connection may send per second before its extra frames are dropped. */
  maxFramesPerSecond?: number;
  /**
   * The phones' join key: a phone's socket must carry it (?key=), so a stranger on the same
   * Wi-Fi cannot join or speak to the phones. Random per run when not given.
   */
  key?: string;
  log?: (line: string) => void;
}

export interface HubStats {
  rooms: number;
  laptops: number;
  phones: number;
  relayed: number;
  dropped: number;
}

type Role = "laptop" | "phone";

interface Peer {
  /** A WebSocket peer; null for one attached in this process (the Bluetooth bridge). */
  ws: WebSocket | null;
  deliver: (bytes: Uint8Array) => void;
  role: Role;
  alive: boolean;
  windowStart: number;
  windowCount: number;
}

interface Room {
  laptops: Set<Peer>;
  phones: Set<Peer>;
}

export interface Hub {
  /** The phones' join key: the console puts it in the join link (it reads it from /api/health). */
  readonly key: string;
  stats(): HubStats;
  /**
   * Joins a peer that lives in this process, such as the Bluetooth bridge's phones: `deliver`
   * gets what the hub passes to it, and `send` passes its frames on as a socket's would be.
   */
  attach(role: Role, deliver: (bytes: Uint8Array) => void, roomName?: string): { send(bytes: Uint8Array): void; close(): void };
  close(): void;
}

const PATH = "/api/link";
const ROOM_RE = /^[A-Za-z0-9_-]{1,32}$/;

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * The address of whoever opened the connection. The server listens on 127.0.0.1 only, so a
 * remote client always comes through the console's dev proxy, which appends its own entry to
 * X-Forwarded-For: the last entry is the one to trust, never the first.
 */
export function remoteAddress(headers: { get(name: string): string | null | undefined }, socketAddress: string | undefined): string {
  const xff = headers.get("x-forwarded-for");
  const last = xff?.split(",").at(-1)?.trim();
  return last || socketAddress || "";
}

/** True for the laptop itself: loopback, or one of its own LAN addresses. */
export function isThisMachine(address: string, own: readonly string[] = lanAddresses()): boolean {
  const a = address.replace(/^::ffff:/, "");
  return LOOPBACK.has(address) || LOOPBACK.has(a) || own.includes(a);
}

/** A browser page's Origin must name the host it connected to: no other site's page gets in. */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // not a browser page (a test, a native client): the key or address decides
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function refuse(socket: Duplex, status: string): void {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

/** Accepts WebSocket upgrades on /api/link of an existing HTTP server. */
export function attachHub(server: Server | Http2Server | Http2SecureServer, opts: HubOptions = {}): Hub {
  const maxFrame = opts.maxFrameBytes ?? 256;
  const maxPhones = opts.maxPhones ?? 64;
  const maxRate = opts.maxFramesPerSecond ?? 200;
  const log = opts.log ?? (() => {});
  const key = opts.key ?? randomBytes(8).toString("hex");
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxFrame, perMessageDeflate: false });
  const rooms = new Map<string, Room>();
  let relayed = 0;
  let dropped = 0;

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://hub");
    // Nothing else on this server takes upgrades: anything but /api/link is closed, not left open.
    if (url.pathname !== PATH) return refuse(socket, "404 Not Found");
    const role = url.searchParams.get("role");
    const roomName = url.searchParams.get("room") ?? "cicada";
    if ((role !== "laptop" && role !== "phone") || !ROOM_RE.test(roomName)) return refuse(socket, "400 Bad Request");
    if (!sameOrigin(req)) return refuse(socket, "403 Forbidden");
    const from = remoteAddress({ get: (n) => req.headers[n] as string | undefined }, req.socket.remoteAddress);
    // The laptop's side only from the laptop itself; a phone only with the join key.
    if (role === "laptop" && !isThisMachine(from)) return refuse(socket, "403 Forbidden");
    if (role === "phone" && url.searchParams.get("key") !== key && !isThisMachine(from)) return refuse(socket, "403 Forbidden");
    if (role === "phone" && (rooms.get(roomName)?.phones.size ?? 0) >= maxPhones) return refuse(socket, "503 Service Unavailable");
    wss.handleUpgrade(req, socket, head, (ws) => join(ws, role, roomName));
  };

  const add = (peer: Peer, roomName: string) => {
    const room = rooms.get(roomName) ?? { laptops: new Set<Peer>(), phones: new Set<Peer>() };
    rooms.set(roomName, room);
    // One console per room: a reloaded console replaces the old one rather than both speaking.
    if (peer.role === "laptop" && peer.ws) {
      for (const old of room.laptops) {
        if (!old.ws) continue;
        room.laptops.delete(old);
        old.ws.close(4000, "replaced by a newer console");
      }
    }
    (peer.role === "laptop" ? room.laptops : room.phones).add(peer);
    log(`hub: ${peer.role} joined room ${roomName} (${room.laptops.size} laptop, ${room.phones.size} phones)`);
    return room;
  };

  const remove = (peer: Peer, roomName: string) => {
    const room = rooms.get(roomName);
    if (!room) return;
    room.laptops.delete(peer);
    room.phones.delete(peer);
    if (room.laptops.size === 0 && room.phones.size === 0) rooms.delete(roomName);
    log(`hub: ${peer.role} left room ${roomName}`);
  };

  const relay = (peer: Peer, roomName: string, bytes: Uint8Array) => {
    const room = rooms.get(roomName);
    if (!room || bytes.length === 0 || bytes.length > maxFrame) return;
    const now = Date.now();
    if (now - peer.windowStart >= 1000) {
      peer.windowStart = now;
      peer.windowCount = 0;
    }
    if (++peer.windowCount > maxRate) {
      dropped++;
      return;
    }
    for (const p of peer.role === "laptop" ? room.phones : room.laptops) {
      p.deliver(bytes);
      relayed++;
    }
  };

  const join = (ws: WebSocket, role: Role, roomName: string) => {
    const peer: Peer = {
      ws,
      role,
      alive: true,
      windowStart: Date.now(),
      windowCount: 0,
      deliver: (bytes) => {
        if (ws.readyState === ws.OPEN) ws.send(bytes, { binary: true });
      },
    };
    add(peer, roomName);
    ws.on("pong", () => {
      peer.alive = true;
    });
    ws.on("message", (data, isBinary) => {
      if (!isBinary) return;
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      relay(peer, roomName, bytes);
    });
    ws.on("close", () => remove(peer, roomName));
    ws.on("error", () => ws.terminate());
  };

  server.on("upgrade", onUpgrade);
  const ping = setInterval(() => {
    for (const room of rooms.values()) {
      for (const p of [...room.laptops, ...room.phones]) {
        if (!p.ws) continue;
        if (!p.alive) {
          p.ws.terminate();
          continue;
        }
        p.alive = false;
        p.ws.ping();
      }
    }
  }, opts.pingMs ?? 15_000);
  ping.unref?.();

  return {
    key,
    stats: () => {
      let laptops = 0;
      let phones = 0;
      // Sockets only: peers attached in this process (Bluetooth) are counted by their owner.
      for (const r of rooms.values()) {
        for (const p of r.laptops) if (p.ws) laptops++;
        for (const p of r.phones) if (p.ws) phones++;
      }
      return { rooms: rooms.size, laptops, phones, relayed, dropped };
    },
    attach: (role, deliver, roomName = "cicada") => {
      const peer: Peer = { ws: null, role, deliver, alive: true, windowStart: Date.now(), windowCount: 0 };
      add(peer, roomName);
      let open = true;
      return {
        send: (bytes) => {
          if (open) relay(peer, roomName, bytes);
        },
        close: () => {
          if (!open) return;
          open = false;
          remove(peer, roomName);
        },
      };
    },
    close: () => {
      clearInterval(ping);
      server.off("upgrade", onUpgrade);
      for (const c of wss.clients) c.terminate();
      wss.close();
      rooms.clear();
    },
  };
}

/** The laptop's IPv4 addresses phones can reach, Wi-Fi and hotspot first. */
export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (/^(docker|br-|veth|virbr|vmnet|utun|tun|tap)/.test(name)) continue;
      out.push(a.address);
    }
  }
  return out;
}
