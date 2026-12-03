import { facialOffer, otherServicesOffer } from './promotion.js';

export function rotateOffers(dialog) {
  const links = [...dialog.querySelectorAll('[data-offer-book]')];
  const heading = dialog.querySelector('#offer-title');
  const amount = heading.querySelector('.holiday-offer__amount').firstChild;
  const detail = dialog.querySelector('#offer-detail');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const lifecycle = new AbortController();
  const options = { signal: lifecycle.signal };
  let current = 'facial';
  let timer;
  let hovered = null;

  function show(group) {
    if (current === group) return;
    current = group;
    // Keep the baseline marker used to position the confetti on the numerals.
    amount.data = String((group === 'facial' ? facialOffer : otherServicesOffer).discountPercent);
    for (const text of dialog.querySelectorAll('[data-offer-copy]')) {
      text.hidden = text.dataset.offerCopy !== group;
    }
    for (const link of links) link.classList.toggle('is-featured', link.dataset.offerBook === group);
    if (!motion.matches) {
      for (const node of [heading, detail]) {
        node.animate([{ opacity: .3, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }],
          { duration: 300, easing: 'ease-out' });
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (!dialog.open || document.hidden || motion.matches || hovered || links.includes(document.activeElement)) return;
    timer = setTimeout(() => {
      show(current === 'facial' ? 'otros' : 'facial');
      schedule();
    }, 3000);
  }

  for (const link of links) {
    link.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'mouse') return;
      hovered = link;
      show(link.dataset.offerBook);
      schedule();
    }, options);
    link.addEventListener('pointerleave', () => { hovered = null; schedule(); }, options);
    link.addEventListener('focus', () => { show(link.dataset.offerBook); schedule(); }, options);
    link.addEventListener('blur', () => queueMicrotask(schedule), options);
  }
  document.addEventListener('visibilitychange', schedule, options);
  motion.addEventListener('change', schedule, options);
  dialog.addEventListener('close', () => {
    clearTimeout(timer);
    lifecycle.abort();
  }, { once: true });
  schedule();
}
