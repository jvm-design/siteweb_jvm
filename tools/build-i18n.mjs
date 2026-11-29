#!/usr/bin/env node
/* build-i18n.mjs — génère les pages statiques /en/ et /es/.

   Source : les pages françaises (index.html, pages/**) + assets/i18n/<lang>.json.
   Sortie : <lang>/index.html, <lang>/pages/**, même arborescence que le français,
            assets/i18n/fr.json (le français extrait des pages, pour que le
            sélecteur puisse revenir au français depuis une page /en/ ou /es/),
            et sitemap.xml complété : les entrées françaises restent la source
            (lastmod, changefreq, priority) ; le script y ajoute les entrées
            /en/ et /es/ et les liens hreflang de chaque URL.

   Le script reproduit ce que fait assets/js/i18n.js dans le navigateur :
     data-i18n       → texte (échappé)
     data-i18n-html  → HTML inséré tel quel
     data-i18n-attr  → attributs ("attr:clé;attr:clé")
     _meta           → <title>, description, og:, twitter:
     JSON-LD         → traduit lui aussi (ce que le JS ne fait pas) : textes repris
                       des clés de la page, sinon de la section "jsonld" du
                       dictionnaire ; URLs de page et inLanguage par langue
   et ajoute ce que le JS ne peut pas faire pour un crawler : <html lang>,
   og:locale, canonical et og:url propres à la langue, chemins d'assets absolus.

   Usage :
     node tools/build-i18n.mjs          écrit les pages
     node tools/build-i18n.mjs --check  n'écrit rien, sort en erreur si une page
                                        générée n'est plus à jour

   Aucune dépendance. Ne jamais éditer les fichiers de en/ et es/ à la main. */

import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ORIGIN = "https://jaime-vm.com";
const LANGS = {
  en: { htmlLang: "en", ogLocale: "en_US" },
  es: { htmlLang: "es", ogLocale: "es_ES" },
};
const CHECK = process.argv.includes("--check");

const pages = [
  "index.html",
  ...readdirSync(join(ROOT, "pages")).filter((f) => f.endsWith(".html")).sort().map((f) => `pages/${f}`),
  ...readdirSync(join(ROOT, "pages/work")).filter((f) => f.endsWith(".html")).sort().map((f) => `pages/work/${f}`),
];

