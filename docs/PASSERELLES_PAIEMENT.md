# Passerelles de paiement : PawaPay et OPTGateway

Ce guide explique comment créer les clés API et les webhooks chez chaque fournisseur, et où les saisir dans School Net Academy. Il s'adresse à l'administrateur (sans compétence technique requise).

## Règles de sécurité (à lire avant tout)

- **Ne jamais envoyer une clé API ou un secret de webhook dans le chat, un e-mail ou une capture d'écran.** Saisissez-les uniquement dans la plateforme : **Plateforme → Intégrations → Paiements**.
- Commencez **toujours par le mode test (sandbox)**. Le mode réel (live) se active après validation du fournisseur.
- Une clé ou un secret commencé ne se réaffiche jamais : si vous le perdez, créez-en un nouveau et révoquez l'ancien.
- Le webhook n'est qu'un signal : la plateforme relit ensuite le statut du paiement auprès du fournisseur avant de marquer une facture comme payée.

## Adresses à utiliser (une fois la connexion activée)

| Fournisseur | Adresse du webhook | Statut |
| --- | --- | --- |
| OPTGateway | `https://schoolnetacademy.com/api/payments/optgateway/webhook` | Pas encore active : à saisir chez OPTGateway quand l'équipe l'aura confirmé |
| PawaPay | `https://schoolnetacademy.com/api/payments/pawapay/callback` | Pas encore active : à saisir chez PawaPay quand l'équipe l'aura confirmé |

Ne saisissez pas ces adresses avant la confirmation : un webhook qui ne répond pas est réessayé pendant plusieurs heures par le fournisseur.

---

## 1. OPTGateway (cartes, illicocash, mobile money, Pepele)

Documentation officielle : https://docs.optgateway.com/

### 1.1 Créer le compte et la clé de test

1. Ouvrez l'espace marchand : https://pay.optgateway.com/dashboard#/signup et créez votre compte. Vous êtes tout de suite en mode test.
2. Dans le menu, ouvrez **Clés API**, choisissez **Test**, puis cliquez sur **Créer**.
3. Copiez la clé **immédiatement** (elle commence par `sk_test_`). Elle ne sera plus jamais affichée.
4. Saisissez-la dans **Plateforme → Intégrations → Paiements**, dans la passerelle OPTGateway, champ **Clé API**.

### 1.2 Créer le webhook

1. Dans l'espace marchand, ouvrez **Webhooks** et ajoutez l'adresse de réception (voir le tableau ci-dessus, une fois activée).
2. Cliquez sur **Générer un nouveau secret**. Il commence par `whsec_`. Copiez-le tout de suite.
3. Saisissez-le dans la plateforme, champ **Secret du webhook**.
4. Cliquez sur **Envoyer un test** : la réponse doit être un succès. Un échec signifie que l'adresse n'est pas encore active.

### 1.3 Moyens de paiement et wallets

- Les moyens actifs (illicocash, mobile money, carte, Pepele Mobile) sont configurés par l'équipe OPTGateway. Leur liste apparaît dans votre tableau de bord.
- Pour encaisser en francs congolais (CDF), vos comptes d'encaissement (wallet illicocash, compte FlexPay) sont saisis dans l'espace marchand, page **Wallets**, à partir des identifiants remis par Rawbank ou FlexPay. Ils sont chiffrés et vérifiés par l'équipe OPTGateway.

### 1.4 Passer en mode réel

1. Une fois le test concluant, demandez la mise en production à OPTGateway. La vérification prend jusqu'à 48 heures ouvrées (selon la documentation).
2. Après validation, créez une clé **Live** (elle commence par `sk_live_`) et un nouveau secret de webhook **pour le mode live**. Ne réutilisez pas les clés de test.
3. Remplacez les valeurs dans la plateforme, uniquement après validation.

---

## 2. PawaPay (mobile money, 24 pays africains)

Documentation officielle : https://docs.pawapay.io/v2/docs/welcome

PawaPay ne propose pas de page de paiement : le client reçoit une demande sur son téléphone et la valide avec son code secret. La plateforme doit donc disposer du numéro du client.

