import { createClient } from '@supabase/supabase-js';
import { instrumentSupabaseClient } from '../services/sentinelaTracing.js';
import { runtimeConfig } from './runtime.js';

const SUPABASE_URL = runtimeConfig.supabase.url;
const SUPABASE_SERVICE_ROLE_KEY = runtimeConfig.supabase.serviceRoleKey;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.error('❌ ERROR: Faltan credenciales de Supabase');
    process.exit(1);
}

export const supabase = instrumentSupabaseClient(createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY));