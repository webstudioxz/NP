import { supabase } from '../config/supabase.js';
import { createSupabaseAuthMiddleware } from './supabaseAuthCore.js';

export { createSupabaseAuthMiddleware };
export const requireSupabaseAuth = createSupabaseAuthMiddleware(supabase);
