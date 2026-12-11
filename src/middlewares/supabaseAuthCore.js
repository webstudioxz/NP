import { recordSentinelaStage } from '../services/sentinelaTracing.js';

export const createSupabaseAuthMiddleware = (client) => async (req, res, next) => {
    const authorization = typeof req.headers.authorization === 'string'
        ? req.headers.authorization
        : '';
    // Supabase access tokens are sent as a single Bearer value. Bound the
    // input before forwarding it to the auth service to reject oversized or
    // malformed Authorization headers without changing valid JWT handling.
    const match = /^Bearer[ \t]+([^\s]{1,8192})$/i.exec(authorization);
    if (!match) {
        await recordSentinelaStage({ stage: 'user_session_missing', state: 'rejected', department: 'identity', errorCode: 'SUPABASE_SESSION_MISSING', terminal: true });
        return res.status(401).json({ success: false, error: 'Sesión requerida' });
    }

    try {
        const { data, error } = await client.auth.getUser(match[1]);
        if (error || !data?.user?.id) {
            await recordSentinelaStage({ stage: 'user_session_rejected', state: 'rejected', department: 'identity', errorCode: 'SUPABASE_SESSION_INVALID', terminal: true });
            return res.status(401).json({ success: false, error: 'Sesión inválida o expirada' });
        }
        await recordSentinelaStage({ stage: 'user_session_verified', state: 'completed', department: 'identity' });
        const { data: accountBan, error: accountBanError } = await client
            .from('security_account_bans')
            .select('reason,banned_at')
            .eq('user_id', data.user.id)
            .eq('active', true)
            .maybeSingle();
        if (accountBanError) {
            console.error('[Auth] No se pudo verificar el estado de seguridad de la cuenta:', accountBanError.code || 'ACCOUNT_BAN_LOOKUP_FAILED');
            await recordSentinelaStage({ stage: 'account_security_check_failed', state: 'failed', department: 'security', errorCode: 'ACCOUNT_SECURITY_CHECK_UNAVAILABLE', terminal: true });
            return res.status(503).json({ success: false, error: 'No se pudo verificar el estado de seguridad de la cuenta.', code: 'ACCOUNT_SECURITY_CHECK_UNAVAILABLE' });
        }
        if (accountBan) {
            await recordSentinelaStage({ stage: 'account_access_blocked', state: 'rejected', department: 'security', errorCode: 'SENTINELA_ACCOUNT_BANNED', terminal: true });
            return res.status(403).json({
                success: false,
                error: 'La cuenta tiene el acceso bloqueado permanentemente por seguridad.',
                code: 'SENTINELA_ACCOUNT_BANNED',
                banned: true
            });
        }

        req.user = data.user;
        await recordSentinelaStage({ stage: 'account_security_verified', state: 'completed', department: 'security' });
        const centralAdmins = (process.env.SUPERADMIN_EMAILS || '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
        req.isCentralAdmin = centralAdmins.includes(String(data.user.email || '').trim().toLowerCase());
        return next();
    } catch (error) {
        console.error('[Auth] No se pudo validar la sesión de Supabase:', error.message);
        await recordSentinelaStage({ stage: 'user_session_validation_failed', state: 'failed', department: 'identity', errorCode: 'SUPABASE_SESSION_VALIDATION_FAILED', terminal: true });
        return res.status(503).json({ success: false, error: 'No se pudo validar la sesión. Intenta nuevamente.' });
    }
};
