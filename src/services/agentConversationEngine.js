// Motor conversacional inicial: respuestas deterministas basadas exclusivamente en el catálogo real.
// No ejecuta acciones comerciales ni llama a proveedores externos.
const STOP_WORDS = new Set([
  'a','al','algo','algun','alguna','algunos','algunas','como','con','cual','cuales',
  'cuanto','cuanta','cuantos','cuantas','de','del','donde','el','ella','ellas','ellos',
  'en','es','esta','estan','este','esto','estos','fue','hay','la','las','le','les',
  'lo','los','mas','me','mi','mis','mucho','muy','necesito','para','por','puede',
  'pueden','que','quiero','quisiera','se','si','su','sus','tiene','tienen','un','una',
  'unas','unos','venden','ver','y'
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
  if (/\b(comprar|comprare|quiero uno|quiero una|hacer pedido|encargar|reservar)\b/.test(text)) return 'purchase_intent';
  if (/\b(precio|precios|cuesta|cuestan|vale|valor|cuanto cuesta)\b/.test(text)) return 'price_query';
  if (/\b(disponible|disponibilidad|hay|tienen|queda|quedan|existencia|stock)\b/.test(text)) return 'availability_query';
  if (/\b(producto|productos|modelo|modelos|espejuelo|espejuelos|lente|lentes|montura|monturas)\b/.test(text)) return 'product_search';
  return 'general_question';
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
      if (nameTokens.has(token)) score += 4;
      if (descriptionTokens.has(token)) score += 1;
      if (categoryTokens.has(token)) score += 1;
    }
    const normalizedName = normalizeText(product.nombre);
    if (normalizeText(message).includes(normalizedName) && normalizedName.length > 2) score += 5;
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

export async function generateCatalogReply({ supabase, storeId, agentName, message }) {
  const intent = classifyIntent(message);
  if (intent === 'greeting') {
    return {
      intent,
      matchedProductId: null,
      content: 'Hola. Soy ' + agentName + ', el asistente de esta tienda. Puedo ayudarte a consultar productos, precios y disponibilidad. ¿Qué estás buscando?'
    };
  }

  const { data: products, error } = await supabase.from('products')
    .select('id,nombre,descripcion,precio,disponible,categoria')
    .eq('tienda', storeId)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) throw error;

  const ranked = rankProducts(products || [], message);
  if (!ranked.length) {
    if (!products?.length) {
      return { intent, matchedProductId: null, content: 'Todavía no encuentro productos publicados en el catálogo de esta tienda.' };
    }
    return {
      intent,
      matchedProductId: null,
      content: 'No pude identificar con seguridad el producto que buscas. Dime su nombre o alguna característica para consultarlo en el catálogo.'
    };
  }

  const bestScore = ranked[0].score;
  const matches = ranked.filter(item => item.score === bestScore).slice(0, 3);
  if (matches.length > 1) {
    return {
      intent: 'product_ambiguous',
      matchedProductId: null,
      content: 'Encontré varios productos que podrían coincidir: ' +
        matches.map(item => item.product.nombre).join(', ') +
        '. ¿Cuál de ellos te interesa?'
    };
  }

  const product = matches[0].product;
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
        ' Este laboratorio es de prueba: no crea pedidos ni contacta al propietario o a WhatsApp. Para completar una compra real será necesaria la confirmación por el canal oficial.' + description
    };
  }
  if (intent === 'availability_query') {
    return {
      intent,
      matchedProductId: String(product.id),
      content: product.nombre + ' ' + availability + '. ' + price + description
    };
  }
  if (intent === 'price_query') {
    return {
      intent,
      matchedProductId: String(product.id),
      content: 'El precio registrado de ' + product.nombre + ' es ' + formatPrice(product.precio) + '. La moneda se mostrará según la configuración comercial de la tienda.' + description
    };
  }
  return {
    intent: intent === 'general_question' ? 'product_search' : intent,
    matchedProductId: String(product.id),
    content: product.nombre + ': ' + availability + '. ' + price + description
  };
}