### 2.1 Créer le compte et le jeton sandbox

1. Créez un compte marchand sandbox : https://dashboard.sandbox.pawapay.io/#/merchant-signup (lien « Create account »).
2. Dans le tableau de bord sandbox, générez un **jeton API** (token). Il se gère dans le tableau de bord, voir la section « Dashboard Docs » de PawaPay si besoin.
3. Copiez le jeton et saisissez-le dans la plateforme, champ **Jeton API**, en indiquant l'environnement **sandbox**.
4. **Le jeton sandbox ne fonctionne pas en production** : il faudra générer un jeton distinct dans le tableau de bord de production (https://dashboard.pawapay.io/).

### 2.2 Créer le webhook (callback)

1. Dans le tableau de bord, ouvrez la configuration des **callbacks** et ajoutez l'adresse (voir le tableau ci-dessus, une fois activée).
2. Les signatures des callbacks sont facultatives : la plateforme ne s'y fie pas, elle relit le statut auprès de PawaPay. Vous pouvez les activer plus tard (dépose d'une clé publique dans le tableau de bord).
3. Si votre équipe réseau le demande, PawaPay peut aussi limiter les appels à ses adresses IP.

### 2.3 Opérateurs (codes)

- Chaque opérateur (MTN, Airtel, Orange, M-Pesa…) a un **code** propre à chaque pays. Ces codes sont fournis par PawaPay ou visibles dans le tableau de bord, et ne doivent pas être inventés.
- Demandez à PawaPay la liste des codes pour le **Congo-Brazzaville** et notez-les avec le pays concerné.
- Un paiement mobile money nécessite le **numéro** du client et le **code opérateur** correspondant.

### 2.4 Passer en mode réel

1. Créez votre compte production et validez-le auprès de PawaPay (selon la procédure de PawaPay).
2. Générez un jeton **production** et saisissez-le à la place du jeton sandbox, avec l'environnement **production**.

---

## 3. Saisie dans la plateforme (Plateforme → Intégrations → Paiements)

1. Ajoutez une passerelle, choisissez l'adaptateur (**PawaPay** ou **OPT Gateway**).
2. Rattachez-la **à au moins un pays** et choisissez les moyens autorisés (mobile money, carte).
3. Saisissez la clé ou le jeton API et le secret du webhook. Ils sont enregistrés sans être réaffichés.
4. Les passerelles ne s'affichent pas automatiquement sur le menu d'accueil : leur présentation publique reste un choix manuel.

**État actuel :** les adaptateurs PawaPay et OPT Gateway sont préparés (requêtes, vérification des webhooks et des statuts, tests automatiques), mais **ils ne reçoivent pas encore de paiement réel**. Le branchement au parcours de paiement sera fait après votre validation (voir « Décisions à prendre »).

## 4. Contrôles

- Contrôle automatique des clients : `npm run check:payment-adapters` (aucun appel réseau, faux serveur).
- Test réel en sandbox : une fois le branchement validé, faites un paiement de test avec un numéro de test du fournisseur, puis vérifiez que la facture passe à « payée » uniquement après confirmation.

## 5. Décisions à prendre avant le branchement

1. **OPTGateway** : page hébergée (redirection, comme aujourd'hui avec Monerails) ou paiement direct (saisie du numéro) ?
2. **PawaPay** : le client saisit son numéro et son opérateur dans la plateforme, puis attend la validation sur son téléphone (une page d'attente à ajouter).
3. **Pays et moyens** : quels pays ouvrir en premier, et quels moyens pour chacun ?
4. **Frais** : à qui revient le coût des passerelles (école, famille ou plateforme) ?

## 6. Ce qu'il faut me transmettre (sans secret)

- Le nom des passerelles activées sur votre compte et les pays concernés.
- Les codes opérateurs PawaPay pour le Congo-Brazzaville (fournis par PawaPay).
- Une capture de la page « Webhooks » ou « Clés API » **sans** la valeur de la clé (masquez-la).
