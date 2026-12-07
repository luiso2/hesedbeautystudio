export const facialOffer = { promotion: 'faciales-15', discountPercent: 15 };
export const otherServicesOffer = { promotion: 'otros-servicios-30', discountPercent: 30 };

export function servicePricing(price, category, promotionExempt = false) {
  if (promotionExempt) return { basePrice: price, price, discountPercent: 0, promotion: null };
  const offer = category === 'facial' ? facialOffer : otherServicesOffer;
  if (price == null) return { price, ...offer };
  const cents = Math.round(price * 100);
  return {
    basePrice: price,
    price: Math.round(cents * (100 - offer.discountPercent) / 100) / 100,
    ...offer,
  };
}

export function quoteDiscount(percent, lang) {
  return lang === 'en' ? `${percent}% off the quoted price` : `${percent}% de descuento sobre el precio cotizado`;
}

export function usdPrice(price) {
  return 'US$' + (Number.isInteger(price) ? price : price.toFixed(2));
}
