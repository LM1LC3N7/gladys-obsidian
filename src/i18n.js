// -----------------------------------------------------------------------------
// Runtime texts shown in Gladys (connection status, action results, widget).
// Every text is a { en, fr } object: Gladys picks the user's language. No
// text ever carries the API key; a fingerprint of a certificate is public.
// -----------------------------------------------------------------------------

const FIELD_LABELS = {
  host: { en: 'Address of the PC running Obsidian', fr: 'Adresse du PC où tourne Obsidian' },
  api_key: { en: 'API key', fr: 'Clé d’API' },
  note_path: { en: 'Note for the appends', fr: 'Note des ajouts' },
  cert_fingerprint: { en: 'Certificate fingerprint', fr: 'Empreinte du certificat' },
};
const labels = (keys, lang) => keys.map((k) => FIELD_LABELS[k]?.[lang] ?? k).join(', ');
const minutes = (ms) => Math.max(1, Math.ceil(ms / 60_000));

export const T = {
  notConfigured: {
    en: 'Fill in the address of the PC running Obsidian and the API key of the Local REST API plugin (Obsidian: Settings → Local REST API).',
    fr: 'Renseignez l’adresse du PC où tourne Obsidian et la clé d’API du plugin Local REST API (Obsidian : Paramètres → Local REST API).',
  },
  invalid: (keys) => ({
    en: `Check these fields: ${labels(keys, 'en')}.`,
    fr: `Vérifiez ces champs : ${labels(keys, 'fr')}.`,
  }),
  waitingData: {
    en: 'Waiting for /data (unreadable for now, read again every 10 s): nothing is sent until then, unless you type the certificate fingerprint (then 2 appends per 24 h at most).',
    fr: 'En attente de /data (illisible pour l’instant, relu toutes les 10 s) : rien n’est envoyé d’ici là, sauf si vous saisissez l’empreinte du certificat (alors 2 ajouts par 24 h au plus).',
  },
  ok: (version, fp) => ({
    en: `Connected to Obsidian (Local REST API ${version ?? '?'}). Pinned certificate authority: ${fp ?? '?'} (compare it with the plugin's, see the documentation).`,
    fr: `Connecté à Obsidian (Local REST API ${version ?? '?'}). Autorité de certificat épinglée : ${fp ?? '?'} (comparez-la avec celle du plugin, voir la documentation).`,
  }),
  badKey: {
    en: 'The plugin refused the API key: copy it again from Obsidian (Settings → Local REST API) and save the configuration. Nothing more is sent until then.',
    fr: 'Le plugin a refusé la clé d’API : recopiez-la depuis Obsidian (Paramètres → Local REST API) et enregistrez la configuration. Plus rien n’est envoyé d’ici là.',
  },
  paused: (ms) => ({
    en: `The plugin asked to wait (too many wrong keys from this address): paused for ${minutes(ms)} min.`,
    fr: `Le plugin a demandé d’attendre (trop de mauvaises clés depuis cette adresse) : en pause pour ${minutes(ms)} min.`,
  }),
  unreachable: (code) => ({
    en: `Obsidian is unreachable (${code}): is Obsidian open on that PC, the plugin enabled and listening on an address Gladys can reach? Checked again every 5 min.`,
    fr: `Obsidian est injoignable (${code}) : Obsidian est-il ouvert sur ce PC, le plugin activé et à l’écoute sur une adresse que Gladys peut joindre ? Nouvel essai toutes les 5 min.`,
  }),
  notPlugin: {
    en: 'Something answers at this address, but not the Local REST API plugin of Obsidian (check the port, 27124 by default).',
    fr: 'Quelque chose répond à cette adresse, mais pas le plugin Local REST API d’Obsidian (vérifiez le port, 27124 par défaut).',
  },
  pluginError: (message) => ({
    en: `The plugin answered an error: ${message}.`,
    fr: `Le plugin a répondu une erreur : ${message}.`,
  }),
  tlsChanged: (seen) => ({
    en: `The certificate of the plugin changed: nothing was sent. If you regenerated it in Obsidian, type the fingerprint of its new authority in “Certificate fingerprint”: ${seen ?? 'unknown'}.`,
    fr: `Le certificat du plugin a changé : rien n’a été envoyé. Si vous l’avez régénéré dans Obsidian, saisissez l’empreinte de sa nouvelle autorité dans « Empreinte du certificat » : ${seen ?? 'inconnue'}.`,
  }),
  tlsExpired: {
    en: 'The certificate of the plugin is expired or not valid yet: nothing was sent. Check the date of the PC and of Gladys, or let Obsidian renew it (restart Obsidian).',
    fr: 'Le certificat du plugin est expiré ou pas encore valide : rien n’a été envoyé. Vérifiez la date du PC et de Gladys, ou laissez Obsidian le renouveler (redémarrez Obsidian).',
  },
  tooLarge: {
    en: 'The note is too large to be read (1 MB at most): nothing was written.',
    fr: 'La note est trop grande pour être lue (1 Mo au plus) : rien n’a été écrit.',
  },
  pinLost: (seen) => ({
    en: `/data was damaged: the certificate of the plugin is not trusted again on its own. Check and type in “Certificate fingerprint” the fingerprint of its authority: ${seen ?? 'unknown'}.`,
    fr: `/data était endommagé : le certificat du plugin n’est pas ré-approuvé tout seul. Vérifiez et saisissez dans « Empreinte du certificat » l’empreinte de son autorité : ${seen ?? 'inconnue'}.`,
  }),
  typedMismatch: (seen) => ({
    en: `The certificate authority of the plugin is not the one of the fingerprint typed (seen: ${seen}): nothing was sent.`,
    fr: `L’autorité du certificat du plugin n’est pas celle de l’empreinte saisie (vue : ${seen}) : rien n’a été envoyé.`,
  }),
  leafNotSigned: {
    en: 'The certificate presented at this address is not signed by the authority the plugin serves: nothing was sent.',
    fr: 'Le certificat présenté à cette adresse n’est pas signé par l’autorité que sert le plugin : rien n’a été envoyé.',
  },
  pinNotSaved: {
    en: 'The certificate of the plugin could not be kept in /data: nothing was sent. Retrying at the next check.',
    fr: 'Le certificat du plugin n’a pas pu être gardé dans /data : rien n’a été envoyé. Nouvel essai à la prochaine vérification.',
  },
  // --- Actions -----------------------------------------------------------------------
  noNote: {
    en: 'No note is chosen for the appends: fill in “Note for the appends” in the configuration.',
    fr: 'Aucune note n’est choisie pour les ajouts : renseignez « Note des ajouts » dans la configuration.',
  },
  noteMissing: (path) => ({
    en: `The note “${path}” does not exist in the vault: create it in Obsidian first (the integration never creates one). Nothing was written.`,
    fr: `La note « ${path} » n’existe pas dans le coffre : créez-la d’abord dans Obsidian (l’intégration n’en crée jamais). Rien n’a été écrit.`,
  }),
  emptyText: { en: 'No text to append.', fr: 'Aucun texte à ajouter.' },
  tooLong: (max) => ({
    en: `Text too long (${max} characters at most): nothing was written.`,
    fr: `Texte trop long (${max} caractères au plus) : rien n’a été écrit.`,
  }),
  cap: (cap, waitMs) => ({
    en: `Cap reached: ${cap} appends per 24 h. Next one possible in ${minutes(waitMs)} min. Nothing was written.`,
    fr: `Plafond atteint : ${cap} ajouts par 24 h. Prochain possible dans ${minutes(waitMs)} min. Rien n’a été écrit.`,
  }),
  backup: (budget) => ({
    en: `/data cannot keep the count of the appends right now: ${budget} appends per 24 h at most until it can. Nothing was written.`,
    fr: `/data ne peut pas garder le compte des ajouts pour l’instant : ${budget} ajouts par 24 h au plus d’ici là. Rien n’a été écrit.`,
  }),
  notSent: (code) => ({
    en: `Obsidian could not be reached (${code}): nothing was written.`,
    fr: `Obsidian n’a pas pu être joint (${code}) : rien n’a été écrit.`,
  }),
  rejected: (message) => ({
    en: `The plugin refused the append (${message}): nothing was written.`,
    fr: `Le plugin a refusé l’ajout (${message}) : rien n’a été écrit.`,
  }),
  unconfirmed: {
    en: 'Sent, without confirmation: the text may have been written. It is not sent again.',
    fr: 'Envoyé, sans confirmation : le texte a pu être écrit. Il n’est pas renvoyé.',
  },
  appended: (path) => ({ en: `Added to “${path}”.`, fr: `Ajouté à « ${path} ».` }),
  noExtension: {
    en: 'The daily note needs the Obsidian plugin “Local REST API - Periodic Notes” next to Local REST API.',
    fr: 'La note du jour nécessite le plugin Obsidian « Local REST API - Periodic Notes » à côté de Local REST API.',
  },
  dailyDisabled: {
    en: 'Daily notes are not enabled in Obsidian (core plugin “Daily notes” or community plugin “Periodic Notes”).',
    fr: 'Les notes quotidiennes ne sont pas activées dans Obsidian (plugin intégré « Notes quotidiennes » ou plugin « Periodic Notes »).',
  },
  testOk: ({ version, fp, note, daily }) => ({
    en: `Obsidian answers (Local REST API ${version ?? '?'}), API key accepted. Pinned certificate authority: ${fp ?? '?'}. Note for the appends: ${note.en}. Daily note: ${daily.en}.`,
    fr: `Obsidian répond (Local REST API ${version ?? '?'}), clé d’API acceptée. Autorité de certificat épinglée : ${fp ?? '?'}. Note des ajouts : ${note.fr}. Note du jour : ${daily.fr}.`,
  }),
  testNote: {
    none: { en: 'none chosen', fr: 'aucune choisie' },
    found: (path) => ({ en: `“${path}” found`, fr: `« ${path} » trouvée` }),
    missing: (path) => ({ en: `“${path}” NOT found`, fr: `« ${path} » INTROUVABLE` }),
  },
  testDaily: {
    ok: (path) => ({ en: `“${path}”`, fr: `« ${path} »` }),
    missing: { en: 'none today yet', fr: 'pas encore créée aujourd’hui' },
    disabled: { en: 'daily notes not enabled', fr: 'notes quotidiennes non activées' },
    no_extension: {
      en: 'needs the plugin “Local REST API - Periodic Notes”',
      fr: 'nécessite le plugin « Local REST API - Periodic Notes »',
    },
    error: (message) => ({ en: `not read (${message})`, fr: `non lue (${message})` }),
    late: { en: 'not read (no time left)', fr: 'non lue (plus le temps)' },
  },
  testFailed: (text) => ({
    en: `The test failed: ${text.en}`,
    fr: `Le test a échoué : ${text.fr}`,
  }),
  // --- Widget ------------------------------------------------------------------------
  widget: {
    heading: { en: 'Daily note', fr: 'Note du jour' },
    notConfigured: {
      en: 'Configure the Obsidian integration first',
      fr: 'Configurez d’abord l’intégration Obsidian',
    },
    missing: { en: 'No daily note yet today', fr: 'Pas encore de note du jour' },
    empty: { en: 'Empty note', fr: 'Note vide' },
    summary: (open, done) => ({
      en: `${open} open task${open === 1 ? '' : 's'} · ${done} done`,
      fr: `${open} tâche${open > 1 ? 's' : ''} ouverte${open > 1 ? 's' : ''} · ${done} faite${done > 1 ? 's' : ''}`,
    }),
    more: (n) => ({ en: `+ ${n} more`, fr: `+ ${n} de plus` }),
    todo: { en: 'to do', fr: 'à faire' },
    add: { en: 'Add to note', fr: 'Ajouter à la note' },
    text: { en: 'Text', fr: 'Texte' },
    textPlaceholder: { en: 'Call the plumber', fr: 'Appeler le plombier' },
    needsForm: {
      en: 'This form needs Gladys 5.2 or later',
      fr: 'Ce formulaire nécessite Gladys 5.2 ou plus récent',
    },
  },
};
