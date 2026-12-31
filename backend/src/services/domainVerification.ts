import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { env } from "../config/env.js";

const path = "/.well-known/webhook-verification";
const nonPublic = new BlockList();
for (const cidr of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "168.63.129.16/32",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
]) {
  const [network, bits] = cidr.split("/");
  nonPublic.addSubnet(
    network,
    Number(bits),
    network.includes(":") ? "ipv6" : "ipv4",
  );
}

export function publicAddress(ip: string) {
  if (isIP(ip) === 4) return !nonPublic.check(ip);
  return (
    isIP(ip) === 6 &&
    /^[23][a-f0-9]{3}:/i.test(ip) &&
    !nonPublic.check(ip, "ipv6")
  );
}

// Validate the actual connection address, without a second DNS lookup.
const publicLookup: LookupFunction = (hostname, _, callback) => {
  lookup(hostname, { all: true, order: "ipv4first" }, (err, records) => {
    if (
      err ||
      !records.length ||
      !records.every((record) => publicAddress(record.address))
    ) {
      callback(err ?? new Error("Public address required"), "", 0);
      return;
    }
    callback(null, records[0].address, records[0].family);
  });
};

export function verificationUrl(domain: string) {
  if (domain === "localhost" && env.NODE_ENV !== "production")
    return `http://localhost:${env.LOCAL_VERIFICATION_PORT}${path}`;
  return `https://${domain}${path}`;
}

function postChallenge(url: URL, body: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const local = url.protocol === "http:";
    const transport = local ? http : https;
    const options = {
      hostname: local ? "127.0.0.1" : url.hostname,
      port: local ? env.LOCAL_VERIFICATION_PORT : 443,
      path,
      method: "POST",
      agent: false,
      autoSelectFamily: false,
      lookup: publicLookup,
      signal: AbortSignal.timeout(6000),
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    };
    const request = transport.request(options, (response) => {
      response.on("error", reject);
      // No redirects, arbitrary response forwarding, or unbounded reads.
      if (response.statusCode !== 200) {
        reject(new Error("Unexpected HTTP response"));
        response.destroy();
        return;
      }
      let data = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        data += chunk;
        if (data.length > 2048)
          response.destroy(new Error("Response too large"));
      });
      response.on("end", () => resolve(data));
    });
    request.on("error", reject);
    request.end(body);
  });
}

export async function checkDomain(
  domain: string,
  projectId: string,
  hash: string,
) {
  if (domain === "localhost" && env.NODE_ENV === "production")
    return "Use a public HTTPS domain for verification.";
  const challenge = randomBytes(32).toString("hex");
  const body = JSON.stringify({ domain, projectId, challenge });
  let data: string;
  try {
    data = await postChallenge(new URL(verificationUrl(domain)), body);
  } catch {
    return "No successful response. Check the domain, route and server, then try again.";
  }
  let proof: unknown;
  try {
    proof = JSON.parse(data)?.proof;
  } catch {
    return "Expected a JSON response with a proof field.";
  }
  if (typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof))
    return "Expected a 64-character lowercase hexadecimal proof.";
  const expected = createHmac("sha256", Buffer.from(hash, "hex"))
    .update(`webhook-v1:${domain}:${projectId}:${challenge}`)
    .digest();
  return timingSafeEqual(expected, Buffer.from(proof, "hex"))
    ? null
    : "The proof did not match. Check WEBHOOK_SECRET and restart your backend.";
}
