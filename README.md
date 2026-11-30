# JsMyData

Administration web de bases **MySQL / MariaDB**, **PostgreSQL** et **SQLite**, avec l'expérience utilisateur de phpMyAdmin, sur une pile 100 % JavaScript : **React** côté client, **Express** (Node.js) côté serveur. Aucun PHP requis.

> État : **lots 0 à 5**. Connexion (cookie, config, http, signon, serveur libre), navigation, Parcourir avec édition en ligne, Insérer / Modifier / Copier / Supprimer, Rechercher (table et base), éditeur SQL multi-instructions et console ; création et modification de bases, schémas, tables, colonnes, index, clés étrangères et vues, onglets Opérations (renommer, copier, déplacer, maintenance, vider, supprimer), avec aperçu du SQL avant exécution ; import et export dans tous les formats de phpMyAdmin ; administration du serveur (état, surveillance, conseiller, processus, variables, comptes et privilèges, rôles et RLS PostgreSQL, réplication, moteurs, extensions, journaux binaires, PRAGMA SQLite), pour les trois moteurs ; fonctions avancées : routines, événements, déclencheurs, partitions, concepteur, requête par l'exemple, suivi, colonnes centrales, signets, favoris, graphiques, transformations, normalisation, double authentification, paramètres utilisateur, thèmes et assistant de configuration.

Sous SQLite, les modifications que `ALTER TABLE` ne permet pas (type, contrainte, clé étrangère) passent par une reconstruction de la table dans une transaction, clés étrangères vérifiées avant validation.

## Installation sur un serveur (une commande)

Sur un serveur Linux (Debian, Ubuntu, RHEL, Rocky, Alma, Fedora, openSUSE, Alpine) :

```bash
curl -fsSL https://raw.githubusercontent.com/nekogawayukimi/jsmydata/main/scripts/install.sh | sudo bash
```

Avec un nom de domaine, nginx et un certificat HTTPS Let's Encrypt (l'adresse e-mail vaut acceptation des conditions de Let's Encrypt) :

```bash
curl -fsSL https://raw.githubusercontent.com/nekogawayukimi/jsmydata/main/scripts/install.sh \
  | sudo bash -s -- --domain db.exemple.fr --email admin@exemple.fr
```

Le script installe Node.js 22 (binaire officiel vérifié par SHA-256, dans `/opt/jsmydata/node`, sans toucher au Node.js du système), compile JsMyData dans `/opt/jsmydata/app`, crée l'utilisateur système `jsmydata`, la configuration `/etc/jsmydata/jsmydata.config.json` (clé de chiffrement aléatoire, serveurs locaux détectés au démarrage), les données `/var/lib/jsmydata` et le service systemd `jsmydata`, puis affiche l'adresse d'accès.

| Option                  | Effet                                                                         |
| ----------------------- | ----------------------------------------------------------------------------- |
| `--domain <nom>`        | nginx en proxy inverse (+ HTTPS avec `--email <adresse>`)                     |
| `--port <n>`            | port de JsMyData (8080)                                                       |
| `--local`               | écoute sur 127.0.0.1 uniquement (accès par tunnel SSH)                        |
| `--create-admin`        | crée le compte MySQL/MariaDB `jsmydata_admin` (mot de passe affiché une fois) |
| `--branch <nom>`        | branche ou tag à installer                                                    |
| `--no-firewall`         | ne modifie pas ufw / firewalld                                                |
| `--update`              | met à jour l'application ; configuration et données conservées                |
| `--uninstall [--purge]` | désinstalle (`--purge` : supprime aussi la configuration et les données)      |

Sous Debian et Ubuntu, `root` MySQL s'authentifie souvent par socket, sans mot de passe : utilisez `--create-admin` pour disposer d'un compte d'administration utilisable dans JsMyData.

## Démarrage rapide (sans configuration)

```bash
git clone https://github.com/nekogawayukimi/jsmydata.git
cd jsmydata
npm install
npm run build
npm start            # ou : node apps/server/dist/cli.js
```

Ouvrez <http://127.0.0.1:8080> et connectez-vous avec un compte existant du SGBD.

Sans fichier de configuration, JsMyData :

| Paramètre          | Valeur par défaut                                                                                                 |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Écoute             | `127.0.0.1:8080` (accès local uniquement)                                                                         |
| MySQL / MariaDB    | socket détecté (`/var/run/mysqld/mysqld.sock`, `/tmp/mysql.sock`, Homebrew, MAMP, XAMPP…), sinon `127.0.0.1:3306` |
| PostgreSQL         | proposé s'il répond sur son socket ou `127.0.0.1:5432`                                                            |
| SQLite             | fichiers `.sqlite`, `.sqlite3`, `.db` du dossier de lancement                                                     |
| Authentification   | `cookie` : identifiants saisis à la connexion, chiffrés en session (AES-256-GCM)                                  |
| Clé de chiffrement | générée au premier lancement dans `~/.jsmydata/secret` (droits 600)                                               |
| Thème              | jmd-default, mode **Automatique** (clair ou sombre selon le système)                                              |

