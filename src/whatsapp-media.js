// Public media for each service, taken from the service cards on mariahesed.com.
// Videos are H.264 MP4 under WhatsApp's 16 MB limit; images are WebP/JPG.
export const SERVICE_MEDIA = {
  "drenaje-linfatico-manual": { video: "/videos/drenaje2.mp4", image: "/img/drenaje2-poster.webp" },
  "brazilian-slim": { video: "/videos/slimbody.mp4", image: "/img/slimbody-poster.webp" },
  "maderoterapia-corporal": { video: "/videos/maderoterapia-rodillos-abdomen.mp4", image: "/img/maderoterapia-rodillos-abdomen-poster.webp" },
  "metalterapia-sculpt": { image: "/img/metalterapia-sculpt-cliente.webp" },
  "radiofrecuencia-corporal": { video: "/videos/radiofrecuencia-corporal.mp4", image: "/img/radiofrecuencia-corporal-poster.webp" },
  "kinesio-body": { image: "/img/kinesio-body-cliente.webp" },
  "hesed-body-sculpt": { video: "/videos/moldeo.mp4", image: "/img/moldeo-poster.webp" },
  "masaje-relajante-sueco": { video: "/videos/maria-hesed-home.mp4", image: "/img/maria-hesed-home-poster.webp" },
  "masaje-piedras-calientes": { video: "/videos/piedras.mp4", image: "/img/piedras-poster.webp" },
  "salmon-dna": { video: "/videos/salmon-dna.mp4", image: "/img/salmon-dna-poster.webp" },
  "facial-deep-clean": { image: "/img/facial-deep-clean-mascarilla.webp" },
  "skin-rejuvenation": { image: "/img/skin-rejuvenation-antes-despues.webp" },
  "facial-detox": { video: "/videos/facial-detox-hialuronico.mp4", image: "/img/facial-detox-antes-despues-cliente.webp" },
  "yoga-facial": { video: "/videos/drenaje-yoga-facial.mp4", image: "/img/drenaje-yoga-facial-poster.jpg" },
  "delux-facial": { video: "/videos/delux-facial-flacidez.mp4", image: "/img/delux-facial-flacidez-poster.webp" },
  "fibroblast-plasma": { image: "/img/fibroblast-ojeras-antes-despues.webp" },
  "fibroblast-parpado": { video: "/videos/fibroblast-parpado.mp4", image: "/img/fibroblast-parpado-poster.webp" },
  "plasma-pen": { video: "/videos/plasmapen.mp4", image: "/img/plasmapen-poster.webp" },
  "diseno-cejas": { image: "/img/diseno-cejas-cliente.webp" },
  "laminado-cejas": { image: "/img/laminado-cejas-cliente.webp" },
  "lash-lifting": { image: "/img/lifting-pestanas-cliente.webp" },
  "depilacion-cera": { video: "/videos/depilacion-cera.mp4", image: "/img/depilacion-cera-cliente.webp" },
};

export const SITE_ORIGIN = "https://mariahesed.com";

export function serviceMediaPayload(to, serviceId, caption) {
  const media = SERVICE_MEDIA[serviceId];
  if (!media) return null;
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
  if (media.video) {
    return { ...base, type: "video", video: { link: SITE_ORIGIN + media.video, ...(caption ? { caption } : {}) } };
  }
  if (media.image) {
    return { ...base, type: "image", image: { link: SITE_ORIGIN + media.image, ...(caption ? { caption } : {}) } };
  }
  return null;
}
