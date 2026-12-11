export const createSupabaseAuthMiddleware = (client) => async (req, res, next) => {
    const authorization = req.headers.authorization || '';
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (!match) return res.status(401).json({ success: false, error: 'Sesión requerida' });

    try {
        const { data, error } = await client.auth.getUser(match[1]);
        if (error || !data?.user?.id) {
            return res.status(401).json({ success: false, error: 'Sesión inválida o expirada' });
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
