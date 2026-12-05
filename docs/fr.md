# Obsidian pour Gladys Assistant (non officiel)

La note quotidienne de votre coffre Obsidian au tableau de bord de Gladys, et du texte ajouté à une note
de votre choix depuis vos scènes. Connecteur non officiel, sans lien avec Obsidian.

Obsidian et son logo sont des marques de Dynalist Inc. ; intégration non officielle, non affiliée ni
approuvée par Dynalist Inc.

> **Jamais testé avec un vrai Obsidian.** Construit d'après la documentation du plugin Local REST API et
> testé contre de faux serveurs faits d'après elle. Vos retours sont les bienvenus sur le forum.

## Ce qu'il faut

- Obsidian **bureau**, ouvert sur un PC de votre réseau (le plugin ne tourne que si Obsidian est ouvert).
- Le plugin communautaire **Local REST API** (version 5.6 ou plus), activé.
- Pour la note du jour : le plugin communautaire **Local REST API - Periodic Notes**, et le plugin intégré
  « Notes quotidiennes » (ou le plugin communautaire « Periodic Notes ») configuré.

## Réglage du plugin

1. Obsidian → Paramètres → Plugins communautaires → Parcourir : installez et activez « Local REST API »
   (et « Local REST API - Periodic Notes »).
2. Paramètres → Local REST API : copiez la **clé d'API**.
3. Par défaut, le plugin ne répond qu'au PC lui-même (127.0.0.1). Dans ses réglages avancés, mettez
   l'**adresse d'écoute** (binding host) à `0.0.0.0` (ou l'IP du PC) pour que Gladys le joigne, et gardez
   le port HTTPS (27124). Ouvrez ce port dans le pare-feu du PC pour votre réseau local seulement.
4. Laissez le serveur HTTP non sécurisé désactivé : l'intégration ne parle qu'en HTTPS.

## Configuration dans Gladys

| Champ                                | Quoi mettre                                                                                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Adresse du PC où tourne Obsidian     | Son IP sur votre réseau, par ex. `192.168.1.20`                                                                                                 |
| Port HTTPS du plugin                 | 27124 sauf changement                                                                                                                           |
| Clé d'API du plugin                  | La clé copiée à l'étape 2. Gardée par Gladys dans sa base, jamais réaffichée, envoyée seulement au plugin, après vérification de son certificat |
| Note des ajouts                      | La seule note où l'intégration écrit, par ex. `Inbox/Gladys.md`. Elle doit déjà exister : l'intégration ne crée aucune note. Vide : aucun ajout |
| Texte ajouté                         | Élément de liste (`- texte`), tâche (`- [ ] texte`) ou ligne simple                                                                             |
| Ajouts par 24 heures au plus         | 50 par défaut (1 à 500), sur 24 heures glissantes                                                                                               |
| Empreinte du certificat (facultatif) | Voir « Le certificat » ci-dessous                                                                                                               |

Cliquez ensuite sur **Tester la connexion** : le test vérifie le certificat, la clé, la note des ajouts
et la note du jour, et n'écrit rien.

## Le certificat

Le plugin crée sa propre autorité de certificat sur votre PC. La première fois, l'intégration lit cette
autorité auprès du plugin (sans envoyer la clé), vérifie que le certificat de la connexion est signé par
elle et que l'adresse répond comme le plugin Local REST API (toujours sans la clé), et la garde dans son
dossier `/data`. La clé ne part qu'une fois cette sauvegarde réussie, puis seulement sur une connexion
vérifiée par cette autorité ; le renouvellement annuel du certificat du plugin continue de fonctionner.

**Premier usage** : ce qui répond à l'adresse la première fois est approuvé. Sur un réseau dont vous
n'êtes pas sûr, saisissez d'abord l'empreinte (ci-dessous). Dans tous les cas, le statut « Connecté » et
le résultat du bouton de test affichent l'empreinte SHA-256 de l'autorité épinglée : comparez-la avec
celle du plugin.

Pour lire l'empreinte du plugin, sur le PC où tourne Obsidian, enregistrez
`https://127.0.0.1:27124/obsidian-local-rest-api.crt` (le navigateur avertit sur le certificat : c'est
celui du plugin), puis lancez `openssl x509 -in obsidian-local-rest-api.crt -noout -fingerprint -sha256`
(macOS, Linux, Git Bash), ou dans PowerShell
`(New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 "obsidian-local-rest-api.crt").GetCertHashString("SHA256")`.
Mêmes chiffres hexadécimaux, aux deux-points près.

**Empreinte du certificat (facultatif)** : remplie, seule l'autorité de cette empreinte est acceptée, dès
la première connexion ; rien n'est appris tout seul. Si vous régénérez le certificat dans Obsidian (ou
visez un autre PC), l'intégration le refuse et affiche dans son statut l'empreinte de la nouvelle
autorité : vérifiez-la, puis saisissez-la ici pour l'accepter. Si `/data` est un jour endommagé,
l'autorité n'est pas non plus ré-acceptée toute seule : saisissez son empreinte. Un certificat refusé
n'est pas réessayé tout seul : enregistrez la configuration ou cliquez sur le bouton de test.

