# Espaces ministères et bulletins par pays africain

Document d'analyse (état du code au commit de cette PR). Il décrit ce qui fonctionne, ce qui a été ajouté
et ce qui reste à valider avec les autorités de chaque pays.

## 1. Comment fonctionne l'espace ministère

- **Un espace par pays africain.** `createMinistry` n'accepte que les 54 pays de `server/africanCountries.js`
  et refuse un second espace pour un même pays (409).
- **Création par la super-administration.** Les comptes ministère sont créés manuellement par l'équipe
  (niveau « manager » et plus). La super-administration peut aussi activer ou suspendre un espace et un membre.
- **Niveaux dans un espace.**
  - *Espace pays* : voit tous les établissements validés du pays (démonstrations exclues), crée les ministères
    (unités), lie les établissements, crée les rôles.
  - *Ministère (unité)* : ne voit que les établissements qui lui sont liés.
- **Rôles et permissions.** Chaque rôle porte une liste de permissions : consulter, contrôler, gérer les
  établissements, gérer les ministères, gérer les rôles, gérer les membres. Un membre ne reçoit jamais plus
  de permissions que celles qu'il possède. Le rôle intégré « Responsable du ministère » porte toutes les permissions.
- **Tableau de bord.** Par établissement du périmètre : élèves actifs, enseignants actifs, classes, présence du
  jour et dernier contrôle.
- **Contrôles.** Un contrôle d'établissement (à vérifier, conforme, anomalie) est tracé dans le journal d'audit.
- **Accès.** Les membres reçoivent un lien d'accès sécurisé à usage unique ; aucun mot de passe n'est fixé par l'espace.

Le périmètre est toujours lu en base (`scopeOf`), jamais envoyé par le navigateur.

## 2. Couverture des pays

| Indicateur | Valeur |
|---|---|
| Pays africains reconnus | 54 |
| Espaces ministère possibles | 54 (un par pays) |
| Pays avec un modèle de bulletin dédié | 15 : BJ, BF, BI, CM, CF, TD, CG, CD, CI, GA, ML, NE, RW, SN, TG |
| Pays en base générique | 39 |
| Modèles hors Afrique présents dans le code | 3 : FR, BE, CA (sans effet sur l'espace Afrique) |

Les modèles dédiés sont des **profils de départ** : le code le précise, ils ne certifient aucune conformité
officielle. Les noms de ministères et les usages (mentions, périodes, signatures) doivent être vérifiés auprès
de chaque autorité avant usage.

## 3. Bulletin réglable par pays (nouveau)

La super-administration règle le modèle de chaque pays africain dans **Bulletins par pays** :
ministère, direction, libellé et nombre de périodes, échelle, seuil de réussite, mentions, signatures,
libellés de colonnes.

Ordre de priorité, du plus fort au plus faible :

1. **Réglage de l'établissement** (Paramètres → Bulletin) ;
2. **Réglage plateforme du pays** (cet onglet) ;
3. **Modèle prédéfini** du pays, ou base générique si le pays n'en a pas.

Règles :

- Une valeur identique au modèle prédéfini n'est **pas stockée** : le pays suit les évolutions du modèle.
- Changer l'échelle exige le seuil et les mentions dans la nouvelle échelle.
- La dernière mention doit commencer à 0 ; une mention ne dépasse pas l'échelle.
- Seul un pays africain peut être réglé.
- Modifier et réinitialiser sont tracés dans le journal d'audit (`bulletin_pays.modifie`, `bulletin_pays.reinitialise`).
- Le support voit les modèles en lecture seule ; le gestionnaire et le propriétaire modifient.

Données : table `country_report_profiles` (NULL = valeur du modèle prédéfini).

## 4. Décisions et points restants

Décisions prises :

- **FR, BE, CA restent dans le code.** Ils n'affectent pas l'espace Afrique, et les retirer
  dégraderait des établissements hors Afrique qui utiliseraient ces modèles.
- **Pas de modèle dédié créé pour les 39 pays.** Les noms officiels et les usages n'ont pas été vérifiés
  auprès des autorités. La super-administration règle chaque pays dans l'onglet « Bulletins par pays »
  une fois le modèle validé.

Points restants :

- Vérifier chaque nom de ministère et chaque usage national avec l'autorité compétente, pays par pays.
- Le Responsable d'un espace n'a pas accès à la gestion des bulletins : seule la super-administration règle le modèle pays.
