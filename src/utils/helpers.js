import { randomBytes } from 'node:crypto';

export function generarCodigoUnico() {
    // 64 bits aleatorios criptográficamente seguros.
    return randomBytes(8).toString('hex').toUpperCase();
}
