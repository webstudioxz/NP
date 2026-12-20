import { createHmac } from 'node:crypto';
import { getClientIp } from '../../security.js';
import { runtimeConfig } from '../config/runtime.js';
import { getSentinelaTraceContext } from '../services/sentinelaTracing.js';
import { supabase } from '../config/supabase.js';

// Límite persistente y atómico: se comparte entre reinicios e instancias.
// Conserva el umbral anterior de pedidos y añade identidad anónima firmada
// como segundo bucket cuando Centinela pudo verificarla.
export const checkRateLimit = async (req, res, next) => {
    const secret = runtimeConfig.sentinelaVisitorSecret || '';
    if (!/^[a-f0-9]{64}$/i.test(secret)) {
        console.error('[Sentinela] Falta una clave válida para limitar pedidos.');
        return res.status(503).json({
            success: false,
            error: 'Protección temporalmente no disponible. Intenta nuevamente.'
        });
    }

    const trace = getSentinelaTraceContext();
    const visitorHash = typeof trace?.anonymousVisitorHash === 'string' &&
        /^[a-f0-9]{64}$/i.test(trace.anonymousVisitorHash)
        ? trace.anonymousVisitorHash.toLowerCase()
        : null;
    const ip = getClientIp(req);
    const identities = [];
    if (ip && ip !== 'unknown') identities.push(['ip', ip]);
    if (visitorHash) identities.push(['visitor', visitorHash]);

    if (!identities.length) {
        return res.status(503).json({
            success: false,
            error: 'No se pudo verificar el origen de la solicitud. Intenta nuevamente.'
        });
    }

    try {
        for (const [kind, value] of identities) {
            const bucketHash = createHmac('sha256', secret)
                .update('sentinela-rate-limit:orders:create:' + kind + ':' + value)
                .digest('hex');
            const { data, error } = await supabase.rpc('consume_security_rate_limit', {
                p_bucket_hash: bucketHash,
                p_action: 'orders:create:' + kind,
                p_window_seconds: 3600,
                p_max_requests: 5
            });
            if (error) throw error;

            const result = Array.isArray(data) ? data[0] : data;
            if (!result || typeof result.allowed !== 'boolean') {
                throw new Error('INVALID_RATE_LIMIT_RESPONSE');
            }
            if (!result.allowed) {
                const retryAfter = Math.max(1, Number.parseInt(result.retry_after_seconds, 10) || 1);
                res.setHeader('Retry-After', String(retryAfter));
                return res.status(429).json({
                    success: false,
                    error: 'Demasiados intentos de pedido. Espera antes de volver a intentarlo.',
                    retry_after: retryAfter
                });
            }
        }
        return next();
    } catch (error) {
        console.error('[Sentinela] No se pudo aplicar el límite persistente de pedidos:', error?.code || 'ORDER_RATE_LIMIT_FAILED');
        return res.status(503).json({
            success: false,
            error: 'No se pudo verificar el límite de seguridad. Intenta nuevamente.'
        });
    }
};
