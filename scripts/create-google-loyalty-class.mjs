import { readFile } from "node:fs/promises";
import { googleToken } from "../src/loyalty-wallet.js";

const [issuer, file] = process.argv.slice(2);
if (!/^\d{6,30}$/.test(issuer || "") || !file) {
  throw Error(
    "Provide the agency Wallet issuer ID and the local service account JSON path.",
  );
}
const service = JSON.parse(await readFile(file, "utf8"));
const headers = {
  Authorization: "Bearer " + (await googleToken(service)),
  "Content-Type": "application/json",
};
const url =
  "https://walletobjects.googleapis.com/walletobjects/v1/loyaltyClass";
const id = issuer + ".mariahesed_fidelidad";
const current = await fetch(url + "/" + id, { headers });
if (current.ok) {
  const c = await current.json();
  console.log(c.id, c.reviewStatus);
} else if (current.status === 404) {
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      id,
      issuerName: "María Hesed",
      programName: "María Hesed Fidelidad",
      reviewStatus: "UNDER_REVIEW",
      countryCode: "US",
      hexBackgroundColor: "#493527",
      programLogo: {
        sourceUri: { uri: "https://mariahesed.com/maria-hesed-icon.png" },
      },
      homepageUri: {
        uri: "https://mariahesed.com/fidelidad",
        description: "Mi tarjeta",
      },
    }),
  });
  if (!response.ok)
    throw Error(
      "Google Wallet could not create the class (HTTP " +
        response.status +
        ").",
    );
  const c = await response.json();
  console.log(c.id, c.reviewStatus);
} else {
  throw Error(
    "The agency's Wallet class could not be read (HTTP " +
      current.status +
      ").",
  );
}
