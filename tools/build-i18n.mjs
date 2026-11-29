#!/usr/bin/env node
/* build-i18n.mjs — génère les pages statiques /en/ et /es/.

   Source : les pages françaises (index.html, pages/**) + assets/i18n/<lang>.json.
   Sortie : <lang>/index.html, <lang>/pages/**, même arborescence que le français,
            et assets/i18n/fr.json (le français extrait des pages, pour que le
            sélecteur puisse revenir au français depuis une page /en/ ou /es/).

   Le script reproduit ce que fait assets/js/i18n.js dans le navigateur :
     data-i18n       → texte (échappé)
     data-i18n-html  → HTML inséré tel quel
     data-i18n-attr  → attributs ("attr:clé;attr:clé")
     _meta           → <title>, description, og:, twitter:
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
  src = src.replace(/<html lang="[^"]*"/, `<html lang="${cfg.htmlLang}"`);

  // URL propre à la langue.
  const frUrl = `${ORIGIN}/${page === "index.html" ? "" : page}`;
  const langUrl = `${ORIGIN}/${lang}/${page === "index.html" ? "" : page}`;
  src = src.replace(`<link rel="canonical" href="${frUrl}" />`, `<link rel="canonical" href="${langUrl}" />`);
  src = src.replace(`<meta property="og:url" content="${frUrl}" />`, `<meta property="og:url" content="${langUrl}" />`);
  if (!src.includes(`<link rel="canonical" href="${langUrl}" />`)) warnings.push(`${lang}/${page}: canonical non réécrit`);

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

let stale = 0;
let written = 0;
if (CHECK) {
  if (!existsSync(frenchTarget) || readFileSync(frenchTarget, "utf8") !== frenchJson) {
    stale++;
    console.error("périmé : assets/i18n/fr.json");
  }
} else {
  writeFileSync(frenchTarget, frenchJson);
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
  console.log(stale ? `${stale} fichier(s) à régénérer : npm run build:i18n` : "Pages /en/ et /es/ et fr.json à jour.");
  process.exit(stale ? 1 : 0);
}
console.log(`${written} pages générées (${pages.length} pages × ${Object.keys(LANGS).length} langues) + fr.json, ${warnings.length} avertissement(s).`);
