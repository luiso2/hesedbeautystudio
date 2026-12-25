import catalog from "./booking-catalog.json" with { type: "json" };
import { cartTotals, MAX_ITEMS, itemKey } from "./booking-cart.js";
import { findDepositLink, paymentDescription, paymentLinkKey, signCartPayment } from "./merktop.js";
import { usdPrice } from "./promotion.js";

export const ALLOWED_DISCOUNT_TIERS = [15, 20, 25, 30];

export function normalizeDiscountTier(tier) {
  const n = Number(tier);
  if (n >= 30) return 30;
  if (n >= 25) return 25;
  if (n >= 20) return 20;
  return 15;
}

export function offerForTier(tier) {
  const discountPercent = normalizeDiscountTier(tier);
  if (discountPercent === 30) {
    return {
      promotion: "ano-nuevo-30",
      discountPercent: 30,
      labelEs: "Oferta especial de Año Nuevo −30%",
      labelEn: "New Year Special Offer −30%",
    };
  }
  if (discountPercent === 20) {
    return {
      promotion: "cortesia-20",
      discountPercent: 20,
      labelEs: "Cortesía de la casa −20%",
      labelEn: "Courtesy offer −20%",
    };
  }
  if (discountPercent === 25) {
    return {
      promotion: "ano-nuevo-25",
      discountPercent: 25,
      labelEs: "Oferta de Año Nuevo −25%",
      labelEn: "New Year Offer −25%",
    };
  }
  return {
    promotion: "catalogo-15",
    discountPercent: 15,
    labelEs: "Promoción −15%",
    labelEn: "Promotion −15%",
  };
}

export function priceWithDiscount(price, tier = 15) {
  const offer = offerForTier(tier);
  if (price == null) return { basePrice: null, price: null, promotion: offer.promotion, discountPercent: offer.discountPercent };
  const cents = Math.round(price * 100);
  return {
    basePrice: price,
    price: Math.round((cents * (100 - offer.discountPercent)) / 100) / 100,
    promotion: offer.promotion,
    discountPercent: offer.discountPercent,
  };
}

export function resolveCartWithDiscount(input, tier = 15) {
  const normalizedTier = normalizeDiscountTier(tier);
  if (!Array.isArray(input) || !input.length || input.length > MAX_ITEMS) {
    throw new Error("invalid_service");
  }
  const seen = new Set();
  return input.map((item) => {
    const service = catalog.find((entry) => entry.id === item?.serviceId);
    const optionId = item?.optionId || service?.defaultOptionId || "";
    const option = service?.options?.find((entry) => entry.id === optionId);
    const key = itemKey({ ...item, optionId });
    if (
      !service ||
      (service.options?.length && !option) ||
      (!service.options?.length && item?.optionId) ||
      seen.has(key)
    ) {
      throw new Error("invalid_service");
    }
    seen.add(key);
    if (item.massagePackage !== undefined && typeof item.massagePackage !== "boolean") {
      throw new Error("invalid_service");
    }
    if (item.massagePackage) {
      if (!service.offersMassagePackage) throw new Error("invalid_service");
      const sessions = service.packageDepositSessions;
      return {
        serviceId: service.id,
        optionId: "",
        name: service.name,
        optionName: sessions
          ? { es: `Paquete de ${sessions} sesiones`, en: `Package of ${sessions} sessions` }
          : { es: "Paquete de 6 masajes o más", en: "Package of 6 or more massages" },
        ...priceWithDiscount(null, normalizedTier),
        from: false,
        massagePackage: true,
        ...(sessions && { packageDepositSessions: sessions }),
      };
    }
    const selected = option || service;
    return {
      serviceId: service.id,
      optionId: option?.id || "",
      name: service.name,
      optionName: option?.name || null,
      ...priceWithDiscount(selected.price, normalizedTier),
      from: !!selected.from,
    };
  });
}

export function isConsultOnlyItem(item) {
  return item.price == null && !item.massagePackage;
}

export async function buildSignedWhatsAppPayment(env, resolvedItems, bookingId, tier = 15) {
  const totals = cartTotals(resolvedItems);
  const first = resolvedItems[0];
  const anchor = totals.estimated
    ? resolvedItems.find((item) => item.price == null || item.from) || first
    : first;
  const anchorService = catalog.find((entry) => entry.id === anchor.serviceId);
  const anchorOption = anchorService?.options?.find((entry) => entry.id === anchor.optionId);
  const linkKey = anchor.massagePackage
    ? "massage-package"
    : paymentLinkKey(anchorService, anchorOption);
  const linkDescription = anchor.massagePackage
    ? "Paquete de masajes (6 sesiones o más)"
    : paymentDescription(anchorService, anchorOption);
  const base = await findDepositLink(
    env,
    linkDescription,
    anchor.price == null ? null : Math.round((anchor.basePrice ?? anchor.price) * 100),
    totals.estimated,
    linkKey,
  );
  const offer = offerForTier(tier);
  const savingsCents = resolvedItems.reduce(
    (sum, item) => sum + (item.basePrice != null && item.price != null ? Math.round((item.basePrice - item.price) * 100) : 0),
    0,
  );
  let offerLabel = `${offer.labelEs} · `;
  if (savingsCents > 0) offerLabel += `Ahorro ${usdPrice(savingsCents / 100)} · `;
  if (totals.estimated && totals.knownCents) {
    offerLabel += `Desde ${usdPrice(totals.knownCents / 100)} en servicios con precio publicado · `;
  }
  const description =
    offerLabel +
    `${resolvedItems.length} servicio(s): ` +
    resolvedItems
      .map((item) => item.name.es + (item.optionName ? ` · ${item.optionName.es}` : ""))
      .join(" + ");
  const payment = await signCartPayment(env, base, totals, description);
  payment.url.searchParams.set("ref", bookingId);
  payment.url.searchParams.set("request", "1");
  return { payment, totals, savingsCents, offer };
}

export function compactCatalogSummary(tier = 15) {
  const lines = [];
  for (const s of catalog) {
    if (s.options?.length) {
      const opts = s.options.map((o) => {
        const p = priceWithDiscount(o.price, tier);
        const tag = o.price == null
          ? "Consultar"
          : `${o.from ? "desde " : ""}base ${usdPrice(o.price)} -> ${usdPrice(p.price)}`;
        return `${o.id} (${o.name.es}): ${tag}`;
      });
      lines.push(`- ${s.id} | ${s.name.es} [${s.category}]: ${opts.join("; ")}`);
    } else {
      const p = priceWithDiscount(s.price, tier);
      const tag = s.price == null
        ? "Consultar con María"
        : `base ${usdPrice(s.price)} -> ${usdPrice(p.price)}`;
      lines.push(`- ${s.id} | ${s.name.es} [${s.category}]: ${tag}`);
    }
  }
  return lines.join("\n");
}

export function nextDiscountTier(tier) {
  const n = normalizeDiscountTier(tier);
  if (n < 20) return 20;
  if (n < 25) return 25;
  return 30;
}
