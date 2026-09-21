# PinPanel

PinPanel est une première version interactive d’un panel d’hébergement open source et self-hosted, conçu autour de templates JSON portables plutôt que de types de serveurs codés en dur.

## Fonctionnalités de la V1

- dashboard hôte avec CPU, mémoire, disque, réseau et santé système ;
- cycle de vie des serveurs : start, stop, restart et kill ;
- console interactive, explorateur/éditeur de fichiers et contrôles d’upload ;
- ports, variables d’environnement, limites de ressources, backups et tâches planifiées ;
- import, édition et export de templates JSON ;
- templates d’exemple Minecraft, Node.js, Python et générique ;
- persistance locale des serveurs créés pour faciliter les tests de l’interface.

## Démarrage

```bash
npm install
npm run dev
```

L’interface est disponible sur `http://localhost:5173`.

## Architecture

La V1 sépare déjà la surface d’administration du format de template. Les définitions sont dans `templates/`, validables avec `templates/schema.json`. Le moteur d’exécution hôte pourra implémenter la même interface pour Docker ou Podman sans modifier les vues ni ajouter de logique liée à un serveur précis.

La prévisualisation incluse simule l’agent hôte dans le navigateur afin que chaque parcours puisse être testé sans accès au socket Docker. Elle constitue une base propre pour brancher ensuite un agent local privilégié, une API WebSocket pour la console et un stockage SQLite.

## Licence

MIT
