# SMS gratuits : le téléphone de l'école comme passerelle

Aucun abonnement, aucun agrégateur, aucune carte bancaire. Un **téléphone Android**
avec la carte SIM de l'école envoie les SMS lui-même : l'application lui remet les
messages à transmettre, il les envoie par son forfait, puis confirme.

```
Application  ──(1) « voici 3 SMS à envoyer »──▶  Téléphone Android
     ▲                                             │
     └────────(2) « envoyés » / « échec »──────────┘   envoi réel par la carte SIM
```

Seul coût : le forfait SMS de l'école (souvent quelques francs CFA par message).
Les familles reçoivent les messages depuis le numéro de l'école — ce qui rassure
davantage qu'un expéditeur inconnu.

## Pourquoi pas un fournisseur « classique » ?

| Fournisseur | Problème |
| --- | --- |
| Twilio, Africa's Talking | Payant, carte bancaire, expéditeur à faire valider |
| eSMS Africa | Fournisseur payant avec sandbox `esms_test_…`; la route Congo-Brazzaville (+242), les tarifs du compte et l'approbation d'expéditeur sont à vérifier avant la production |
| Agrégateur local | Contrat commercial, souvent plusieurs semaines |
| SMTP / Gmail | Ne transporte pas de SMS |

Sur un hébergement gratuit (Render) et sans budget, la seule solution vraiment
gratuite est **le téléphone de l'école**.

## Mise en route (10 minutes)

1. **Console → Journal SMS → Passerelle SMS**
   - Fournisseur : **Téléphone de l'école — gratuit, sans service externe**
   - **Enregistrer la passerelle** : un jeton d'appairage s'affiche (une seule fois).
     Copiez-le.
2. **Sur le téléphone** : installez **Termux** et **Termux:API** (depuis **F-Droid**,
   pas le Play Store — les versions du Play Store sont obsolètes).
3. Ouvrez Termux et lancez :
   ```bash
   pkg update && pkg install -y curl jq termux-api
   nano passerelle-sms.sh
   ```
4. Collez le script affiché dans la console (bouton **Copier le script**) puis
   `Ctrl+O`, `Entrée`, `Ctrl+X`.
5. Démarrez-le :
   ```bash
   bash passerelle-sms.sh
   ```
   Acceptez l'autorisation **SMS** demandée par Android.
6. **Console → Journal SMS** : le badge passe à « Téléphone vu récemment », avec
   l'heure du dernier contact. Envoyez un SMS de test avec votre numéro.

## Ce que fait le script

- Toutes les 10 secondes, il demande à l'application les messages en attente.
- Chaque message est envoyé par la carte SIM (`termux-sms-send`).
- Il confirme ensuite l'envoi : le message passe en **Envoyé** (ou **Échec** avec
  la raison) dans le journal.
- Un message réservé mais non confirmé au bout de **10 minutes** repart en file :
  rien ne se perd si le téléphone s'éteint ou perd le réseau.

## Bonnes pratiques

- **Téléphone branché**, Termux ouvert (Android suspend les applications en
  arrière-plan) ; désactivez l'optimisation de batterie pour Termux.
- Une SIM avec un **forfait SMS** suffisant ; l'expéditeur affiché est le numéro
  du téléphone.
- **Jeton** : il remplace un mot de passe pour le téléphone. En cas de perte ou de
  remplacement, **Générer un autre jeton** dans la console — l'ancien cesse
  immédiatement de fonctionner. Les tentatives répétées sont bloquées (20 échecs
  par minute et par adresse).
- Aucune donnée d'élève n'est exposée aux appareils : l'interface ne transmet que
  le **numéro et le texte** des SMS en file.

## Vérifier sans téléphone (diagnostic)

```bash
# Doit répondre 401 : la passerelle n'est accessible qu'avec le jeton
curl -s https://<votre-domaine>/api/gateway/sms

# Avec le jeton : état de la file
curl -s -H "x-gateway-token: <jeton>" https://<votre-domaine>/api/gateway/status
```

Réponse attendue : `{"ok":true,"service":"School Net Academy — passerelle SMS",
"waiting":0,"sending":0,"sent":12,"failed":0}`.

## Quand un vrai fournisseur devient rentable

Si un téléphone dédié ne convient pas, choisissez un fournisseur payant dans le même écran. Pour eSMS Africa, sélectionnez le fournisseur, entrez une clé `esms_test_…` pour la sandbox ou `esms_live_…` pour la production, puis vérifiez la connexion et la route +242 sans envoyer de SMS. Confirmez la couverture, le prix en vigueur et l'approbation de l'expéditeur dans votre compte avant les envois live. **Passerelle HTTP (JSON)** reste disponible pour un agrégateur externe : l'application envoie `POST { to, from, message }` avec `Authorization: Bearer`.

Variable d'environnement équivalente : `SMS_DEVICE_TOKEN`.
