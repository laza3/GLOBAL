/**
 * Les chronomètres des sessions se basent sur l'horloge du SERVEUR : une horloge de PC ou de téléphone décalée
 * ne doit jamais fausser un temps de jeu ni un montant. On mémorise le décalage mesuré à chaque réponse serveur.
 */
let offset = 0;
export const setServerTime = (serverNow: number) => {
  offset = serverNow - Date.now();
};
export const serverNow = () => Date.now() + offset;
