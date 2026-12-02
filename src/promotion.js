export const discountPercent = 15;
export const campaignLabel = 'Oferta especial de faciales';
export const campaignId = 'faciales-15';

export function servicePricing(price, category) {
  if (category !== 'facial' || price == null) return { price };
  const cents = Math.round(price * 100);
  return {
    basePrice: price,
    price: Math.round(cents * (100 - discountPercent) / 100) / 100,
    promotion: campaignId,
  };
}

export function usdPrice(price) {
  return 'US$' + (Number.isInteger(price) ? price : price.toFixed(2));
}
