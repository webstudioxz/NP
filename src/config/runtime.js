import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const configDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(configDir, '../..');
const envPaths = [path.join(projectRoot, '.env'), path.join(projectRoot, '../.env'), path.join(process.cwd(), '.env'), path.join(process.cwd(), '../.env')];
for (const envPath of [...new Set(envPaths)]) { if (fs.existsSync(envPath)) { dotenv.config({ path: envPath }); break; } }
// Punto único para parámetros de despliegue; los secretos nunca se exponen al navegador.
export function getRuntimeConfig() {
  return Object.freeze({
    port: Number.parseInt(process.env.PORT || '3000', 10),
    appUrl: (process.env.APP_URL || 'https://tienda-fg.onrender.com').replace(/\/$/, ''),
    nodeEnv: process.env.NODE_ENV || 'development',
    supabase: Object.freeze({ url: process.env.SUPABASE_URL || '', anonKey: process.env.SUPABASE_ANON_KEY || '', serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '' }),
    superadminEmails: (process.env.SUPERADMIN_EMAILS || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean),
    posRateLimitSecret: process.env.POS_RATE_LIMIT_SECRET || '',
    adminPassword: process.env.ADMIN_PASSWORD || '',
    adminSessionSecret: process.env.ADMIN_SESSION_SECRET || '',
    sentinelaVisitorSecret: process.env.SENTINELA_VISITOR_SECRET || '',
    supabaseAccessToken: process.env.SUPABASE_ACCESS_TOKEN || '',
    vapid: Object.freeze({ publicKey: process.env.VAPID_PUBLIC_KEY || '', privateKey: process.env.VAPID_PRIVATE_KEY || '', subject: process.env.VAPID_SUBJECT || 'mailto:admin@example.com' })
  });
}
export const runtimeConfig = getRuntimeConfig();
