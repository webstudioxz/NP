export const PERMANENT_EXPIRY = '9999-12-31T23:59:59.000Z';
export function isPermanentExpiry(value) { return typeof value === 'string' && value.startsWith('9999'); }
export function addCalendarMonths(date, months) {
    if (!(date instanceof Date) || !Number.isFinite(date.getTime()) || !Number.isSafeInteger(months) || months < 1 || months > 1200) throw new RangeError('La fecha o la duración de la suscripción no son válidas.');
    const result = new Date(date); const originalDay = result.getUTCDate();
    result.setUTCDate(1); result.setUTCMonth(result.getUTCMonth() + months);
    const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
    result.setUTCDate(Math.min(originalDay, lastDay)); return result;
}
export function calculateSubscriptionExpiry(currentExpiry, months, now = new Date()) {
    if (isPermanentExpiry(currentExpiry)) return new Date(PERMANENT_EXPIRY);
    const currentTime = new Date(now);
    if (!Number.isFinite(currentTime.getTime())) throw new RangeError('La fecha actual no es válida.');
    let base = currentTime;
    if (typeof currentExpiry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(currentExpiry)) {
        const existingDay = Date.parse(`${currentExpiry}T00:00:00.000Z`);
        const todayDay = Date.UTC(currentTime.getUTCFullYear(), currentTime.getUTCMonth(), currentTime.getUTCDate());
        if (Number.isFinite(existingDay) && existingDay >= todayDay) base = new Date(existingDay);
    } else if (currentExpiry) {
        const existing = new Date(currentExpiry);
        if (Number.isFinite(existing.getTime()) && existing > base) base = existing;
    }
    return addCalendarMonths(base, months);
}

export function getSubscriptionDaysRemaining(value, now = new Date()) {
    if (value == null || value === '' || isPermanentExpiry(value)) return null;
    const current = new Date(now);
    if (!Number.isFinite(current.getTime())) return null;
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        const expiryDay = Date.parse(`${value}T00:00:00.000Z`);
        if (!Number.isFinite(expiryDay)) return null;
        const todayDay = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());
        return Math.round((expiryDay - todayDay) / 86400000);
    }
    const expiry = Date.parse(value);
    return Number.isFinite(expiry) ? Math.ceil((expiry - current.getTime()) / 86400000) : null;
}

export function isExpiredSubscription(value, now = Date.now()) {
    if (value == null || value === '' || isPermanentExpiry(value)) return false;
    const current = new Date(now);
    if (!Number.isFinite(current.getTime())) return false;
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
        const today = `${current.getUTCFullYear()}-${String(current.getUTCMonth() + 1).padStart(2, '0')}-${String(current.getUTCDate()).padStart(2, '0')}`;
        return value < today;
    }
    const expiry = Date.parse(value);
    return Number.isFinite(expiry) && expiry < current.getTime();
}

export function isStorePubliclyAvailable(store, now = Date.now()) {
    return Boolean(store && store.activa === true && store.pausada !== true &&
        store.estado_pago !== 'cancelado' && !isExpiredSubscription(store.fecha_vencimiento, now));
}
