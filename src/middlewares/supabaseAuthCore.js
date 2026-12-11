export const createSupabaseAuthMiddleware = (client) => async (req, res, next) => {
    const authorization = typeof req.headers.authorization === 'string'
        ? req.headers.authorization
        : '';
    // Supabase access tokens are sent as a single Bearer value. Bound the
    // input before forwarding it to the auth service to reject oversized or
    // malformed Authorization headers without changing valid JWT handling.
    const match = /^Bearer[ \t]+([^\s]{1,8192})$/i.exec(authorization);
    if (!match) return res.status(401).json({ success: false, error: 'Sesión requerida' });

    try {
        const { data, error } = await client.auth.getUser(match[1]);
        if (error || !data?.user?.id) {
            return res.status(401).json({ success: false, error: 'Sesión inválida o expirada' });
        }
        const { data: accountBan, error: accountBanError } = await client
            .from('security_account_bans')
            .select('reason,banned_at')
            .eq('user_id', data.user.id)
            .eq('active', true)
            .maybeSingle();
        if (accountBanError) {
            console.error('[Auth] No se pudo verificar el estado de seguridad de la cuenta:', accountBanError.code || 'ACCOUNT_BAN_LOOKUP_FAILED');
            return res.status(503).json({ success: false, error: 'No se pudo verificar el estado de seguridad de la cuenta.', code: 'ACCOUNT_SECURITY_CHECK_UNAVAILABLE' });
        }
        if (accountBan) {
            return res.status(403).json({
                success: false,
                error: 'La cuenta tiene el acceso bloqueado permanentemente por seguridad.',
                code: 'SENTINELA_ACCOUNT_BANNED',
                banned: true
            });
        }

        req.user = data.user;
        const centralAdmins = (process.env.SUPERADMIN_EMAILS || '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
        req.isCentralAdmin = centralAdmins.includes(String(data.user.email || '').trim().toLowerCase());
        return next();
    } catch (error) {
        console.error('[Auth] No se pudo validar la sesión de Supabase:', error.message);
        return res.status(503).json({ success: false, error: 'No se pudo validar la sesión. Intenta nuevamente.' });
    }
};
