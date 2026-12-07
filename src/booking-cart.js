import catalog from './booking-catalog.json' with { type: 'json' };

import { servicePricing } from './promotion.js';

export const MAX_ITEMS = 12;
export const itemKey = (item) => `${item.serviceId}/${item.optionId || ''}`;
export function resolveCart(input) {
  if (!Array.isArray(input) || !input.length || input.length > MAX_ITEMS) throw new Error('invalid_service');
  const seen = new Set();
  return input.map((item) => {
    const service = catalog.find((entry) => entry.id === item?.serviceId);
    // Older bookings for these massages used the service ID alone for 60 minutes.
    const optionId = item?.optionId || service?.defaultOptionId;
    const option = service?.options?.find((entry) => entry.id === optionId);
    const key = itemKey({ ...item, optionId });
    if (!service || (service.options?.length && !option) || (!service.options?.length && item.optionId) || seen.has(key))
      throw new Error('invalid_service');
    seen.add(key);
    if (item.massagePackage !== undefined && typeof item.massagePackage !== 'boolean')
      throw new Error('invalid_service');
    if (item.massagePackage) {
      if (!service.offersMassagePackage) throw new Error('invalid_service');
      const sessions = service.packageDepositSessions;
      return { serviceId: service.id, optionId: '', name: service.name,
        optionName: sessions ? { es: `Paquete de ${sessions} sesiones`, en: `Package of ${sessions} sessions` }
          : { es: 'Paquete de 6 masajes o más', en: 'Package of 6 or more massages' },
        ...servicePricing(null, service.category), from: false, massagePackage: true,
        ...(sessions && { packageDepositSessions: sessions }) };
    }
    const selected = option || service;
    return { serviceId: service.id, optionId: option?.id || '', name: service.name, optionName: option?.name || null,
      ...servicePricing(selected.price, service.category, selected.promotionExempt), from: !!selected.from };
  });
}
export const STANDARD_DEPOSIT_CENTS = 4000;
// When a discount brings a service below the standard deposit, its whole price is paid when booking.
export const itemDepositCents = (item) => {
  if (item.massagePackage && item.packageDepositSessions)
    return item.packageDepositSessions * STANDARD_DEPOSIT_CENTS;
  return item.price == null ? STANDARD_DEPOSIT_CENTS : Math.min(STANDARD_DEPOSIT_CENTS, Math.round(item.price * 100));
};
export function cartTotals(items) {
  const knownCents = items.reduce((sum, item) => sum + (item.price == null ? 0 : Math.round(item.price * 100)), 0);
  const hasUnknown = items.some((item) => item.price == null);
  const estimated = hasUnknown || items.some((item) => item.from);
  // Services published below the deposit have no payment link; those carts still go through María.
  const policyPending = items.some((item) => item.price != null && (item.basePrice ?? item.price) < 40);
  const depositCents = items.reduce((sum, item) => sum + itemDepositCents(item), 0);
  return { knownCents, hasUnknown, estimated, policyPending, depositCents,
    paymentTotalCents: estimated ? depositCents : knownCents };
}
