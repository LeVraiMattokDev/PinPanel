# PinPanel

PinPanel est un panel d’hébergement open source et self-hosted piloté par des templates JSON. Il crée et contrôle de vrais conteneurs Docker sur la machine hôte.

L’interface n’invente jamais de données : quand l’agent ne répond pas, elle le dit et n’affiche aucune métrique, aucun log ni aucune action simulée.

## Prérequis

- Node.js 22.13 ou plus récent ;
- Docker Engine récent, accessible par l’utilisateur qui lance PinPanel ;
- `tar`, présent par défaut sur Linux et macOS.

## Démarrage

```bash
npm install
npm run doctor
npm run panel
```

Ouvrez ensuite `http://localhost:5173`. L’agent écoute uniquement sur `127.0.0.1:8787` par défaut. La carte de l’hôte doit afficher **Docker connecté**.

## Fonctionnalités

### Serveurs
- création depuis un template JSON : image, commande, variables, ports, fichiers initiaux, limites CPU/RAM, volume persistant, démarrage automatique ;
- start, stop, restart, kill, pause et reprise via Docker ;
- reconfiguration à chaud (nom, mémoire, CPU, port public, variables) : le conteneur est recréé, le volume est conservé ;
- suppression du conteneur, avec suppression optionnelle du volume ;
- refus d’un port déjà attribué à un autre serveur ou déjà occupé sur l’hôte, **avant** tout appel Docker ;
- métriques CPU, RAM, réseau et disque lues pour tous les conteneurs en un seul appel `docker stats`.

### Fichiers
- explorateur avec navigation dans les sous-dossiers, création de fichier et de dossier, renommage, suppression ;
- édition en ligne, upload et download ;
- détection des fichiers binaires (jamais renvoyés comme du texte) et des liens symboliques ;
- protection contre la traversée de chemins, y compris via lien symbolique sortant du volume.

### Backups
- archives `tar.gz` réelles du volume, listées avec leur taille et leur date ;
- restauration sûre : vérification de l’archive, extraction dans un dossier temporaire puis bascule atomique du volume, arrêt et redémarrage du conteneur ;
- téléchargement et suppression des archives ;
- rétention automatique par serveur via `PINPANEL_BACKUP_RETENTION`.

### Automatisation et journal
- tâches planifiées quotidiennes ou hebdomadaires (backup, start, stop, restart), activables et supprimables depuis l’interface, avec date de dernière exécution et dernière erreur ;
- journal d’audit persistant : créations, actions, backups, restaurations, modifications de fichiers, tâches planifiées.

### Templates
- registre lu depuis `templates/`, avec cache court et tolérance : un fichier invalide est ignoré et signalé, il ne casse plus le registre ;
- import, édition, export et suppression (refusée si un serveur l’utilise encore).

## API locale

L’API est disponible sur `http://127.0.0.1:8787/api`.

| Méthode | Route | Rôle |
| --- | --- | --- |
| `GET` | `/api/status` | état de l’agent, de Docker et de l’hôte |
| `GET` | `/api/activity?limit=` | journal d’audit |
| `GET` `POST` | `/api/templates` | lister, créer ou remplacer un template |
| `DELETE` | `/api/templates/:id` | supprimer un template inutilisé |
| `GET` `POST` | `/api/servers` | lister ou créer un serveur |
| `GET` `PATCH` `DELETE` | `/api/servers/:id` | détail, reconfiguration, suppression (`?files=delete`) |
| `POST` | `/api/servers/:id/action` | `start`, `stop`, `restart`, `kill`, `pause`, `unpause` |
| `GET` | `/api/servers/:id/logs?tail=` | logs Docker horodatés |
| `POST` | `/api/servers/:id/command` | console définie par le template |
| `GET` `PUT` `DELETE` | `/api/servers/:id/files` | lire/écrire/supprimer dans le volume (`?download=1`) |
| `POST` | `/api/servers/:id/files/directory` | créer un dossier |
| `POST` | `/api/servers/:id/files/rename` | renommer ou déplacer |
| `GET` | `/api/backups` | lister les archives |
| `POST` | `/api/servers/:id/backups` | créer une archive |
| `POST` `DELETE` | `/api/backups/:name/restore`, `/api/backups/:name` | restaurer ou supprimer |
| `GET` | `/api/backups/:name/download` | télécharger une archive |
| `GET` `POST` | `/api/schedules` | lister ou créer une tâche |
| `PATCH` `DELETE` | `/api/schedules/:id` | activer/désactiver ou supprimer |

Exemple de tâche quotidienne :

```json
{"serverId":1,"action":"backup","time":"03:30","dayOfWeek":null,"enabled":true}
```

## Sécurité et accès distant

Sans configuration, l’agent refuse les clients non locaux et les origines autres que localhost. Le jeton est comparé à temps constant, les requêtes mutantes sont limitées en débit et les corps de requête sont plafonnés.

Pour l’exposer derrière un reverse proxy TLS :

```bash
PINPANEL_HOST=0.0.0.0 \
PINPANEL_TOKEN='une-longue-valeur-aleatoire' \
PINPANEL_UI_ORIGIN='https://panel.example.com' \
npm run panel
```

`PINPANEL_UI_ORIGIN` accepte plusieurs origines séparées par des virgules. Le jeton se saisit dans **Paramètres** depuis l’interface ; il est conservé dans le stockage local du navigateur. Ne publiez jamais directement le socket Docker ni le port 8787 sans authentification et TLS. `npm run doctor` refuse une exposition réseau sans jeton.

### Variables d’environnement

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `PINPANEL_HOST` | `127.0.0.1` | interface d’écoute de l’agent |
| `PINPANEL_PORT` | `8787` | port de l’agent |
| `PINPANEL_TOKEN` | — | jeton `Bearer` exigé pour toute requête |
| `PINPANEL_UI_ORIGIN` | — | origines autorisées, séparées par des virgules |
| `PINPANEL_DATA_DIR` | `./data` | état, volumes et backups |
| `PINPANEL_TEMPLATE_DIR` | `./templates` | registre de templates |
| `PINPANEL_DOCKER_BIN` | `docker` | binaire Docker à utiliser |
| `PINPANEL_BACKUP_RETENTION` | `0` | archives conservées par serveur (0 = illimité) |
| `NEXT_PUBLIC_PINPANEL_API` | `http://127.0.0.1:8787` | adresse de l’agent utilisée par l’interface |

## Templates

Les définitions sont dans `templates/` et validées par l’agent. Minecraft, Node.js, Python et un serveur HTTP générique BusyBox sont fournis. Le moteur ne contient aucune branche spécifique à un type de serveur : image, commande, ports, variables, fichiers initiaux (`seedFiles`), volume, ressources, console et mise à jour proviennent du JSON.

## Architecture

```
agent/     serveur HTTP local et moteur Docker
  lib.mjs        utilitaires, validation, DockerEngine
  store.mjs      état durable, journal d’audit, écritures sérialisées
  templates.mjs  registre de templates
  servers.mjs    cycle de vie des serveurs
  files.mjs      accès au volume
  backups.mjs    archives et restauration
  schedules.mjs  planificateur
  http.mjs       routage, authentification, CORS, limitation de débit
  api.mjs        table des routes
lib/       client d’API typé et store de données de l’interface
components/pinpanel/  composants de l’interface
```

## Tests

```bash
npm run check   # lint + typecheck + tests
```

Les tests couvrent la validation des templates, la protection des chemins (y compris liens symboliques), la traduction des états Docker, le routeur, l’authentification, la limitation de débit, le planificateur, et l’API complète avec un moteur Docker simulé et persistant.

## Licence

MIT
