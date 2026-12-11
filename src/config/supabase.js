import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { instrumentSupabaseClient } from '../services/sentinelaTracing.js';

dotenv.config();

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.error('❌ ERROR: Faltan credenciales de Supabase');
    process.exit(1);
}

export const supabase = instrumentSupabaseClient(createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY));