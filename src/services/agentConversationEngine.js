// Motor conversacional determinista. Solo responde con datos consultados en el catálogo de la tienda.
const STOP_WORDS = new Set([
  'a','al','algo','algun','alguna','algunos','algunas','como','con','cual','cuales',
  'cuanto','cuanta','cuantos','cuantas','de','del','donde','el','ella','ellas','ellos',
  'en','es','esta','estan','este','esto','estos','fue','hay','la','las','le','les',
  'lo','los','mas','me','mi','mis','mucho','muy','necesito','para','por','puede',
  'pueden','que','quiero','quisiera','se','si','su','sus','tiene','tienen','un','una',
  'unas','unos','venden','ver','y','otro','otros','otra','otras'
]);

function normalizeText(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function tokenize(value) {
  return normalizeText(value).split(' ').filter(token => token.length > 2 && !STOP_WORDS.has(token));
}

function classifyIntent(message) {
  const text = normalizeText(message);
  if (/^(hola|buenos dias|buenas tardes|buenas noches|saludos|hey)(\s|$)/.test(text)) return 'greeting';
  if (/\b(otros modelos|otro modelo|otras opciones|mas modelos|alternativas|algo diferente)\b/.test(text)) return 'alternative_products';
  if (/\b(comprar|comprare|quiero uno|quiero una|hacer pedido|encargar|reservar|comprarlo|comprarla)\b/.test(text)) return 'purchase_intent';
  if (/\b(precio|precios|cuesta|cuestan|vale|valor|cuanto cuesta|cuanto vale)\b/.test(text)) return 'price_query';
  if (/\b(disponible|disponibilidad|queda|quedan|existencia|stock)\b/.test(text)) return 'availability_query';
  if (/\b(que tienen|que venden|catalogo|mostrar productos|ver productos|lista de productos)\b/.test(text)) return 'catalog_list';
  if (/\b(producto|productos|modelo|modelos|espejuelo|espejuelos|lente|lentes|montura|monturas)\b/.test(text)) return 'product_search';
  return 'general_question';
}

function isContextFollowUp(message) {
  const text = normalizeText(message);
  return /\b(ese|esa|eso|este|esta|esto|lo|la|el anterior|la anterior|ese modelo|esa montura|ese producto|me interesa|quiero ese|quiero esa|comprarlo|comprarla|y el precio|y cuanto|y disponibilidad)\b/.test(text) ||
    /^(precio|cuanto cuesta|cuanto vale|esta disponible|hay disponibilidad|me interesa|quiero comprarlo|quiero comprarla)$/.test(text);
}

function rankProducts(products, message) {
  const queryTokens = tokenize(message);
  if (!queryTokens.length) return [];
  return (products || []).map(product => {
    const nameTokens = new Set(tokenize(product.nombre));
    const descriptionTokens = new Set(tokenize(product.descripcion));
    const categoryTokens = new Set(tokenize(product.categoria));
    let score = 0;
    for (const token of queryTokens) {
      if (nameTokens.has(token)) score += 5;
      if (descriptionTokens.has(token)) score += 1;
      if (categoryTokens.has(token)) score += 2;
    }
    const normalizedName = normalizeText(product.nombre);
    if (normalizedName.length > 2 && normalizeText(message).includes(normalizedName)) score += 8;
    return { product, score };
  }).filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || Number(b.product.disponible) - Number(a.product.disponible));
}

function formatPrice(value) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat('es-ES', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(amount)
    : 'precio no disponible';
}

function productSummary(product) {
  const availability = product.disponible === true ? 'disponible' : 'no disponible actualmente';
  return product.nombre + ' — ' + formatPrice(product.precio) + ' (' + availability + ')';
}

function listProducts(products, excludedId = null) {
  const visible = (products || []).filter(product => product.disponible === true && String(product.id) !== String(excludedId));
  if (!visible.length) return 'No encuentro otros productos disponibles en el catálogo en este momento.';
  return 'Estas son algunas opciones disponibles: ' + visible.slice(0, 5).map(productSummary).join('; ') +
    (visible.length > 5 ? '. Puedo mostrarte más si me dices qué tipo buscas.' : '. ¿Cuál te interesa?');
}