const escText = (s) => s.replace(/&(?![a-zA-Z#][a-zA-Z0-9]*;)/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s) => escText(s).replace(/"/g, "&quot;");

const warnings = [];

/* Index de la balise fermante qui équilibre la balise `tag` ouverte avant `from`. */
function closingIndex(src, tag, from) {
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi");
  re.lastIndex = from;
  let depth = 1;
  let m;
  while ((m = re.exec(src))) {
    if (m[0].endsWith("/>")) continue;
    depth += m[1] ? -1 : 1;
    if (depth === 0) return m.index;
  }
  return -1;
}

function translateBody(src, t, page) {
  const open = /<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*\sdata-i18n(?:-html|-attr)?="[^"]*"[^>]*)>/g;
  let out = "";
  let pos = 0;
  let m;
  while ((m = open.exec(src))) {
    const tag = m[1];
    let attrs = m[2];
    const textKey = (attrs.match(/\sdata-i18n="([^"]*)"/) || [])[1];
    const htmlKey = (attrs.match(/\sdata-i18n-html="([^"]*)"/) || [])[1];
    const attrSpec = (attrs.match(/\sdata-i18n-attr="([^"]*)"/) || [])[1];

    if (attrSpec) {
      for (const chunk of attrSpec.split(";")) {
        const i = chunk.indexOf(":");
        if (i === -1) continue;
        const name = chunk.slice(0, i).trim();
        const value = t(chunk.slice(i + 1).trim());
        if (value == null) continue;
        const re = new RegExp(`(\\s${name}=")[^"]*(")`);
        if (re.test(attrs)) attrs = attrs.replace(re, (_, a, b) => a + escAttr(value) + b);
        else warnings.push(`${page}: attribut ${name} absent pour data-i18n-attr`);
      }
    }
    out += src.slice(pos, m.index) + `<${tag}${attrs}>`;
    pos = open.lastIndex;

    const key = htmlKey || textKey;
    if (!key) continue;
    const end = closingIndex(src, tag, pos);
    if (end === -1) { warnings.push(`${page}: balise <${tag}> non fermée (${key})`); continue; }
    const value = t(key);
    if (value != null) {
      out += htmlKey ? value : escText(value);
      pos = end;
      open.lastIndex = end;
    }
  }
  return out + src.slice(pos);
}

function setMeta(src, attr, name, value, page) {
  const re = new RegExp(`(<meta\\s+${attr}="${name}"\\s+content=")[^"]*(")`);
  if (!re.test(src)) { warnings.push(`${page}: <meta ${attr}="${name}"> introuvable`); return src; }
  return src.replace(re, (_, a, b) => a + escAttr(value) + b);
}

/* ——— JSON-LD ———
   Une chaîne est traduite, dans l'ordre : par la traduction d'une clé de la page
   qui a exactement ce texte en français (FAQ, accroches, meta description…),
   puis par dict.jsonld.strings. Les propriétés de TEXTE doivent être résolues,
   sinon le build avertit ; les noms propres et sujets inconnus sont conservés. */
const LD_TEXT = new Set(["description", "headline", "text", "jobTitle"]);
const LD_NAME = new Set(["name", "about", "knowsAbout"]);
const LD_FIXED_NODES = new Set(["Person", "WebSite"]); // une seule entité pour tout le site

function translateJsonLd(src, page, lang, dict, frPage) {
  const re = /(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/;
  const m = src.match(re);
  if (!m) return src;
  const cfg = LANGS[lang];
  const pageDict = (dict.pages || {})[`/${page}`] || {};
  const common = dict.common || {};
  const strings = (dict.jsonld && dict.jsonld.strings) || {};
  const terms = (dict.jsonld && dict.jsonld.terms) || {};

  // texte français de la page → sa traduction
  const fromPage = new Map();
  for (const [key, value] of Object.entries(frPage)) {
    if (typeof value !== "string") continue;
    const tr = pageDict[key] ?? common[key];
    if (typeof tr === "string" && !/<[a-zA-Z]/.test(tr)) fromPage.set(value, decode(tr));
  }
  for (const key of ["title", "description"]) {
    const fr = frPage._meta && frPage._meta[key];
    const tr = pageDict._meta && pageDict._meta[key];
    if (fr && tr) fromPage.set(fr, tr);
  }

  const term = (t) => {
    const tr = terms[t.toLowerCase()];
    if (tr == null) return t;
    return /^[A-ZÀ-Ý][a-zà-ÿ]/.test(t) ? tr.charAt(0).toUpperCase() + tr.slice(1) : tr;
  };
  const localizeUrl = (u) => {
    if (!u.startsWith(ORIGIN + "/") || /#(person|website)$/.test(u)) return u;
    const rest = u.slice(ORIGIN.length + 1);
    if (rest !== "" && !rest.startsWith("#") && !rest.startsWith("pages/")) return u; // assets…
    return `${ORIGIN}/${lang}/${rest}`;
  };

  const walk = (node, key, fixed) => {
    if (Array.isArray(node)) return node.map((v) => walk(v, key, fixed));
    if (node && typeof node === "object") {
      const isFixed = fixed || LD_FIXED_NODES.has(node["@type"]);
      const out = {};
      for (const [k, v] of Object.entries(node)) out[k] = walk(v, k, isFixed);
      return out;
    }
    if (typeof node !== "string") return node;
    if (key === "inLanguage") return cfg.htmlLang;
    if (node.startsWith("http")) return fixed ? node : localizeUrl(node);
    if (key === "keywords") return node.split(",").map((t) => term(t.trim())).join(", ");
    if (LD_TEXT.has(key)) {
      const tr = fromPage.get(node) ?? strings[node];
      if (tr == null) warnings.push(`${lang}/${page}: JSON-LD « ${key} » sans traduction : ${node.slice(0, 70)}`);
      return tr ?? node;
    }
    if (LD_NAME.has(key)) return fromPage.get(node) ?? strings[node] ?? term(node);
    return node;
  };

  const json = JSON.stringify(walk(JSON.parse(m[2]), null, false), null, 2).replace(/</g, "\\u003c");
  const indented = json.split("\n").map((l) => "  " + l).join("\n");
  return src.replace(re, (_, a, _b, c) => `${a}\n${indented}\n  ${c}`);
}

function build(page, lang, dict) {
  const cfg = LANGS[lang];
  const pageDict = (dict.pages || {})[`/${page}`] || {};
  const common = dict.common || {};
  const t = (key) => {
    const v = pageDict[key] ?? common[key];
    if (v == null) warnings.push(`${lang}/${page}: clé manquante « ${key} » (français conservé)`);
    return v;
  };

  let src = readFileSync(join(ROOT, page), "utf8");
  src = translateJsonLd(src, page, lang, dict, french.pages[`/${page}`]);
  src = translateBody(src, t, `${lang}/${page}`);

  // <head> — mêmes règles que applyHead() dans i18n.js.
  const meta = pageDict._meta || {};
  if (meta.title) {
    src = src.replace(/<title>[^<]*<\/title>/, `<title>${escText(meta.title)}</title>`);
    src = setMeta(src, "property", "og:title", meta.title, page);
    src = setMeta(src, "name", "twitter:title", meta.title, page);
  } else warnings.push(`${lang}/${page}: _meta.title manquant`);
  if (meta.description) {
    src = setMeta(src, "name", "description", meta.description, page);
    src = setMeta(src, "property", "og:description", meta.description, page);
    src = setMeta(src, "name", "twitter:description", meta.description, page);
  } else warnings.push(`${lang}/${page}: _meta.description manquant`);
  src = setMeta(src, "property", "og:locale", cfg.ogLocale, page);

  // Mots-clés et texte alternatif de l'image : mêmes tables que le JSON-LD.
  const ld = dict.jsonld || {};
  src = src.replace(/(<meta\s+name="keywords"\s+content=")([^"]*)(")/, (_, a, list, b) =>
    a + escAttr(decode(list).split(",").map((k) => {
      const k2 = k.trim();
      const tr = (ld.terms || {})[k2.toLowerCase()];
      return tr == null ? k2 : /^[A-ZÀ-Ý][a-zà-ÿ]/.test(k2) ? tr.charAt(0).toUpperCase() + tr.slice(1) : tr;
    }).join(", ")) + b);
  src = src.replace(/(<meta\s+property="og:image:alt"\s+content=")([^"]*)(")/, (_, a, alt, b) =>
    a + escAttr((ld.strings || {})[decode(alt)] ?? decode(alt)) + b);
  src = src.replace(/<html lang="[^"]*"/, `<html lang="${cfg.htmlLang}"`);

  // URL propre à la langue.
  const frUrl = `${ORIGIN}/${page === "index.html" ? "" : page}`;
  const langUrl = `${ORIGIN}/${lang}/${page === "index.html" ? "" : page}`;
  src = src.replace(`<link rel="canonical" href="${frUrl}" />`, `<link rel="canonical" href="${langUrl}" />`);
  src = src.replace(`<meta property="og:url" content="${frUrl}" />`, `<meta property="og:url" content="${langUrl}" />`);
  if (!src.includes(`<link rel="canonical" href="${langUrl}" />`)) warnings.push(`${lang}/${page}: canonical non réécrit`);
  for (const [code, url] of [["fr", frUrl], ["en", `${ORIGIN}/en/${page === "index.html" ? "" : page}`], ["es", `${ORIGIN}/es/${page === "index.html" ? "" : page}`], ["x-default", frUrl]]) {
    if (!src.includes(`<link rel="alternate" hreflang="${code}" href="${url}" />`)) warnings.push(`${page}: hreflang ${code} manquant ou incorrect dans la page française`);
  }

  // Les pages générées sont un niveau plus bas : assets en chemins absolus.
  // Les liens entre pages restent relatifs (même arborescence dans /<lang>/).
  src = src.replace(/\b(src|href)="(?:\.\.\/)*assets\//g, '$1="/assets/');

  return src.replace(/^(<!DOCTYPE html>\n)/i, `$1<!-- Généré par tools/build-i18n.mjs depuis /${page} — ne pas éditer. -->\n`);
}

/* ——— fr.json : le français tel que le navigateur le lirait dans les pages ——— */
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    if (e in ENTITIES) return ENTITIES[e];
    warnings.push(`fr.json: entité inconnue ${m}`);
    return m;
  });

function extractFrench(page) {
  const src = readFileSync(join(ROOT, page), "utf8");
  const out = { _meta: {} };
  const title = src.match(/<title>([^<]*)<\/title>/);
  const desc = src.match(/<meta\s+name="description"\s+content="([^"]*)"/);
  if (title) out._meta.title = decode(title[1]);
  if (desc) out._meta.description = decode(desc[1]);

  const open = /<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*\sdata-i18n(?:-html|-attr)?="[^"]*"[^>]*)>/g;
  let m;
  while ((m = open.exec(src))) {
    const [, tag, attrs] = m;
    const textKey = (attrs.match(/\sdata-i18n="([^"]*)"/) || [])[1];
    const htmlKey = (attrs.match(/\sdata-i18n-html="([^"]*)"/) || [])[1];
    const attrSpec = (attrs.match(/\sdata-i18n-attr="([^"]*)"/) || [])[1];
    if (attrSpec) {
      for (const chunk of attrSpec.split(";")) {
        const i = chunk.indexOf(":");
        if (i === -1) continue;
        const value = attrs.match(new RegExp(`\\s${chunk.slice(0, i).trim()}="([^"]*)"`));
        if (value) out[chunk.slice(i + 1).trim()] = decode(value[1]);
      }
    }
    const key = htmlKey || textKey;
    if (!key) continue;
    const end = closingIndex(src, tag, open.lastIndex);
    if (end === -1) continue;
    const inner = src.slice(open.lastIndex, end);
    if (textKey && /<[a-zA-Z]/.test(inner)) warnings.push(`${page}: data-i18n="${textKey}" contient des balises (utiliser data-i18n-html)`);
    out[key] = htmlKey ? inner : decode(inner);
    open.lastIndex = end;
  }
  return out;
}

const french = { common: {}, pages: {} };
for (const page of pages) french.pages[`/${page}`] = extractFrench(page);
const frenchJson = JSON.stringify(french, null, 2) + "\n";
const frenchTarget = join(ROOT, "assets/i18n/fr.json");

/* ——— sitemap.xml : entrées françaises + /en/ + /es/, avec hreflang ——— */
function buildSitemap() {
  const current = readFileSync(join(ROOT, "sitemap.xml"), "utf8");
  const entries = [...current.matchAll(/<url>([\s\S]*?)<\/url>/g)]
    .map((m) => ({
      loc: (m[1].match(/<loc>([^<]+)<\/loc>/) || [])[1],
      rest: ["lastmod", "changefreq", "priority"]
        .map((tag) => (m[1].match(new RegExp(`<${tag}>[^<]*</${tag}>`)) || [])[0])
        .filter(Boolean),
    }))
    .filter((e) => e.loc && !/^https:\/\/jaime-vm\.com\/(en|es)\//.test(e.loc));
  const known = new Set(pages.map((p) => `${ORIGIN}/${p === "index.html" ? "" : p}`));
  for (const e of entries) if (!known.has(e.loc)) warnings.push(`sitemap: ${e.loc} ne correspond à aucune page`);
  for (const u of known) if (!entries.some((e) => e.loc === u)) warnings.push(`sitemap: ${u} absent du sitemap`);

  const inLang = (loc, lang) => (lang === "fr" ? loc : loc.replace(ORIGIN + "/", `${ORIGIN}/${lang}/`));
  let out = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n';
  for (const e of entries) {
    for (const lang of ["fr", ...Object.keys(LANGS)]) {
      out += `  <url>\n    <loc>${inLang(e.loc, lang)}</loc>\n`;
      for (const [code, l] of [["fr", "fr"], ["en", "en"], ["es", "es"], ["x-default", "fr"]]) {
        out += `    <xhtml:link rel="alternate" hreflang="${code}" href="${inLang(e.loc, l)}" />\n`;
      }
      for (const r of e.rest) out += `    ${r}\n`;
      out += "  </url>\n";
    }
  }
  return out + "</urlset>\n";
}
const sitemapXml = buildSitemap();
const sitemapTarget = join(ROOT, "sitemap.xml");

let stale = 0;
let written = 0;
if (CHECK) {
  if (readFileSync(sitemapTarget, "utf8") !== sitemapXml) {
    stale++;
    console.error("périmé : sitemap.xml");
  }
  if (!existsSync(frenchTarget) || readFileSync(frenchTarget, "utf8") !== frenchJson) {
    stale++;
    console.error("périmé : assets/i18n/fr.json");
  }
} else {
  writeFileSync(frenchTarget, frenchJson);
  writeFileSync(sitemapTarget, sitemapXml);
}
for (const lang of Object.keys(LANGS)) {
  const dict = JSON.parse(readFileSync(join(ROOT, `assets/i18n/${lang}.json`), "utf8"));
  for (const page of pages) {
    const html = build(page, lang, dict);
    const target = join(ROOT, lang, page);
    if (CHECK) {
      if (!existsSync(target) || readFileSync(target, "utf8") !== html) {
        stale++;
        console.error(`périmé : ${lang}/${page}`);
      }
    } else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, html);
      written++;
    }
  }
}

for (const w of warnings) console.warn(`attention — ${w}`);
if (CHECK) {
  console.log(stale ? `${stale} fichier(s) à régénérer : npm run build:i18n` : "Pages /en/ et /es/, fr.json et sitemap.xml à jour.");
  process.exit(stale ? 1 : 0);
}
console.log(`${written} pages générées (${pages.length} pages × ${Object.keys(LANGS).length} langues) + fr.json + sitemap.xml, ${warnings.length} avertissement(s).`);