JsMyData refuse de démarrer s'il doit écouter au-delà de la machine locale sans configuration explicite.

Derrière un gestionnaire de processus (PM2, Uxsagi…), utilisez `npm run start:local` : le script installe les dépendances et recompile si nécessaire, puis lance le serveur (`node scripts/start-local.mjs --port 4820`).

## Import et export

- **Export** (serveur, base, table, ou résultat d'une requête) : SQL natif par moteur (dump MySQL au format phpMyAdmin ; PostgreSQL avec types énumérés, séquences et clés étrangères ajoutées après les données ; SQLite), CSV, CSV pour Excel, JSON, XML, YAML, LaTeX, OpenDocument tableur et texte, Word, PDF, Texy!, MediaWiki, tableau PHP, tableau JavaScript, CodeGen (TypeScript, Prisma, Sequelize). Méthode rapide ou personnalisée, modèle de nom de fichier, jeu de caractères, compression gzip ou zip, un fichier par table, affichage en texte ou enregistrement sur le serveur (`SaveDir`).
- **Import** : SQL, CSV, OpenDocument tableur, XML, MediaWiki ; fichiers gzip, bzip2 ou zip détectés automatiquement ; fichiers du dossier serveur (`UploadDir`). Au niveau base, CSV, ODS, XML et MediaWiki créent les tables avec détection des types.
- Les deux sens fonctionnent en flux : l'export lit les tables par lots et compresse au fil de l'eau ; l'import découpe le script pendant la lecture. Une tâche d'import affiche sa progression en temps réel, peut être annulée et, en cas d'erreur, indique la requête fautive et sa position pour reprendre (« ignorer les N premières requêtes »).

| Directive         | Rôle                                                     |
| ----------------- | -------------------------------------------------------- |
| `SaveDir`         | Dossier où l'export peut enregistrer ses fichiers        |
| `UploadDir`       | Dossier dont l'import peut lire les fichiers             |
| `UploadMaxSizeMb` | Taille maximale d'un fichier téléversé (2048 par défaut) |
| `TempDir`         | Dossier des fichiers téléversés en cours d'import        |

## Configuration

Copiez `jsmydata.config.example.json` en `jsmydata.config.json` (ou `.yaml`). Les noms de directives reprennent ceux de phpMyAdmin (`Servers`, `auth_type`, `AllowRoot`, `AllowNoPassword`, `hide_db`, `only_db`, `LoginCookieValidity`…).

Options de la ligne de commande : `jsmydata --config fichier --host 127.0.0.1 --port 8080`.

Variables d'environnement (les alias `PMA_*` de l'image phpmyadmin sont acceptés) :

| Variable                                                           | Rôle                                        |
| ------------------------------------------------------------------ | ------------------------------------------- |
| `JSMYDATA_HOST` / `PMA_HOST`                                       | hôte du SGBD                                |
| `JSMYDATA_PORT` / `PMA_PORT`                                       | port du SGBD                                |
| `JSMYDATA_ENGINE`                                                  | `mysql` (défaut), `postgres` ou `sqlite`    |
| `JSMYDATA_USER` / `PMA_USER`, `JSMYDATA_PASSWORD` / `PMA_PASSWORD` | connexion automatique (`auth_type: config`) |
| `JSMYDATA_SECRET`                                                  | clé de chiffrement des sessions             |
| `JSMYDATA_LISTEN_HOST`, `JSMYDATA_LISTEN_PORT`                     | adresse et port d'écoute                    |
| `JSMYDATA_SQLITE_DIR`                                              | dossier autorisé pour les fichiers SQLite   |
| `JSMYDATA_COLOR_MODE`                                              | `auto`, `light` ou `dark`                   |

## Docker

```bash
docker build -f docker/Dockerfile -t jsmydata/jsmydata .
docker run -p 8080:8080 -e JSMYDATA_HOST=host.docker.internal jsmydata/jsmydata
```

## Développement

```bash
npm install
npm run dev:server   # API sur http://127.0.0.1:8080 (rechargement automatique)
npm run dev:web      # client Vite sur http://127.0.0.1:5173, /api relayé vers 8080
npm test             # tests unitaires et d'intégration
npm run lint && npm run typecheck
```

Tests sur de vrais serveurs (lancés automatiquement en CI) :

```bash
JSMYDATA_TEST_PG=postgres://postgres:mdp@127.0.0.1:5432/postgres \
JSMYDATA_TEST_MYSQL=mysql://root:mdp@127.0.0.1:3306 npm test
```

### Organisation

```
apps/web/          client React (Vite, React Router, TanStack Query, i18next)
apps/server/       API Express (sessions, CSRF, configuration, détection locale)
packages/shared/   types de l'API partagés client / serveur
packages/sql/      couche dialecte : MySQL/MariaDB (mysql2), PostgreSQL (pg), SQLite (better-sqlite3)
docker/            image de production
```