export async function generateReservationReply({ supabase, storeId, agentName, message, storeConfig = {} }) {
  const text = normalizeText(message);
  const servicesResult = await supabase.from('products')
    .select('id,nombre,descripcion,precio,disponible,categoria')
    .eq('tienda', storeId).order('created_at', { ascending: false }).limit(100);
  if (servicesResult.error) throw servicesResult.error;
  const services = servicesResult.data || [];
  const greeting = /^(hola|buenos dias|buenas tardes|buenas noches|saludos|hey)(\s|$)/.test(text);
  const wantsList = /\b(servicios|tratamientos|catalogo|que ofrecen|que hacen|que servicios|lista)\b/.test(text);
  const wantsAvailability = /\b(disponibilidad|disponible|horario|horarios|turno|cita|hueco|libre)\b/.test(text);
  const wantsBooking = /\b(reservar|reserva|agendar|agenda|cita|turno)\b/.test(text);
  if (greeting) return { intent: 'greeting', matchedProductId: null,
    content: 'Hola. Soy ' + (agentName || 'el asistente') + ', el asistente de reservas. Puedo informarte sobre servicios, precios, horarios y disponibilidad. ¿Qué servicio te interesa?' };
  const available = services.filter(item => item.disponible === true);
  if (wantsList || (!services.length && !wantsAvailability)) {
    if (!available.length) return { intent: 'service_catalog', matchedProductId: null,
      content: 'En este momento no hay servicios publicados como disponibles. Puedes contactar directamente con el negocio para más información.' };
    return { intent: 'service_catalog', matchedProductId: null,
      content: 'Estos son los servicios disponibles: ' + available.slice(0, 8).map(item => item.nombre + (Number.isFinite(Number(item.precio)) ? ' — ' + formatPrice(item.precio) : '')).join('; ') + '. ¿Cuál deseas consultar?' };
  }
  const tokens = tokenize(message);
  const ranked = available.map(service => {
    const all = new Set([...tokenize(service.nombre), ...tokenize(service.descripcion), ...tokenize(service.categoria)]);
    return { service, score: tokens.reduce((sum, token) => sum + (all.has(token) ? 1 : 0), 0) };
  }).filter(item => item.score > 0).sort((a,b) => b.score-a.score);
  const selected = ranked[0]?.service || null;
  if (wantsAvailability) {
    const dateMatch = String(message).match(/\b(\d{4}-\d{2}-\d{2})\b/);
    if (!dateMatch) return { intent: 'availability_query', matchedProductId: selected ? String(selected.id) : null,
      content: 'Puedo revisar los horarios disponibles. Indícame la fecha en formato AAAA-MM-DD y, si corresponde, el servicio que deseas.' };
    const date = dateMatch[1];
    const dateObj = new Date(date + 'T12:00:00.000Z');
    if (!Number.isFinite(dateObj.getTime()) || dateObj.toISOString().slice(0,10) !== date) return { intent: 'availability_query', matchedProductId: null, content: 'La fecha no es válida. Envíamela en formato AAAA-MM-DD.' };
    const schedule = storeConfig?.horario || {};
    const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
    const opening = timePattern.test(schedule.apertura || '') ? schedule.apertura : '09:00';
    const closing = timePattern.test(schedule.cierre || '') ? schedule.cierre : '18:00';
    const days = Array.isArray(schedule.dias) ? schedule.dias.map(Number) : [1,2,3,4,5,6];
    const intervalValue = Number.parseInt(schedule.intervalo, 10);
    const interval = Number.isInteger(intervalValue) && intervalValue >= 5 && intervalValue <= 240 ? intervalValue : 60;
    if (!days.includes(dateObj.getUTCDay())) return { intent: 'availability_query', matchedProductId: selected ? String(selected.id) : null, content: 'El negocio no trabaja ese día. Indícame otra fecha y revisaré el horario.' };
    const { data: bookings, error: bookingsError } = await supabase.from('bookings').select('hora').eq('tienda', storeId).eq('fecha', date);
    if (bookingsError) throw bookingsError;
    const occupied = new Set((bookings || []).map(item => item.hora));
    const toMinutes = value => { const [h,m] = value.split(':').map(Number); return h*60+m; };
    const start = toMinutes(opening), end = toMinutes(closing), slots = [];
    const today = new Date().toISOString().slice(0,10), now = new Date();
    for (let minute=start; minute<end; minute+=interval) {
      const hour = String(Math.floor(minute/60)).padStart(2,'0') + ':' + String(minute%60).padStart(2,'0');
      const past = date === today && minute <= now.getHours()*60+now.getMinutes();
      if (!occupied.has(hour) && !past) slots.push(hour);
    }
    if (!slots.length) return { intent: 'availability_query', matchedProductId: selected ? String(selected.id) : null, content: 'No encuentro turnos libres para ' + date + '. Prueba con otra fecha.' };
    return { intent: 'availability_query', matchedProductId: selected ? String(selected.id) : null, content: 'Para ' + date + ' aparecen estos horarios libres: ' + slots.slice(0,8).join(', ') + (slots.length>8 ? '. Hay más horarios disponibles.' : '.') + ' Esta consulta no crea una reserva; confirma el turno mediante el formulario de reservas.' };
  }
  if (wantsBooking) return { intent: 'booking_request', matchedProductId: selected ? String(selected.id) : null,
    content: selected ? 'El servicio ' + selected.nombre + ' figura ' + (selected.disponible ? 'disponible' : 'no disponible') + (Number.isFinite(Number(selected.precio)) ? ' y su precio registrado es ' + formatPrice(selected.precio) : '') + '. Para reservar, completa el formulario de citas de esta página. No confirmaré una reserva hasta que el sistema la registre.' : 'Puedo orientarte sobre cómo reservar. Dime qué servicio te interesa y la fecha deseada. La reserva debe confirmarse mediante el formulario de citas.' };
  if (selected) return { intent: 'service_query', matchedProductId: String(selected.id),
    content: selected.nombre + ': ' + (selected.disponible ? 'servicio publicado como disponible' : 'servicio no disponible actualmente') + (Number.isFinite(Number(selected.precio)) ? '. Precio registrado: ' + formatPrice(selected.precio) : '') + (selected.descripcion ? '. ' + selected.descripcion.slice(0,240) : '') };
  return { intent: 'clarification', matchedProductId: null,
    content: 'Puedo ayudarte con los servicios, precios, horarios y disponibilidad de citas. Dime el nombre del servicio o la fecha que deseas consultar.' };
}

