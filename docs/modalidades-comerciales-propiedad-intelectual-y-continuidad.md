# Modalidades comerciales, propiedad intelectual y continuidad empresarial

Estado: documento de diseño interno — borrador no contractual.
Versión: 0.1
Fecha: 2026-12-13

## 1. Objetivo

Preparar la plataforma para operar bajo una marca comercial configurable (actualmente Tienda NP), ofrecer el servicio alojado, entregar código independiente de desarrollos contratados y permitir en el futuro una transferencia de la empresa o de determinados activos. Estas operaciones son distintas y nunca deben confundirse.

Este documento orienta el diseño del producto. No sustituye contratos revisados por un profesional jurídico ni constituye por sí solo una oferta de venta.

## 2. Conceptos que deben mantenerse separados

### 2.1 Servicio alojado en la plataforma

El cliente contrata el derecho de uso de una tienda dentro de la infraestructura operada por el proveedor.

- El proveedor mantiene y opera la plataforma, infraestructura y componentes compartidos.
- El cliente administra su negocio y conserva los derechos que le correspondan sobre sus datos y contenidos.
- El código central, herramientas internas, mecanismos de seguridad y componentes compartidos no se transfieren.
- El servicio, sus límites, precio, duración, soporte, disponibilidad y condiciones de cancelación se describen en el plan o contrato aplicable.
- La exportación de datos del cliente debe estar definida y no debe confundirse con la entrega del código fuente.

### 2.2 Entrega de código independiente de una tienda

Es una operación separada del servicio alojado. Solo se entrega una versión identificada y validada de los componentes que el contrato enumere expresamente.

Antes de una entrega se debe:
- Identificar al comprador y verificar la autorización de compra.
- Definir por escrito los componentes, versión, funcionalidades y derechos concedidos o transferidos.
- Separar el código específico del cliente del núcleo y servicios compartidos del proveedor.
- Excluir credenciales, secretos, claves, certificados privados, datos de otros clientes y herramientas internas.
- Revisar licencias de dependencias de terceros y obligaciones de atribución.
- Generar un inventario de archivos y dependencias, instrucciones y versión.
- Ejecutar pruebas de instalación y funcionamiento en un entorno aislado.
- Registrar la huella criptográfica del paquete, el resultado de validación, quién autorizó la entrega y cuándo se entregó.

La entrega no implica automáticamente:
- Venta de la empresa proveedora, su marca o plataforma central.
- Transferencia de código de otros clientes o de componentes compartidos.
- Cesión de servicios de terceros, cuentas cloud, dominios, certificados o credenciales.
- Inclusión de datos operativos del cliente; esos datos se exportan mediante un procedimiento separado y autorizado.
- Mantenimiento, alojamiento, actualizaciones o soporte futuros.

Los derechos concretos (licencia, cesión, exclusividad, modificación, redistribución y sublicencia) deben figurar expresamente en el contrato. No se presumirá una cesión total de propiedad intelectual por el mero hecho de entregar un ZIP.

### 2.3 Instalación, mantenimiento y soporte

Son servicios opcionales que pueden contratarse junto con la entrega del código o posteriormente.

El alcance debe indicar:
- Entorno de destino y responsabilidades sobre hosting, dominio y servicios externos.
- Qué incluye la instalación y qué queda fuera.
- Horas, plazos, canales y niveles de soporte.
- Frecuencia y alcance de actualizaciones.
- Tratamiento de vulnerabilidades y errores críticos.
- Copias de seguridad, recuperación y responsabilidades.
- Precio, vigencia, renovación y cancelación.

La cancelación del mantenimiento no revoca derechos de uso o propiedad que hayan sido concedidos válidamente en el contrato de código.

### 2.4 Transferencia de propiedad de la empresa o venta de activos

Es una operación corporativa independiente, no una modalidad de compra de tienda.

Podría implicar, según la operación y la legislación aplicable, transferencia de participaciones/acciones, activos determinados, propiedad intelectual, contratos o una combinación de estos. Requiere valoración, revisión de titularidad, pasivos, contratos, privacidad, obligaciones fiscales, autorizaciones y documentación legal específica.

No se ofrecerá ni ejecutará mediante el modal de descarga de tiendas. El sistema solo debe permitir registrar y documentar un proceso corporativo separado cuando exista autorización expresa.

## 3. Límites de propiedad y aislamiento

La arquitectura debe separar como mínimo:

