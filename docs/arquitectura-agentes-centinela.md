# Arquitectura de agentes y Centinela

Estado: diseño técnico inicial — sin agentes conectados a WhatsApp todavía.

## 1. Principios no negociables

- Un pedido comercial se registra una sola vez en `public.orders`.
- `public.pedidos` no se considera fuente de verdad de compras hasta completar la auditoría de sus usos; no crear una tercera tabla de pedidos.
- Cada operación lleva `store_id`, `order_id`, `event_id` y, cuando exista, `session_id`.
- Ningún agente puede consultar pedidos, clientes, archivos o credenciales de otra tienda.
- El servidor es la autoridad para precios, disponibilidad, permisos y estados.
- Los estados del Centinela describen hechos verificados. Abrir un enlace `wa.me` no significa que WhatsApp haya enviado el mensaje.
- Un fallo de comunicación nunca elimina ni revierte el pedido ya guardado.
- Los agentes se habilitan solo en planes que incluyan esa capacidad y con conexión explícita del propietario.

## 2. Fuente de verdad y responsabilidades

### Pedidos
El controlador actual `src/controllers/orderController.js` crea, consulta y actualiza pedidos en `public.orders`. El panel de administración también consulta esa tabla. Este registro es la fuente de verdad del pedido.

### Orquestador de comunicaciones
Componente futuro responsable de generar tareas por canal a partir de un pedido persistido. No vuelve a crear pedidos ni recalcula precios.

Canales previstos:
- `owner_panel`: el pedido queda disponible en el panel porque ya está persistido en `orders`.
- `whatsapp_manual`: mensaje preparado como enlace; requiere acción humana y no se marca como enviado.
- `whatsapp_cloud`: envío automático mediante proveedor oficial, solo después de conectar y verificar el número Business del propietario.

### Agentes por tienda
Cada agente tiene una identidad lógica asociada a una tienda, un plan habilitado, un proveedor conectado y permisos mínimos. La ejecución debe recibir un contexto de tienda verificado por el servidor; nunca confiar en un `store_id` enviado libremente por el navegador.

## 3. Estados verificables

Pedido:
`created` → estados comerciales existentes del negocio.

Tarea de comunicación:
`queued` → `processing` → `sent` o `failed`.
Estados auxiliares:
- `prepared`: enlace/mensaje generado, todavía no enviado.
- `awaiting_human_action`: se requiere que el propietario o cliente complete la acción.
- `retry_wait`: fallo transitorio con reintento programado.
- `cancelled`: tarea anulada de forma explícita.

Una respuesta HTTP exitosa del proveedor confirma aceptación del envío, no lectura ni respuesta del destinatario. Esos hechos requieren webhooks del proveedor.

## 4. Flujo de pedido

1. El cliente envía el checkout.
2. El servidor valida tienda, productos, cantidades y precios contra la base de datos.
3. El servidor registra el pedido una sola vez usando la clave de idempotencia existente.
4. Se emite un evento comercial correlacionado en Centinela.
5. El orquestador crea tareas por canal de forma idempotente.
6. El panel muestra el pedido desde `orders`.
7. WhatsApp manual se registra como `prepared/awaiting_human_action`; WhatsApp Cloud solo podrá pasar a `sent` tras confirmación del proveedor.
8. Centinela correlaciona cada transición y muestra errores/reintentos sin inventar actividad.

## 5. Recetas y archivos privados

Las recetas ópticas permanecen en el bucket privado `recetas-opticas`. No guardar tokens de URL firmada de 24 horas como referencia permanente. El diseño objetivo es guardar el object path privado vinculado al pedido, verificar tienda y autorización en cada acceso y generar URLs firmadas de corta duración cuando sean necesarias. No enviar datos clínicos al modelo/agente salvo que exista una función autorizada, explícita y protegida.

## 6. Aislamiento y seguridad

- Todas las lecturas/escrituras de tareas filtran por tienda verificada.
- Índices compuestos por tienda, estado y fecha para consultas operativas.
- Idempotencia por pedido + canal + tipo de evento.
- Reintentos con backoff y límite; evitar envíos duplicados.
- Credenciales de WhatsApp cifradas o almacenadas en secretos del servidor; nunca en HTML, localStorage ni logs.
- No registrar texto completo de conversaciones, teléfonos, direcciones, recetas, tokens o credenciales en telemetría.
- El agente no puede cambiar precios, emitir reembolsos, cancelar cuentas ni elevar permisos sin autorización explícita del propietario/sistema.
- Desconexión de WhatsApp pausa futuras tareas; no afecta pedidos ni el panel.
- La telemetría del Centinela debe identificar eventos reales y su origen.

## 7. Integración con el cerebro Centinela

Ramas operativas previstas:
- Pedidos: validación, persistencia e idempotencia.
- Distribución: tareas por canal y colas.
- Agentes: identidad por tienda, plan y conexión.
- WhatsApp: preparado, enviado, entregado/recibido por webhook y respuesta.
- Seguridad: aislamiento, límites, fallos de autorización y anomalías.
- Memoria/auditoría: historial mínimo de eventos, sin contenido sensible.

Cada nodo debe distinguir estado actual, último evento real, hora, tienda y correlación. La vista global agrega tiendas; al seleccionar una tienda, todas las consultas y detalles quedan limitados a esa tienda.

## 8. Orden de implementación

1. Auditar rutas, tablas, permisos y formato real del checkout; mantener `orders` como fuente de verdad.
2. Definir y probar el registro persistente de tareas (outbox) y sus restricciones de aislamiento/idempotencia.
3. Corregir el vínculo de receta óptica con el pedido usando object path privado.
4. Crear endpoints autenticados para que el propietario consulte el estado de distribución de su tienda.
5. Conectar esos eventos al cerebro Centinela y actualizar su panel visual.
6. Implementar primero el canal manual con estados honestos.
7. Integrar WhatsApp Business Platform después de disponer de credenciales y webhooks por tienda.
8. Añadir agentes conversacionales limitados por plan, permisos y cuotas.
9. Ejecutar pruebas de aislamiento entre tiendas, duplicados, reintentos, fallos del proveedor y carga concurrente.

No activar envíos automáticos hasta completar las etapas de credenciales, autorización, webhooks, pruebas de idempotencia y recuperación.
