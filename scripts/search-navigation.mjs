import { categories } from "./search-content.mjs";
import { categoryPaths, domain, home, woodPaths } from "./search-html.mjs";

const names = {
  es: { home: "Inicio", corporal: "Corporales", facial: "Faciales", fibroblast: "Fibroblast", cejas: "Cejas y depilación", wood: "Maderoterapia", breadcrumb: "Ruta de navegación", more: "Explora otros tratamientos" },
  en: { home: "Home", corporal: "Body treatments", facial: "Facials", fibroblast: "Fibroblast", cejas: "Brows & waxing", wood: "Wood therapy", breadcrumb: "Breadcrumb", more: "Explore other treatments" },
};
const escape = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** One source for the visible navigation trail and the corresponding JSON-LD. */
export function catalogNavigation(lang, active) {
  const copy=names[lang];
  const links=categories.map(category=>({id:category.id,label:copy[category.id],path:categoryPaths(category)[lang]}));
  links.push({id:"wood",label:copy.wood,path:woodPaths[lang]});
  const current=links.find(item=>item.id===active);
  if(!current) throw new Error("Unknown catalog page: "+active);
  const trail=[{label:copy.home,path:home[lang]}];
  if(active==="wood") trail.push(links.find(item=>item.id==="corporal"));
  trail.push(current);
  const canonical=domain+current.path;
  return {
    breadcrumb: {
      "@type":"BreadcrumbList","@id":canonical+"#breadcrumb",
      itemListElement:trail.map((item,index)=>({"@type":"ListItem",position:index+1,name:item.label,item:domain+item.path})),
    },
    trail: `<nav class="catalog-trail" aria-label="${escape(copy.breadcrumb)}"><ol>${trail.map((item,index)=>index===trail.length-1
      ? `<li><span aria-current="page">${escape(item.label)}</span></li>`
      : `<li><a href="${item.path}">${escape(item.label)}</a></li>`).join("")}</ol></nav>`,
    related: `<nav class="catalog-links" aria-label="${escape(copy.more)}"><h2>${escape(copy.more)}</h2><ul>${links.filter(item=>item.id!==active).map(item=>`<li><a href="${item.path}">${escape(item.label)}</a></li>`).join("")}</ul></nav>`,
  };
}
