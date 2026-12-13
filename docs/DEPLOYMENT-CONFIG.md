# Configuración y portabilidad del despliegue

Los parámetros de instalación se administran mediante variables de entorno. `src/config/runtime.js` es el punto central de lectura y `.env.example` documenta los valores necesarios.

Para trasladar la aplicación a otro servidor:

1. Preparar Node.js según la versión indicada en `package.json`.
2. Configurar las variables de `.env.example` en el proveedor de hosting o en el entorno seguro del servidor.
3. Configurar el dominio público en `APP_URL` y el puerto en `PORT` si el proveedor no lo asigna automáticamente.
4. Configurar el proyecto Supabase y sus claves privadas en el entorno del servidor.
5. Aplicar las migraciones SQL versionadas de `supabase/migrations` en orden.
6. Instalar dependencias con `npm install` (el repositorio aún no contiene un lockfile) y arrancar con `npm start`.

No copiar `.env` al repositorio ni incluir `SUPABASE_SERVICE_ROLE_KEY` en código del navegador. Los recursos externos (CDN, fuentes, WhatsApp e imágenes) son integraciones, no parámetros de conexión del servidor; se centralizarán por etapas para evitar cambios masivos que puedan romper la tienda.
