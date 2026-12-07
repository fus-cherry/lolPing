import { generateKeyPair, randomBytes } from 'node:crypto';
import { createServer, connect, type Server, type TLSSocket } from 'node:tls';
import { isIP } from 'node:net';
import forge from 'node-forge';

export type CqzCertificate = { key: string; cert: string };
export type CqzInvite = { roomId: string; secret: string; host: string; port: number; cert: string };
export type WireObject = Record<string, unknown>;
const NAME = 'cqz.lan';
const MAX_FRAME = 16_384;

/** No public endpoint, public DNS, external relay or TLS trust exception. */
export function isLanIPv4(value: string, loopback = false): boolean {
  if (isIP(value) !== 4) return false;
  const [a, b] = value.split('.').map(Number);
  return (loopback && a === 127) || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 169 && b === 254);
}

export function makeInvite(value: CqzInvite): string {
  return 'CQZ2-' + Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function parseInvite(value: string, loopback = false): CqzInvite | null {
  const raw = value.trim();
  if (raw.length > 6000 || !/^CQZ2-[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const data: unknown = JSON.parse(Buffer.from(raw.slice(5), 'base64url').toString('utf8'));
    if (!record(data) || typeof data.host !== 'string' || !isLanIPv4(data.host, loopback) ||
      typeof data.port !== 'number' || !Number.isInteger(data.port) || data.port < 1 || data.port > 65535 ||
      typeof data.roomId !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(data.roomId) ||
      typeof data.secret !== 'string' || !/^[a-f0-9]{64}$/.test(data.secret) ||
      typeof data.cert !== 'string' || data.cert.length > 2500 ||
      !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/.test(data.cert) ||
      data.cert.split('BEGIN CERTIFICATE').length !== 2) return null;
    return { roomId: data.roomId, secret: data.secret, host: data.host, port: data.port, cert: data.cert };
  } catch { return null; }
}

export function record(data: unknown): data is WireObject {
  return typeof data === 'object' && data !== null && !Array.isArray(data);
}

/** Generate a host identity once; applications keep the private key in protected storage. */
export async function createIdentity(): Promise<CqzCertificate> {
  const pair = await new Promise<{ publicKey: string; privateKey: string }>((resolve, reject) => {
    generateKeyPair('rsa', {
      modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    }, (e, publicKey, privateKey) => e ? reject(e) : resolve({ publicKey, privateKey }));
  });
  const c = forge.pki.createCertificate();
  c.publicKey = forge.pki.publicKeyFromPem(pair.publicKey);
  c.serialNumber = '01' + randomBytes(19).toString('hex');
  c.validity.notBefore = new Date(Date.now() - 86_400_000);
  c.validity.notAfter = new Date(Date.now() + 365 * 86_400_000 * 5);
  c.setSubject([{ name: 'commonName', value: NAME }]);
  c.setIssuer(c.subject.attributes);
  c.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames: [{ type: 2, value: NAME }] },
  ]);
  c.sign(forge.pki.privateKeyFromPem(pair.privateKey), forge.md.sha256.create());
  return { key: pair.privateKey, cert: forge.pki.certificateToPem(c) };
}

export function newListener(identity: CqzCertificate, callback: (socket: TLSSocket) => void): Server {
  return createServer({ ...identity, minVersion: 'TLSv1.3', handshakeTimeout: 5000 }, callback);
}

/** Exactly one self-signed certificate from the invite acts as this connection's trust anchor. */
export function openPeer(invite: CqzInvite): TLSSocket {
  return connect({
    host: invite.host, port: invite.port, servername: NAME, ca: [invite.cert],
    rejectUnauthorized: true, minVersion: 'TLSv1.3',
  });
}

export function sendFrame(socket: TLSSocket, frame: WireObject): boolean {
  if (socket.destroyed || !socket.writable || socket.writableLength > MAX_FRAME * 8) return false;
  const line = JSON.stringify(frame) + '\n';
  if (Buffer.byteLength(line) > MAX_FRAME) return false;
  socket.write(line);
  return true;
}

export function receiveFrames(socket: TLSSocket, callback: (frame: WireObject) => boolean): void {
  socket.setEncoding('utf8');
  let carry = '', start = Date.now(), count = 0;
  socket.on('data', (part: string) => {
    if (socket.destroyed) return;
    const lines = (carry + part).split('\n');
    carry = lines.pop() ?? '';
    if (Buffer.byteLength(carry) > MAX_FRAME) { socket.destroy(); return; }
    for (const line of lines) {
      if (Date.now() - start >= 1000) { start = Date.now(); count = 0; }
      if (++count > 80 || Buffer.byteLength(line) > MAX_FRAME) { socket.destroy(); return; }
      try {
        const message: unknown = JSON.parse(line);
        if (!record(message) || !callback(message)) { socket.destroy(); return; }
      } catch { socket.destroy(); return; }
    }
  });
}
