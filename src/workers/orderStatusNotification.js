const ORDER_STATUS_LABELS = Object.freeze({
  confirmado: 'confirmado',
  enviado: 'enviado',
  entregado: 'entregado'
});

const STORE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

export function buildOrderStatusNotification(event, order) {
  const storeId = typeof event?.store_id === 'string' ? event.store_id : '';
  const status = typeof event?.payload?.status === 'string' ? event.payload.status : '';
  const orderNumber = Number(order?.store_order_number || order?.id);

  if (!STORE_ID_RE.test(storeId) || !Object.hasOwn(ORDER_STATUS_LABELS, status)) return null;
  if (!Number.isSafeInteger(orderNumber) || orderNumber <= 0) return null;
  if (String(order?.tienda || '') !== storeId) return null;

  return {
    title: `Tu pedido #${orderNumber} fue ${ORDER_STATUS_LABELS[status]}`,
    body: 'Consulta los detalles y el seguimiento en Mis pedidos.',
    url: `/?tienda=${encodeURIComponent(storeId)}`,
    orderId: Number(order.id),
    orderNumber,
    status
  };
}
