import { getClientIp } from '../../security.js';

// Limitador provisional por proceso. La siguiente fase lo migrará a un contador
// compartido y atómico para que también cubra reinicios y varias instancias.
export const rateLimitStore = new Map();

const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW = 60 * 60 * 1000;
const MAX_TRACKED_IPS = 10000;

function cleanupExpired(now = Date.now()) {
    for (const [ip, record] of rateLimitStore) {
        if (record.resetTime <= now) rateLimitStore.delete(ip);
    }
}

setInterval(() => cleanupExpired(), 60000).unref?.();

export const checkRateLimit = (req, res, next) => {
    const ip = getClientIp(req);
    const now = Date.now();
    let record = rateLimitStore.get(ip);

    if (!record || record.resetTime <= now) {
        if (rateLimitStore.size >= MAX_TRACKED_IPS) cleanupExpired(now);

        // Fail closed si una avalancha de IPs distintas llena el límite de memoria.
        if (rateLimitStore.size >= MAX_TRACKED_IPS) {
            res.setHeader('Retry-After', '60');
            return res.status(429).json({
                success: false,
                error: 'Servicio temporalmente ocupado. Intenta más tarde.'
            });
        }

        record = { count: 0, resetTime: now + RATE_LIMIT_WINDOW };
        rateLimitStore.set(ip, record);
    }

    if (record.count >= RATE_LIMIT_MAX) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil((record.resetTime - now) / 1000))));
        return res.status(429).json({
            success: false,
            error: 'Demasiados intentos de pedido. Espera antes de volver a intentarlo.'
        });
    }

    // Contar todas las solicitudes, incluidas las inválidas, no solo pedidos guardados.
    record.count += 1;
    rateLimitStore.set(ip, record);
    return next();
};
