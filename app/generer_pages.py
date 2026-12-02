"""Crée une page HTML par ordre d'arthropodes observé par matthieu_trg sur iNaturalist.

À relancer quand tu observes un nouvel ordre :  python app/generer_pages.py
(depuis le dossier Documents/iNaturalist). Les ordres jamais observés s'ouvrent dans ordre.html.
"""
import json
import os
import unicodedata
import urllib.request

USER = 'matthieu_trg'
ARTHROPODA = 47120
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# noms courts en français pour le titre et le nom de fichier
SHORT = {47201: 'Hyménoptères', 47157: 'Lépidoptères', 47208: 'Coléoptères', 47822: 'Diptères', 47744: 'Hémiptères',
         47118: 'Araignées', 47651: 'Orthoptères', 47792: 'Odonates', 47367: 'Opilions', 48147: 'Isopodes',
         47186: 'Décapodes', 48763: 'Névroptères', 83187: 'Psocoptères', 83224: 'Collemboles', 82535: 'Iules',
         81769: 'Blattes et termites', 48011: 'Éphémères', 62164: 'Trichoptères', 49369: 'Mécoptères',
         47793: 'Perce-oreilles', 48112: 'Mantes', 47198: 'Phasmes', 47734: 'Polydesmes', 51672: 'Tiques',
         83201: 'Thrips', 48301: "Poissons d'argent", 47628: 'Amphipodes', 47794: 'Raphidies', 47864: 'Mégaloptères',
         49553: 'Scutigères', 53763: 'Scolopendres', 122235: 'Lithobies', 60396: 'Triops', 49068: 'Balanes'}

PAGE = """<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{label} · matthieu_trg</title>
<link rel="icon" href="app/icon.svg">
<link rel="apple-touch-icon" href="app/icon-180.png">
<link rel="manifest" href="app/manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Arthropodes">
<meta name="apple-mobile-web-app-status-bar-style" content="black">
<meta name="theme-color" content="#1d1a16">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Condensed:wght@400;500;600&family=Spectral:ital,wght@0,500;1,400;1,500&display=swap" rel="stylesheet">
<link rel="stylesheet" href="app/app.css">
</head>
<body>
<header>
  <h1><select id="order" aria-label="Changer d'ordre"><option>{label}</option></select></h1>
  <nav role="tablist">
    <button role="tab" data-v="all" aria-selected="true">Catalogue<span class="n" id="n-all"></span></button>
    <button role="tab" data-v="changed">Changé<span class="n" id="n-changed"></span></button>
  </nav>
  <span class="stamp" id="stamp">Chargement depuis iNaturalist…</span>
</header>

<div class="tools">
  <div class="seg" id="scope" role="group" aria-label="Espèces affichées">
    <button data-s="mine" aria-pressed="true">Mes espèces</button>
    <button data-s="find" aria-pressed="false">À trouver</button>
  </div>
  <input id="q" type="search" placeholder="Espèce, famille, lieu…" aria-label="Chercher">
  <select id="sort" aria-label="Trier">
    <option value="family" selected>Par famille</option>
    <option value="date">Plus récentes d'abord</option>
    <option value="count">Les plus observées</option>
    <option value="name">Par nom scientifique</option>
  </select>
  <select id="place" aria-label="Lieu des espèces à trouver" disabled><option>Lieu</option></select>
  <label><input type="checkbox" id="showseen" checked disabled> Avec mes espèces</label>
  <span class="legend"><span class="r"><i></i>Recherche</span><span class="n"><i></i>À identifier</span><span class="f"><i></i>À trouver</span></span>
  <div class="seg icons" id="layout" role="group" aria-label="Disposition">
    <button data-l="grid" aria-pressed="true" title="Cases" aria-label="Cases"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="2" width="5" height="5"/><rect x="9" y="2" width="5" height="5"/><rect x="2" y="9" width="5" height="5"/><rect x="9" y="9" width="5" height="5"/></svg></button>
    <button data-l="tree" aria-pressed="false" title="Arbre" aria-label="Arbre"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.5" y="1.5" width="5" height="3.5"/><path d="M4 5v8.5M4 8.5h4M4 13h4"/><rect x="8.5" y="6.8" width="6" height="3.4"/><rect x="8.5" y="11.3" width="6" height="3.4"/></svg></button>
  </div>
  <span class="count" id="count"></span>
</div>

<main>
  <aside id="fams"></aside>
  <section id="out"><p class="msg">Chargement…</p></section>
</main>
<dialog id="sheet" aria-label="Fiche espèce"></dialog>

<script>window.TAXON = {taxon};</script>
<script src="app/pages.js"></script>
<script src="app/app.js"></script>
</body>
</html>
"""


def get(path):
    with urllib.request.urlopen('https://api.inaturalist.org/v1' + path) as r:
        return json.load(r)


def slug(text):
    t = unicodedata.normalize('NFKD', text).encode('ascii', 'ignore').decode().lower()
    return ''.join(c if c.isalnum() else '-' for c in t).strip('-').replace('--', '-')


def main():
    mine = get(f'/observations/taxonomy?user_id={USER}&taxon_id={ARTHROPODA}')['results']
    counts = {t['id']: t['descendant_obs_count'] for t in mine if t.get('rank') == 'order'}
    names = {t['id']: t for t in get(f'/taxa?taxon_id={ARTHROPODA}&rank=order&per_page=200&locale=fr')['results']}
    pages = {}
    for tid, n in counts.items():
        t = names.get(tid)
        sci = t['name'] if t else str(tid)
        label = SHORT.get(tid, sci)
        pages[tid] = {'file': slug(label) + '.html', 'label': label, 'sci': sci, 'n': n}
    for tid, p in pages.items():
        with open(os.path.join(ROOT, p['file']), 'w', encoding='utf-8') as f:
            f.write(PAGE.replace('{label}', p['label']).replace('{taxon}', str(tid)))
    with open(os.path.join(ROOT, 'ordre.html'), 'w', encoding='utf-8') as f:
        f.write(PAGE.replace('{label}', 'Ordre').replace('{taxon}', 'null'))
    with open(os.path.join(ROOT, 'app', 'pages.js'), 'w', encoding='utf-8') as f:
        f.write('// généré par generer_pages.py : une page par ordre observé\nwindow.PAGES = '
                + json.dumps(pages, ensure_ascii=False, indent=1) + ';\n')
    print(f'{len(pages)} pages créées :', ', '.join(sorted(p["file"] for p in pages.values())))


if __name__ == '__main__':
    main()
