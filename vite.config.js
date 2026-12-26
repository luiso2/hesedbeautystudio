import { withWhatsApp } from "./scripts/whatsapp-float.mjs";
import { resolve } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import { renderStudioPage } from "./scripts/search-html.mjs";

const pages = {
  main: "index.html", booking: "reservar.html", review: "resena.html",
  english: "en/index.html", englishBooking: "en/book.html",
};
export default defineConfig({
  plugins: [cloudflare(), {
    name: "studio-language-pages",
    transformIndexHtml: {
      order: "pre",
      handler(html, { filename, path }) {
        // Cloudflare passes the absolute file as path in dev. Vite supplies it as filename at build time.
        const page = Object.values(pages).find(file => {
          const absolute = resolve(import.meta.dirname, file);
          return filename === absolute || path === absolute;
        });
        if (!page) return;
        if (page === pages.review) return withWhatsApp(html, "es");
        return renderStudioPage(html, page.startsWith("en/") ? "en" : "es",
          page === pages.booking || page === pages.englishBooking);
      },
    },
  }],
  environments: {
    client: {
      build: {
        rollupOptions: {
          input: Object.fromEntries(Object.entries(pages).map(([key, path]) => [key, resolve(import.meta.dirname, path)])),
        },
      },
    },
  },
});