Chaque moteur implémente l'interface `Dialect` de `packages/sql` (connexion, introspection, échappement, capacités). Le client masque les onglets que le moteur ne supporte pas.

## Feuille de route

| Lot                   | Contenu                                                                                                                  | État         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------ |
| 0. Socle              | Monorepo, CI, couche dialecte, connexion, sessions, navigation, thème clair/sombre, configuration prête à l'emploi, i18n | **fait**     |
| 1. Données            | Parcourir, édition en ligne, Insérer, Rechercher, éditeur SQL, console                                                   | **fait**     |
| 2. Structure          | Création / modification de bases, tables, colonnes, index, clés, vues                                                    | **fait** (1) |
| 3. Import / export    | Tous les formats, dumps natifs, export Tableau PHP et Tableau JS                                                         | **fait** (2) |
| 4. Administration     | Comptes, privilèges, état, variables, réplication, processus                                                             | **fait** (3) |
| 5. Fonctions avancées | Stockage de configuration, concepteur, suivi, colonnes centrales, 2FA…                                                   | **fait** (4) |

(1) Restent du périmètre phpMyAdmin pour la structure : partitions, statistiques de base, séquences PostgreSQL, normalisation, « Proposer une structure », vérification de l'intégrité référentielle, colonnes centrales (lot 5).
(2) Restent : modèles d'export (stockage de configuration, lot 5), import ESRI Shapefile et CSV par LOAD DATA, export PDF limité aux caractères latins.
(3) Restent : groupes d'utilisateurs, analyse des journaux lent et général dans la surveillance, import / export de la disposition des graphiques.
(4) Le stockage de configuration est un fichier JSON local (`ConfigStorage`, défaut `~/.jsmydata/storage.json`) plutôt que des tables `pma__*` : il sert aux trois moteurs sans utilisateur de contrôle. Le suivi enregistre les modifications faites depuis JsMyData. Restent : pages PDF du concepteur, transformations de saisie et externes, double authentification par clé matérielle (FIDO).

## Fonctions avancées

| Fonction                   | Où                                                                                                               |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Routines, événements       | onglets de la base : création, modification, exécution (paramètres OUT), export ; planificateur MySQL            |
| Déclencheurs               | onglets base et table ; PostgreSQL : fonction de déclencheur, UPDATE OF, WHEN, activation                        |
| Partitions                 | Structure de la table : RANGE / LIST / HASH / KEY (MySQL), partitions déclaratives (PostgreSQL), actions         |
| Concepteur                 | schéma déplaçable, relations, création / suppression de clés étrangères, disposition enregistrée, export SVG     |
| Requête                    | requête par l'exemple : critères ET / OU, fonctions, tri, jointures déduites des clés, recherches enregistrées   |
| Suivi                      | versions par table, journal DDL / DML, rapport filtrable, export SQL                                             |
| Colonnes centrales         | colonnes de référence par base, ajout depuis une table                                                           |
| Signets, favoris, récentes | onglet SQL (signets privés ou partagés) ; panneau de navigation                                                  |
| Graphiques                 | résultats SQL : colonnes, barres, courbes, aires, secteurs, nuage de points ; export SVG                         |
| Transformations            | Structure → Transformations d'affichage : lien, image, date, sous-chaîne, JSON, IPv4…                            |
| Normalisation              | Structure → Normaliser : clé primaire, vérification d'une dépendance, décomposition                              |
| Paramètres                 | onglet du serveur : thème, langue, mode de couleur, préférences, import / export, double authentification (TOTP) |
| Thèmes                     | jmd-default, jmd-original, jmd-metro, jmd-bootstrap, chacun en clair et en sombre                                |
| Assistant de configuration | `/setup` : configuration par défaut, ou `SetupEnabled: true` depuis le serveur lui-même                          |

## Administration

| Moteur          | Fonctions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MySQL / MariaDB | État (trafic, connexions), processus (arrêt, annulation, rafraîchissement automatique), statistiques des requêtes, variables d'état, surveillance temps réel, conseiller ; variables (SET GLOBAL / SESSION / PERSIST) ; comptes : création, privilèges globaux, par base, par table, par colonne et par routine, rôles, mot de passe, verrouillage, expiration, limites, SSL, copie, export des GRANT ; réplication source et réplica ; moteurs, extensions, jeux de caractères, journaux binaires |
| PostgreSQL      | Activité (pg_stat_activity), statistiques par base, surveillance, conseiller ; réglages (ALTER SYSTEM, SET) ; rôles, appartenances, droits sur bases, schémas, tables et colonnes ; sécurité au niveau des lignes (politiques) ; extensions par base ; réplication physique et logique (publications, abonnements) ; VACUUM de base                                                                                                                                                                |
| SQLite          | Fichier, intégrité, clés étrangères, VACUUM, ANALYZE, optimize, point de contrôle WAL ; PRAGMA ; options de compilation et fonctions                                                                                                                                                                                                                                                                                                                                                               |

## Licence

À définir en fin de projet.
