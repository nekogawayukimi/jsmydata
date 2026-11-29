/**
 * Nom du cookie de session selon le protocole de la requête.
 * En HTTPS, le préfixe __Host- impose Secure, Path=/ et aucun Domain.
 * En HTTP, un nom distinct évite d'être masqué par un cookie Secure homonyme.
 */
export const sessionCookieName = (secure: boolean): string => (secure ? '__Host-jsmydata' : 'jsmydata-http');
