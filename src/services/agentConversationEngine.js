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
