/** Shared by proxy (edge-safe, no DB) and the DAL. */
export const SESSION_COOKIE = process.env.NODE_ENV === 'production' ? '__Host-fcc_session' : 'fcc_session';
export const SESSION_COOKIE_MAX_AGE_S = 30 * 86_400;