1. Núcleo de plataforma: código compartido, autenticación central, administración global, seguridad, automatización y servicios multiempresa.
2. Aplicación de tienda: componentes exportables específicamente identificados.
3. Datos del cliente: catálogo, pedidos, clientes, imágenes y configuración, exportables por un flujo separado.
4. Infraestructura y servicios externos: hosting, bases de datos, almacenamiento, mensajería, dominios y credenciales, sujetos a sus propios contratos y políticas.

Ningún paquete de tienda podrá contener código, datos o secretos pertenecientes a otros clientes o al núcleo reservado del proveedor.

## 4. Flujo de entrega previsto en administración central

1. Seleccionar cliente y tienda.
2. Consultar contrato, modalidad adquirida y derechos autorizados.
3. Seleccionar una versión exportable aprobada.
4. Crear un expediente de entrega.
5. Construir el paquete en entorno aislado.
6. Analizar secretos, archivos, dependencias y licencias.
7. Instalar y probar el paquete en un entorno limpio.
8. Revisión y aprobación explícita del administrador principal.
9. Crear enlace privado de descarga, con caducidad y acceso controlado.
10. Registrar descarga, destinatario, versión, hash y evidencia de entrega.

La interfaz inicial puede gestionar expedientes y mostrar el estado del proceso, pero no debe habilitar descargas hasta que todas las etapas de construcción, aislamiento, validación y autorización estén implementadas.

## 5. Registro mínimo de auditoría

Cada expediente debe conservar:
- Identificador único.
- Cliente, empresa y tienda relacionadas.
- Modalidad comercial y referencia del contrato.
- Derechos autorizados y exclusiones.
- Versión y manifiesto de componentes.
- Hash criptográfico del paquete.
- Resultado de análisis y pruebas.
- Administrador que autorizó la entrega.
- Fecha de generación, aprobación, descarga y vencimiento del enlace.
- Incidencias, revocaciones y reentregas.

No almacenar secretos dentro del expediente ni en los logs.

## 6. Información que debe mostrarse al público

La portada institucional debe explicar con lenguaje claro:
- Uso de la plataforma alojada: se paga por el servicio y no se compra el núcleo del software.
- Código independiente: es una contratación separada, limitada a componentes enumerados y con derechos definidos por contrato.
- Instalación y mantenimiento: son opcionales y tienen alcance y precio propios.
- Datos del negocio: se gestionan y exportan separadamente del código.
- Venta de la empresa proveedora: no está incluida en una suscripción ni en la compra de una tienda; requiere negociación y documentación corporativa independiente.
- Dependencias externas y límites: servicios, licencias o infraestructura de terceros pueden requerir contratos propios.

La información pública debe evitar precios, garantías, exclusividades, plazos o derechos que no hayan sido aprobados formalmente.

## 7. Marca y continuidad

El nombre actual «Tienda NP» debe tratarse como marca configurable. Los identificadores internos, rutas, paquetes, licencias y registros no deben depender de que esa marca permanezca sin cambios.

Un cambio de nombre comercial no cambia por sí solo la titularidad jurídica, los contratos, las obligaciones ni la propiedad intelectual. Cualquier cambio de entidad propietaria debe documentarse por separado y reflejarse en contratos, privacidad, facturación, dominios y avisos aplicables.

## 8. Condiciones para habilitar la descarga real

La descarga seguirá deshabilitada hasta contar con:
- Inventario técnico fiable de componentes exportables.
- Separación comprobada del núcleo compartido.
- Modelo de derechos y contrato aprobados.
- Construcción reproducible de paquetes.
- Escaneo de secretos y revisión de dependencias/licencias.
- Pruebas automáticas de instalación y regresión.
- Almacenamiento privado, enlaces temporales y auditoría.
- Procedimiento de soporte, revocación y gestión de incidentes.

## 9. Decisiones pendientes para el contrato

Antes de vender una entrega concreta se debe aprobar, caso por caso:
- Si se concede licencia perpetua o se ceden derechos específicos.
- Si el cliente puede modificar, redistribuir o sublicenciar.
- Si la entrega es exclusiva o no exclusiva.
- Qué componentes y dependencias se incluyen.
- Qué datos se exportan y en qué formato.
- Qué servicios externos debe contratar el cliente.
- Qué garantías, responsabilidades y soporte se ofrecen.
- Qué legislación y jurisdicción rigen el acuerdo.
