import { createHash, X509Certificate } from 'node:crypto';
import { Bonjour } from 'bonjour-service';
import { isLanIPv4, type CqzInvite } from './tls';

const service = 'cqz';
const key = (cert: string): string => createHash('sha256').update(new X509Certificate(cert).raw).digest('hex');

/** Advertise only a TLS identity; no room state, invitation, or profile appears in DNS-SD. */
export function advertiseCqz(cert: string, host: string, port: number, trouble: () => void): () => void {
  const fingerprint = key(cert);
  // Bonjour forwards these socket options to multicast-dns; its declaration only lists service options.
  const opts: NonNullable<ConstructorParameters<typeof Bonjour>[0]> & { interface: string } = { interface: host };
  const mdns = new Bonjour(opts, trouble);
  const published = mdns.publish({ name: 'CQZ-' + fingerprint.slice(0, 16), type: service, protocol: 'tcp', port, txt: { id: fingerprint } });
  published.on('error', trouble);
  return () => {
    try { mdns.destroy(); } catch { /* LAN may already have gone down */ }
  };
}

/** Discovery only supplies an address. The TLS client still verifies the exact original trust anchor. */
export async function discoverCqz(invite: CqzInvite, timeoutMs = 1200): Promise<CqzInvite | null> {
  let fingerprint: string;
  try { fingerprint = key(invite.cert); } catch { return null; }
  return new Promise((resolve) => {
    let mdns: Bonjour | undefined, done = false;
    const finish = (address: CqzInvite | null) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      try { mdns?.destroy(); } catch { /* already closed */ }
      resolve(address);
    };
    const timeout = setTimeout(() => finish(null), timeoutMs);
    timeout.unref();
    try {
      mdns = new Bonjour({}, () => finish(null));
      const browser = mdns.find({ type: service, protocol: 'tcp' });
      browser.on('up', (s) => {
        if (s.txt?.id !== fingerprint || !Number.isInteger(s.port) || s.port < 1 || s.port > 65535) return;
        const host = [s.referer?.address, ...(s.addresses ?? [])].find((x) => typeof x === 'string' && isLanIPv4(x));
        if (host) finish({ ...invite, host, port: s.port });
      });
    } catch { finish(null); }
  });
}
