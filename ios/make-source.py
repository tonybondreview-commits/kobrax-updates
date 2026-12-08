# Scrive sidestore.json (formato sorgente AltStore/SideStore) per l'IPA appena compilata.
import json, os, re, sys, datetime
root = os.path.dirname(os.path.abspath(__file__))
yml = open(os.path.join(root, 'project.yml')).read()
ver = re.search(r'MARKETING_VERSION:\s*"([^"]+)"', yml).group(1)
build = re.search(r'CURRENT_PROJECT_VERSION:\s*"([^"]+)"', yml).group(1)
notes = ''
try: notes = json.load(open(os.path.join(root, '..', 'version.json'))).get('notes', '')
except Exception: pass
size = os.path.getsize(os.path.join(root, 'KobraX.ipa'))
base = 'https://github.com/tonybondreview-commits/kobrax-updates'
raw = 'https://raw.githubusercontent.com/tonybondreview-commits/kobrax-updates/main'
src = {
  'name': 'Kobra X', 'identifier': 'it.alfajed.kobrax.source',
  'subtitle': 'App per la stampante Anycubic Kobra X',
  'sourceURL': raw + '/sidestore.json', 'tintColor': '#FF9F0A',
  'iconURL': raw + '/ios/KobraX/Assets.xcassets/AppIcon.appiconset/icon-1024.png',
  'apps': [{
    'name': 'Kobra X', 'bundleIdentifier': 'it.alfajed.kobrax', 'developerName': 'Alfajed',
    'subtitle': 'Stampa, controlla e prepara i modelli per la Kobra X',
    'localizedDescription': 'Controlla la Anycubic Kobra X dal cloud: stato, camera, ACE, slicing sul telefono e stampa.',
    'iconURL': raw + '/ios/KobraX/Assets.xcassets/AppIcon.appiconset/icon-1024.png',
    'tintColor': '#FF9F0A', 'category': 'utilities',
    'versions': [{
      'version': ver, 'buildVersion': build,
      'date': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
      'localizedDescription': notes or ('Versione ' + ver),
      'downloadURL': base + '/releases/download/ios-latest/KobraX.ipa',
      'size': size, 'minOSVersion': sys.argv[1] if len(sys.argv) > 1 else '15.0',
    }],
    'appPermissions': {'entitlements': [], 'privacy': {}},
  }],
  'news': [],
}
json.dump(src, open(os.path.join(root, '..', 'sidestore.json'), 'w'), ensure_ascii=False, indent=2)
print('sidestore.json', ver, build, size)
