# Plimail pour iOS

L'app SwiftUI (`Plimail/`) et PlimailKit (`PlimailKit/`, le client généré depuis `packages/contract/openapi.json`).
`xcodegen generate` écrit `Plimail.xcodeproj` (non commité) ; la CI (`.github/workflows/ios.yml`) construit l'app et
joue le test UI contre `MockServer/`.

## Installer sur son iPhone

1. `cp Local.xcconfig.example Local.xcconfig` : ce fichier n'est pas commité et `xcodegen generate` le garde.
2. Dans `Local.xcconfig`, mettez votre `DEVELOPMENT_TEAM` (Xcode › Réglages › Comptes, une Personal Team gratuite suffit).
3. Changez `PRODUCT_BUNDLE_IDENTIFIER` pour un identifiant à vous, un par équipe Apple.
4. `brew install xcodegen && xcodegen generate`, puis ouvrez `Plimail.xcodeproj` et choisissez votre iPhone.
5. Sur l'iPhone, la première fois : Réglages › Général › VPN et gestion de l'appareil › faire confiance au développeur.
6. Avec une Personal Team, l'app expire au bout de 7 jours : relancez-la depuis Xcode.
