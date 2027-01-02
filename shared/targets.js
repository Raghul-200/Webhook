// Used by the form, project API and delivery engine. Check the raw authority
// before URL can normalize abbreviated IPv4, octal addresses or empty ports.
const dnsName =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const domainError = "Enter a domain like example.com without a path or port.";
const endpointError =
  "Enter an HTTP or HTTPS endpoint without credentials or a fragment.";

export function parseTarget(input) {
  const value = input.trim();
  if (!value || value.length > 2048 || /[\s\\#\x00-\x1f\x7f]/.test(value))
    throw new Error(endpointError);
  const explicit = /^https?:\/\//i.test(value);
  const authority = value.replace(/^https?:\/\//i, "").split(/[/?]/, 1)[0];
  const match = /^(\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::([^:]*))?$/i.exec(authority);
  if (!match || authority.includes("@")) throw new Error(endpointError);
  const [, host, port] = match;
  if (
    (!explicit && port === undefined) ||
    (port !== undefined &&
      (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535))
  )
    throw new Error("Enter a port from 1 to 65535.");
  const ipv6 = host.startsWith("[");
  const ipv4 = /^(?:\d+\.){3}\d+$/.test(host);
  const validHost =
    ipv6 ||
    (ipv4 &&
      host
        .split(".")
        .every((o) => String(Number(o)) === o && Number(o) <= 255)) ||
    dnsName.test(host) ||
    host.toLowerCase() === "localhost";
  const url = URL.parse(explicit ? value : "https://" + value);
  if (
    !validHost ||
    !url ||
    url.href.length > 2048 ||
    (!ipv6 && url.hostname !== host.toLowerCase())
  )
    throw new Error(
      "Enter a valid hostname, IPv4 address or bracketed IPv6 address.",
    );
  return { url, ip: ipv4 || ipv6 };
}

export function verificationDomain(input, endpoints) {
  const value = input?.trim().toLowerCase();
  if (value) {
    const name = value.replace(/^https?:\/\//, "").replace(/\/$/, "");
    if (name !== "localhost" && !dnsName.test(name))
      throw new Error(domainError);
    return name;
  }
  for (const endpoint of endpoints) {
    const { url, ip } = parseTarget(endpoint);
    if (!ip) return url.hostname;
  }
  return null;
}
