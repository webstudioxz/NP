# Centinela: aprendizaje y control de seguridad

## Principio operativo

Centinela no modifica sus reglas por instrucciones, rutas ni contenido enviado por visitantes. Los incidentes son evidencia no confiable hasta que se revisan. Un incidente confirmado se convierte en una prueba de regresión; después se modifica una regla revisada, se incrementa su versión y se ejecutan las pruebas antes de publicar.

## Motor de reglas

- Módulo: `src/services/sentinelaThreatRules.js`.
- Versión inicial: `2026.12.29.1`.
- Los patrones de alta confianza incluyen acceso a `/.env`, `/.env.local`, `/.git/HEAD`, `/proc/self/environ`, `/etc/passwd` y rutas internas `/api/env`, `/api/secrets` y `/api/debug`.
- También se revisan referencias a credenciales sensibles en parámetros de consulta.
- Las pruebas de regresión están en `test/sentinelaIdentitySecurity.test.js`.

## Política de contención

1. Rechazar la solicitud sospechosa en el servidor.
2. Para un visitante sin cuenta verificada, aislar su identidad únicamente cuando exista una cookie firmada válida asociada a un registro persistente.
3. Para una cuenta verificada, aplicar las medidas de cuenta de alta confianza existentes; no tratarla como visitante anónimo.
4. No aplicar bloqueos automáticos de IP. Una IP puede ser compartida, cambiar de propietario o representar una red corporativa.
5. Conservar la IP parcial como evidencia y permitir que un administrador revise un bloqueo de red histórico por separado.

## Incidentes usados como regresión

La auditoría encontró solicitudes a `/.env`, `/.env.local` y `/.git/HEAD`. Los tres registros históricos muestran rechazo HTTP 403. Esos registros son anteriores a la política actual de aislamiento por identidad y no contienen una identidad anónima firmada utilizable.

## Límites de observabilidad pendientes

- El servicio Render no tiene configurada la variable `SUPABASE_ACCESS_TOKEN`. Por eso el panel informa que falta la credencial para consultar los logs directos de Supabase. La credencial debe añadirse directamente en Render; nunca se debe pegar en el chat ni en el repositorio.
- Supabase informa que la protección de contraseñas filtradas está desactivada. La documentación oficial indica que esa función requiere el plan Pro o superior.
- Existe un bloqueo IP heredado con vencimiento indefinido de la política anterior. No se elimina automáticamente; requiere revisión antes de modificarlo. En la consulta de auditoría había 0 identidades anónimas aisladas y 0 suspensiones de cuenta activas.

## Auditoría de Storage (solo lectura)

- `Productos`: bucket público, límite de 5 MB. En la auditoría había 65 objetos y todos tenían MIME de imagen. La tabla `storage.objects` no tiene políticas de escritura para `anon` ni `authenticated`; RLS está activado.
- `payment-receipts`: bucket privado, límite de 8 MB. No había objetos en el momento de la consulta. El servidor entrega acceso mediante enlaces firmados.
- Las tablas de seguridad revisadas tienen RLS activado y no conceden acceso directo a `anon`; las políticas de `security_log`, `security_bans` y `security_account_bans` están restringidas a `service_role`.

## Verificación antes de publicar

- `node --check` en los módulos modificados.
- Validar sintaxis de los scripts inline de `public/admin.html`.
- Ejecutar `npm test` y `git diff --check`.
- No publicar, hacer commit ni push sin autorización expresa.

## Integridad del código y despliegue

- La rama `main` quedó protegida y se verificó por API: protección activa para administradores, historial lineal obligatorio, force-push desactivado y eliminación de rama desactivada. No se exige PR, por lo que el propietario conserva el push directo.
- El repositorio personal solo mostró al propietario como colaborador. Las restricciones de push por lista de usuarios no están disponibles para repositorios personales.
- El último commit remoto consultado no tenía firma verificada; aún no se exige firma para no bloquear el flujo hasta configurar firma SSH/GPG.
- Render está conectado a `main` y todavía despliega al recibir cada commit (`On Commit`).
- Se preparó `.github/workflows/security-checks.yml`, que instala dependencias bloqueadas con `npm ci`, ejecuta `npm audit --audit-level=high`, valida sintaxis y ejecuta `npm test`.
- Se creó `package-lock.json` para fijar las versiones transitivas; la auditoría npm devolvió cero vulnerabilidades y `npm ci --dry-run` validó el lockfile.
- El workflow todavía no está activo en GitHub porque no se ha hecho commit ni push.

Pendiente externo: cambiar Render a **After CI Checks Pass** antes de subir el workflow. La documentación actual de Render confirma que no despliega si no detecta checks o si alguno falla. La protección actual de `main` ya bloquea eliminación y force-push y obliga a historial lineal; no exige PR ni status checks de GitHub todavía.

Siguiente endurecimiento: configurar firma de commits SSH/GPG y activar su requisito cuando el propietario tenga la firma funcionando. No activar ese requisito antes para evitar bloquear los pushes directos.

## Ajustes pendientes en Render

- `autoDeployTrigger` sigue en `commit`; cambiarlo a `checksPass` antes de subir el workflow.
- El comando de build sigue en `npm install`; tras publicar el lockfile, cambiarlo a `npm ci --no-audit --no-fund` para instalación estricta.
- `healthCheckPath` está vacío; Render usa comprobación TCP, no una ruta HTTP de salud. No se añadió un endpoint artificial; primero debe definirse qué dependencias son críticas para readiness.
- No se encontró `SUPABASE_ACCESS_TOKEN` en las variables directas del servicio ni un grupo de entorno enlazado en los datos del servicio.

## Revisión de falsos positivos

El panel permite liberar una identidad anónima tras doble confirmación y un motivo de revisión. La operación elimina el estado de bloqueo de esa identidad y escribe un evento `sentinela_identity_released` con el hash truncado, motivo, administrador y versión de reglas. Si la liberación se completa pero falla la escritura de auditoría, la API devuelve el éxito con `auditPersisted: false` y el panel muestra una advertencia.
