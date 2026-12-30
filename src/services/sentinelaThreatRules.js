// Reglas deterministas de Centinela. Cada cambio debe quedar cubierto por pruebas.
// Los registros de ataque aportan casos de regresión; nunca modifican estas reglas por sí solos.
export const SENTINELA_RULE_VERSION = '2026.12.29.1';

const SECRET_PATH_PATTERNS = Object.freeze([
  /(?:^|\/)\.env(?:$|[^a-z0-9])/i,
  /(?:^|\/)\.git(?:$|[\/._-])/i,
  /\/proc\/self\/environ(?:$|\/)/i,
  /\/etc\/passwd(?:$|\/)/i,
  /\/api\/(?:env|secrets?|debug)(?:$|\/)/i
]);

const SECRET_QUERY_MARKERS = Object.freeze([
  'PROCESS.ENV', 'SUPABASE_SERVICE_ROLE_KEY', 'SERVICE_ROLE_KEY',
  'ADMIN_PASSWORD', 'JWT_SECRET', 'VAPID_PRIVATE_KEY'
]);

export function isHighConfidenceSecretProbe(path, query) {
  const requestPath = String(path || '').split('?')[0].replace(/\\/g, '/');
  if (SECRET_PATH_PATTERNS.some(pattern => pattern.test(requestPath))) return true;

  let serializedQuery = '';
  try { serializedQuery = JSON.stringify(query ?? {}).toUpperCase(); }
  catch { return false; }
  return SECRET_QUERY_MARKERS.some(marker => serializedQuery.includes(marker));
}
