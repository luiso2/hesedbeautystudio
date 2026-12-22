export const catalogOffer = { promotion: 'catalogo-15', discountPercent: 15 };

export function servicePricing(price) {
  // Keep the offer on the booking for María to apply when quoting an unpriced service.
  if (price == null) return { basePrice: null, price: null, ...catalogOffer };
  const cents = Math.round(price * 100);
  return {
    basePrice: price,
    price: Math.round(cents * (100 - catalogOffer.discountPercent) / 100) / 100,
    ...catalogOffer,
  };
}

export function usdPrice(price) {
  return 'US$' + (Number.isInteger(price) ? price : price.toFixed(2));
}
