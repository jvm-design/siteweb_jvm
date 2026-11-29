# CLAUDE.md — Site web perso (portfolio)

Portfolio de Jaime Villegas Maira, Lead Product Designer & PM. Site HTML déployé sur Vercel : https://siteweb-jvm.vercel.app

## Mémoire projet (Obsidian)

Ce projet a une mémoire persistante :
`~/Documents/Obsidian Vault/1-Projects/siteweb-jvm/`

### En début de session (obligatoire)
1. Lis `status.md` — état courant, prochaines étapes, contexte
2. Si une décision passée est pertinente, consulte `decisions.md`
3. Ne lis jamais rien dans `4-Archives/`

### En fin de session (obligatoire)
1. Mets à jour `status.md` : état courant, prochaines étapes, date `maj`
2. Choix technique notable → entrée en haut de `decisions.md`

## Pages traduites /en/ et /es/ (générées)

Les dossiers `en/` et `es/` sont **générés** par `tools/build-i18n.mjs` à partir des pages françaises et de `assets/i18n/*.json`. Ne jamais les éditer à la main.

Après toute modification d'une page française (`index.html`, `pages/**`) ou d'un fichier `assets/i18n/*.json` :
1. `npm run build:i18n` — régénère les 32 pages
2. `npm run check:i18n` — doit répondre « à jour »
3. Committer les pages générées avec la modification source

Le même script complète `sitemap.xml` : seules les entrées françaises se maintiennent à la main (`<lastmod>` notamment) ; les entrées `/en/`, `/es/` et les liens hreflang sont régénérés. Chaque page française porte ses 4 balises hreflang (fr, en, es, x-default) ; le script avertit si elles manquent. Les anciens liens `?lang=en|es` sont redirigés par `vercel.json`.
