import { Buffer } from "node:buffer";

const site = "https://mariahesed.com";
const googleApi =
  "https://walletobjects.googleapis.com/walletobjects/v1/loyaltyObject";
export const scanUrl = (code) => site + "/admin-fidelidad#" + code;
export function walletOptions(env) {
  return {
    apple: Boolean(env.APPLE_WALLET_SIGNING && env.APPLE_WALLET_PUSH),
    google: Boolean(
      env.GOOGLE_WALLET_PUBLISHED === "true" &&
      env.GOOGLE_WALLET_SERVICE_ACCOUNT &&
      env.GOOGLE_WALLET_CLASS_ID,
    ),
  };
}
export async function applePass(env, member, program) {
  const { PKPass } = await import("passkit-generator");
  const signing = JSON.parse(env.APPLE_WALLET_SIGNING);
  const images = await Promise.all(
    ["icon.png", "icon@2x.png", "icon@3x.png"].map(async (name) => {
      const response = await env.ASSETS.fetch(
        new Request(site + "/wallet/" + name),
      );
      if (!response.ok) throw Error("wallet_artwork");
      return [name, Buffer.from(await response.arrayBuffer())];
    }),
  );
  const pass = new PKPass(
    Object.fromEntries(images),
    {
      signerKey: signing.key,
      signerCert: signing.cert,
      wwdr: signing.wwdr,
    },
    {
      formatVersion: 1,
      organizationName: "María Hesed",
      description: "Tarjeta de fidelidad de María Hesed",
      logoText: "María Hesed",
      serialNumber: member.code,
      teamIdentifier: signing.teamId,
      passTypeIdentifier: signing.passTypeId,
      backgroundColor: "rgb(248,239,226)",
      foregroundColor: "rgb(39,28,22)",
      labelColor: "rgb(101,77,49)",
      webServiceURL: site + "/api/loyalty/apple",
      authenticationToken: member.apple_token,
    },
  );
  pass.type = "storeCard";
  pass.primaryFields.push({
    key: "stamps",
    label: "SELLOS",
    value: member.stamps,
    changeMessage: "Tu saldo de sellos es %@",
  });
  if (member.next_followup) {
    pass.auxiliaryFields.push({
      key: "followup",
      label: "SEGUIMIENTO ACORDADO",
      value: displayDay(member.next_followup),
    });
  }
  pass.backFields.push({
    key: "manage",
    label: "Mi tarjeta y mis recordatorios",
    value: site + "/fidelidad?tarjeta=1",
  });
  if (program) {
    pass.secondaryFields.push({
      key: "goal",
      label: "META",
      value: program.goal + " sellos",
    });
    pass.backFields.push(
      { key: "reward", label: "Premio", value: program.reward },
      {
        key: "qualifies",
        label: "Visitas que suman",
        value: program.qualifying_visit,
      },
    );
  }
  pass.backFields.push({
    key: "id",
    label: "Número de tarjeta",
    value: member.code,
  });
  pass.setBarcodes({
    format: "PKBarcodeFormatQR",
    message: scanUrl(member.code),
    messageEncoding: "iso-8859-1",
    altText: member.code,
  });
  return new Response(pass.getAsBuffer(), {
    headers: {
      "Content-Type": "application/vnd.apple.pkpass",
      "Content-Disposition": 'attachment; filename="Maria-Hesed.pkpass"',
      "Cache-Control": "private, no-store",
    },
  });
}
function part(input) {
  return Buffer.from(JSON.stringify(input)).toString("base64url");
}
export async function signGoogle(account, payload) {
  const pem = account.private_key.replace(/-----[^-]+-----|\s/g, "");
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Buffer.from(pem, "base64"),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const input =
    part({ alg: "RS256", typ: "JWT", kid: account.private_key_id }) +
    "." +
    part(payload);
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(input),
  );
  return input + "." + Buffer.from(sig).toString("base64url");
}
export async function googleToken(account) {
  const now = Math.floor(Date.now() / 1000);
  const endpoint = "https://oauth2.googleapis.com/token";
  const assertion = await signGoogle(account, {
    iss: account.client_email,
    aud: endpoint,
    scope: "https://www.googleapis.com/auth/wallet_object.issuer",
    iat: now,
    exp: now + 900,
  });
  const response = await fetch(endpoint, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!response.ok) throw Error("google_issuer_auth");
  return (await response.json()).access_token;
}
function displayDay(day) {
  return new Intl.DateTimeFormat("es-US", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(day + "T12:00:00Z"));
}
function googleObject(env, m, p) {
  const issuer = env.GOOGLE_WALLET_CLASS_ID.split(".")[0];
  return {
    id: issuer + ".mariahesed_" + m.code,
    classId: env.GOOGLE_WALLET_CLASS_ID,
    state: "ACTIVE",
    accountId: m.code,
    barcode: { type: "QR_CODE", value: scanUrl(m.code), alternateText: m.code },
    loyaltyPoints: { label: "Sellos", balance: { int: m.stamps } },
    textModulesData: [
      ...(m.next_followup
        ? [
            {
              id: "followup",
              header: "Seguimiento acordado",
              body: displayDay(m.next_followup),
            },
          ]
        : []),
      ...(p
        ? [
            {
              id: "reward",
              header: "Premio por " + p.goal + " sellos",
              body: p.reward,
            },
            {
              id: "qualify",
              header: "Visitas que suman",
              body: p.qualifying_visit,
            },
          ]
        : []),
    ],
  };
}
export async function googleWallet(env, m, p, issue = false) {
  const account = JSON.parse(env.GOOGLE_WALLET_SERVICE_ACCOUNT);
  const object = googleObject(env, m, p);
  const headers = {
    Authorization: "Bearer " + (await googleToken(account)),
    "Content-Type": "application/json",
  };
  const url = googleApi + "/" + encodeURIComponent(object.id);
  const patch = () =>
    fetch(url, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        ...(issue ? {} : { notifyPreference: "NOTIFY_ON_UPDATE" }),
        loyaltyPoints: object.loyaltyPoints,
        textModulesData: object.textModulesData,
      }),
    });
  let result = await patch();
  if (issue && result.status === 404) {
    result = await fetch(googleApi, {
      method: "POST",
      headers,
      body: JSON.stringify(object),
    });
    if (result.status === 409) result = await patch();
  }
  if (!result.ok) throw Error("google_object_sync");
  if (issue) {
    const jwt = await signGoogle(account, {
      iss: account.client_email,
      aud: "google",
      typ: "savetowallet",
      iat: Math.floor(Date.now() / 1000),
      origins: [site],
      payload: { loyaltyObjects: [{ id: object.id }] },
    });
    return new Response(null, {
      status: 303,
      headers: {
        Location: "https://pay.google.com/gp/v/save/" + jwt,
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  }
}
export async function pushApple(env, token) {
  const { passTypeId } = JSON.parse(env.APPLE_WALLET_SIGNING);
  const response = await env.APPLE_WALLET_PUSH.fetch(
    "https://api.push.apple.com/3/device/" + token,
    {
      method: "POST",
      headers: {
        "apns-topic": passTypeId,
        "apns-push-type": "background",
        "apns-priority": "5",
      },
      body: "{}",
    },
  );
  if (response.status === 410) return false;
  if (!response.ok) throw Error("apple_push");
  return true;
}

export async function googleFollowup(env, code, date) {
  const headers = {
    Authorization:
      "Bearer " +
      (await googleToken(JSON.parse(env.GOOGLE_WALLET_SERVICE_ACCOUNT))),
    "Content-Type": "application/json",
  };
  const id = env.GOOGLE_WALLET_CLASS_ID.split(".")[0] + ".mariahesed_" + code;
  const url = googleApi + "/" + encodeURIComponent(id);
  const check = await fetch(url, { headers });
  if (check.status === 404) return;
  if (!check.ok) throw Error("google_lookup");
  const object = await check.json();
  const messageId = "followup-" + date;
  if (
    !object.hasUsers ||
    object.messages?.some((message) => message.id === messageId)
  )
    return;
  const response = await fetch(url + "/addMessage", {
    method: "POST",
    headers,
    body: JSON.stringify({
      message: {
        id: messageId,
        messageType: "TEXT_AND_NOTIFY",
        header: "Tu seguimiento con María",
        body: "Hoy es la fecha de seguimiento que acordaste en el estudio. Consulta los detalles en tu tarjeta de María Hesed.",
        displayInterval: {
          end: {
            date: new Date(
              Date.parse(date + "T12:00:00Z") + 7 * 86400000,
            ).toISOString(),
          },
        },
      },
    }),
  });
  if (!response.ok) throw Error("google_followup");
}
