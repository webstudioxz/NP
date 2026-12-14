# Revisión del módulo IPV

Esta carpeta contiene una copia de revisión del archivo IPV original ubicado en la carpeta de descargas del dispositivo autorizado.

- `IPV-review-sanitized.html`: copia completa de revisión (12.094 líneas).
- Se conservaron la estructura y las funciones para análisis.
- Se sustituyeron las contraseñas predeterminadas visibles (`0000` y `123`) por `[REDACTED]` porque el repositorio `webstudioxz/NP` es público.
- El archivo original local no fue modificado.
- Esta copia es únicamente para inspección; no debe desplegarse ni ejecutarse como módulo del POS.

Objetivo: identificar funciones reutilizables de productos, SKU/códigos de barras, categorías, unidades, existencias, precios, costos, descuentos, entradas, bajas, conteos, ajustes, movimientos, cierres y reportes. La integración se reconstruirá con la arquitectura y controles de seguridad de Tienda NP; no se copiarán directamente el almacenamiento local ni las contraseñas del archivo heredado.
