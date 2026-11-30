import { useQuery } from '@tanstack/react-query';
import { lot5, type PrefsResult } from './api5';
import { useCurrentServer } from './session';

/** Préférences de l'utilisateur (onglet Paramètres), conservées dans le stockage de configuration. */
export interface Prefs {
  /** Lignes par page dans Parcourir (remplace MaxRows du serveur). */
  MaxRows?: number;
  /** Panneau de navigation : favoris et tables récentes. */
  NavShowFavorites?: boolean;
  NavShowRecent?: boolean;
  /** Parcourir : appliquer les transformations d'affichage. */
  BrowseTransformations?: boolean;
  /** Parcourir : nombre de caractères affichés pour un texte long (0 = tout). */
  LimitChars?: number;
  /** Onglet SQL : demander confirmation avant DROP, TRUNCATE, DELETE sans WHERE. */
  ConfirmDangerous?: boolean;
  /** Résultats SQL : proposer le graphique. */
  ShowCharts?: boolean;
}

export const PREF_DEFAULTS: Required<Prefs> = {
  MaxRows: 0,
  NavShowFavorites: true,
  NavShowRecent: true,
  BrowseTransformations: true,
  LimitChars: 50,
  ConfirmDangerous: true,
  ShowCharts: true,
};

export const prefsKey = (srv: string) => ['l5', srv, 'prefs'] as const;

export function usePrefsQuery(srv: string | undefined) {
  return useQuery<PrefsResult>({
    queryKey: prefsKey(srv ?? ''),
    queryFn: () => lot5.prefs(srv!),
    enabled: Boolean(srv),
    staleTime: 60_000,
    retry: false,
  });
}

/** Préférences effectives (valeurs par défaut complétées). */
export function usePrefs(): Required<Prefs> {
  const server = useCurrentServer();
  const q = usePrefsQuery(server?.id);
  return { ...PREF_DEFAULTS, ...((q.data?.prefs ?? {}) as Prefs) };
}