## Widget « Note Obsidian du jour »

La note du jour : son titre, le nombre de tâches ouvertes et faites, son texte (sans l'en-tête YAML) et ses
tâches ouvertes (`- [ ]`, dix lignes au plus : au-delà, neuf et le nombre des autres). Quand une note des ajouts est choisie, un bouton **Ajouter à la
note** ouvre un formulaire (Gladys 5.2 ou plus) qui ajoute une ligne à cette note. Afficher le widget
n'écrit rien ; une note du jour pas encore créée est affichée absente, jamais créée. Une lecture de moins d'une minute est réutilisée (un
ajout depuis Gladys la fait relire).

## Actions de scène

- **Ajouter du texte à la note Obsidian** : ajoute le texte à la fin de la note de la configuration (2000
  caractères au plus, retours à la ligne changés en espaces pour un élément de liste ou une tâche).
  Sorties `status` (`appended`, ou `unconfirmed` quand le texte est parti sans réponse : il a pu être
  écrit, et il n'est pas renvoyé) et `remaining_today`. L'action échoue quand rien n'a été écrit : note
  absente, plafond atteint, Obsidian injoignable, clé refusée.
- **Lire la note Obsidian du jour** : sorties `exists`, `path`, `content` (2000 caractères au plus),
  `open_tasks` et `next_task`. Quand la note du jour n'existe pas encore, `exists` est faux et les autres
  sont vides. Nécessite l'extension Periodic Notes.

## Limites et protections

- **Plafond** : chaque ajout est compté avant de partir et gardé dans `/data` ; au-delà du plafond sur 24
  heures glissantes, les ajouts sont refusés. Tant que `/data` ne peut pas garder le compte (plus lent
  qu'1 s, écriture en échec, ou illisible), 2 ajouts par 24 heures au plus ; après un `/data` endommagé,
  de même pendant 24 heures. Tant que `/data` est illisible, l'autorité du certificat ne peut pas être
  gardée : rien n'est envoyé, sauf si l'empreinte du certificat est saisie (alors ces 2 ajouts au plus).
- **Clé refusée** : quand le plugin dit que la clé est fausse, plus rien n'est envoyé avec elle, même
  après un redémarrage, jusqu'à l'enregistrement d'une autre clé ou un test réussi.
- **Pause** : si le plugin demande d'attendre (trop de mauvaises clés depuis cette adresse), chaque appel
  attend le temps donné (1 minute à 6 heures), même après un redémarrage.
- En arrière-plan, l'intégration vérifie seulement l'état du plugin toutes les 5 minutes (pas tant que
  la clé est refusée ou que le certificat attend votre accord).

## Dépannage

- _Obsidian est injoignable_ : Obsidian fermé, PC en veille, adresse d'écoute restée sur 127.0.0.1, ou
  pare-feu.
- _Quelque chose répond à cette adresse, mais pas le plugin Local REST API_ : mauvais port.
- _La note du jour nécessite le plugin « Local REST API - Periodic Notes »_ : installez cette extension.
- _Les notes quotidiennes ne sont pas activées_ : activez le plugin intégré « Notes quotidiennes » (ou
  « Periodic Notes »).