export async function generateCatalogReply({ supabase, storeId, agentName, message, contextProductId = null }) {
  const intent = classifyIntent(message);
  if (intent === 'greeting') {
    return {
      intent,
      matchedProductId: null,
      content: 'Hola. Soy ' + (agentName || 'el asistente') + ', el asistente de esta tienda. Puedo ayudarte a consultar productos, precios y disponibilidad. ¿Qué estás buscando?'
    };
  }

  const { data: products, error } = await supabase.from('products')
    .select('id,nombre,descripcion,precio,disponible,categoria')
    .eq('tienda', storeId)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) throw error;

  if (!products?.length) {
    return { intent, matchedProductId: null, content: 'Todavía no encuentro productos publicados en el catálogo de esta tienda.' };
  }

  if (intent === 'catalog_list') {
    return { intent, matchedProductId: null, content: listProducts(products) };
  }

  const ranked = rankProducts(products, message);
  let selected = ranked[0]?.product || null;
  if (ranked.length > 1 && ranked[0].score === ranked[1].score) {
    const tied = ranked.filter(item => item.score === ranked[0].score).slice(0, 4);
    return {
      intent: 'product_ambiguous',
      matchedProductId: null,
      content: 'Encontré varias opciones que podrían coincidir: ' + tied.map(item => item.product.nombre).join(', ') + '. ¿Cuál de ellas te interesa?'
    };
  }

  const contextFollowUp = isContextFollowUp(message);
  if ((!selected || contextFollowUp) && contextProductId) {
    const { data: contextProduct, error: contextError } = await supabase.from('products')
      .select('id,nombre,descripcion,precio,disponible,categoria')
      .eq('tienda', storeId).eq('id', Number(contextProductId)).maybeSingle();
    if (contextError) throw contextError;
    if (contextProduct && (!selected || contextFollowUp)) selected = contextProduct;
  }

  if (intent === 'alternative_products') {
    return {
      intent,
      matchedProductId: null,
      content: listProducts(products, contextProductId)
    };
  }

  if (!selected) {
    if (intent === 'general_question') {
      return {
        intent: 'clarification',
        matchedProductId: null,
        content: 'Puedo ayudarte con el catálogo, los precios y la disponibilidad. ¿Qué producto o modelo quieres consultar?'
      };
    }
    return {
      intent,
      matchedProductId: null,
      content: 'No pude identificar con seguridad el producto. Dime su nombre o alguna característica y lo buscaré en el catálogo.'
    };
  }

  const product = selected;
  const availability = product.disponible === true ? 'figura disponible en el catálogo' : 'figura actualmente no disponible';
  const price = 'Precio registrado: ' + formatPrice(product.precio) + '.';
  const description = typeof product.descripcion === 'string' && product.descripcion.trim()
    ? ' ' + product.descripcion.trim().slice(0, 280)
    : '';

  if (intent === 'purchase_intent') {
    return {
      intent,
      matchedProductId: String(product.id),
      content: 'Identifiqué tu interés en ' + product.nombre + '. ' + availability + '. ' + price +
        ' Esta conversación sigue en modo de prueba: no crea pedidos ni contacta al propietario o a WhatsApp. Para completar una compra real será necesaria la confirmación por el canal oficial.' + description
    };
  }
  if (intent === 'availability_query') {
    return { intent, matchedProductId: String(product.id), content: product.nombre + ' ' + availability + '. ' + price + description };
  }
  if (intent === 'price_query') {
    return {
      intent,
      matchedProductId: String(product.id),
      content: 'El precio registrado de ' + product.nombre + ' es ' + formatPrice(product.precio) +
        '. La moneda se presenta según la configuración comercial que se integre en la siguiente etapa.' + description
    };
  }
  return {
    intent: intent === 'general_question' ? 'product_search' : intent,
    matchedProductId: String(product.id),
    content: product.nombre + ': ' + availability + '. ' + price + description
  };
}


