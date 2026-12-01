import { Buffer } from "node:buffer";

// VAPID authenticates an empty Web Push. The device displays a generic reminder;
// no treatment, member identifier or appointment history is sent to a push service.
export function pushEndpoint(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.pathname.length < 8
  )
    return null;
  const host = url.hostname;
  if (
    host === "web.push.apple.com" ||
    host.endsWith(".push.apple.com") ||
    host === "fcm.googleapis.com" ||
    host === "updates.push.services.mozilla.com" ||
    host.endsWith(".push.services.mozilla.com") ||
    host.endsWith(".notify.windows.com")
  )
    return url.href;
  return null;
}
export function publicPushKey(env) {
  if (!env.LOYALTY_WEB_PUSH) return null;
  const { x, y } = JSON.parse(env.LOYALTY_WEB_PUSH);
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(x, "base64url"),
    Buffer.from(y, "base64url"),
  ]).toString("base64url");
}
const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
export async function sendWebReminder(env, endpoint, date) {
  if (!pushEndpoint(endpoint)) return false;
  const key = await crypto.subtle.importKey(
    "jwk",
    JSON.parse(env.LOYALTY_WEB_PUSH),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const payload =
    encode({ typ: "JWT", alg: "ES256" }) +
    "." +
    encode({
      aud: new URL(endpoint).origin,
      exp: Math.floor(Date.now() / 1000) + 3600,
      sub: "https://mariahesed.com/fidelidad",
    });
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(payload),
  );
  const authorization =
    "vapid t=" +
    payload +
    "." +
    Buffer.from(sig).toString("base64url") +
    ", k=" +
    publicPushKey(env);
  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: authorization,
      TTL: "14400",
      Urgency: "normal",
      Topic: "mh-followup-" + date,
    },
  });
  if (res.status === 404 || res.status === 410) return false;
  if (!res.ok) throw Error("push_service_retry");
  return true;
}
