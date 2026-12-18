export const facialOffer = { promotion: 'faciales-15', discountPercent: 15 };

export function servicePricing(price, category, promotionExempt = false) {
  if (category !== 'facial' || promotionExempt || price == null) {
    return { basePrice: price, price, discountPercent: 0, promotion: null };
  }
  const cents = Math.round(price * 100);
  return {
    basePrice: price,
    price: Math.round(cents * (100 - facialOffer.discountPercent) / 100) / 100,
    ...facialOffer,
  };
}

export function usdPrice(price) {
  return 'US$' + (Number.isInteger(price) ? price : price.toFixed(2));
}