// Atención institucional inicial de Tienda NP. Reutiliza el motor determinista
// existente; no consulta catálogos de tiendas ni accede a datos de propietarios.
export function generatePlatformReply(message) {
  const text = normalizeText(message);
  if (!text) return 'Escribe tu pregunta y te orientaré sobre Tienda NP.';
  if (/\b(hola|buenos dias|buenas tardes|buenas noches|saludos|hey)\b/.test(text)) {
    return 'Hola. Soy Centinela, el asistente de Tienda NP. Puedo orientarte sobre la plataforma, creación de tiendas, ventas online, reservas y funcionamiento general. ¿Qué necesitas saber?';
  }
  if (/\b(precio|precios|cuanto cuesta|planes|plan|tarifa|mensualidad|pago)\b/.test(text)) {
    return 'Tienda NP ofrece planes comerciales para distintos tipos de negocio. El precio y las funciones disponibles se muestran en la sección de planes al iniciar el proceso de creación de una tienda. Si me dices qué tipo de negocio tienes, puedo orientarte sobre el modelo adecuado.';
  }
  if (/\b(reserva|reservas|cita|agenda|turno|consultorio|clinica)\b/.test(text)) {
    return 'La plataforma permite crear espacios de reservas y citas, con agenda y gestión de turnos. Es una opción para clínicas, consultorios, especialistas y negocios que trabajan mediante citas.';
  }
  if (/\b(tienda|crear|negocio|registr|empezar|comenzar|abrir)\b/.test(text)) {
    return 'Puedes iniciar la creación de tu negocio desde el botón «Crear Mi Tienda». El proceso te guía para elegir el modelo comercial y configurar tu espacio. La tienda tendrá su propia dirección y conservará su diseño y catálogo independientes.';
  }
  if (/\b(producto|catalogo|venta|vender|inventario|stock|envio|ecommerce|comercio)\b/.test(text)) {
    return 'El modelo de ventas permite publicar un catálogo de productos, administrar disponibilidad y organizar la operación comercial de tu tienda. Cada negocio gestiona su propio contenido desde su panel.';
  }
  if (/\b(pago|pagos|pasarela|cobrar|cobro|seguro|seguridad)\b/.test(text)) {
    return 'Tienda NP incorpora herramientas para organizar la gestión de pagos. Los métodos concretos disponibles dependen de la configuración comercial y del plan habilitado para cada negocio.';
  }
  if (/\b(whatsapp|mensaje|contacto|soporte|ayuda|telefono|correo)\b/.test(text)) {
    return 'La plataforma contempla canales de contacto y soporte para los negocios. La integración de atención por WhatsApp se incorporará en una etapa posterior. Por ahora, puedes consultar la información de contacto publicada en esta página.';
  }
  if (/\b(optica|opticas|receta|lentes|clinica|especializada|b2b)\b/.test(text)) {
    return 'Tienda NP contempla soluciones sectoriales para negocios especializados, incluidas ópticas y servicios profesionales. La disponibilidad de módulos específicos depende de la configuración y del plan contratado.';
  }
  if (/\b(dato|datos|privacidad|cliente|clientes|informacion|seguro|proteg)\b/.test(text)) {
    return 'Cada tienda mantiene su información comercial separada. La plataforma aplica controles de acceso para que los propietarios administren únicamente los datos autorizados de sus negocios.';
  }
  return 'Puedo orientarte sobre creación de tiendas, ventas online, catálogos, reservas, soluciones para negocios y funcionamiento general de Tienda NP. No tengo todavía una respuesta verificada para esa consulta. ¿Puedes concretar qué aspecto de la plataforma quieres conocer?';
}
