import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
    new URL('../supabase/migrations/20261222163620_create_store_from_payment_ticket_atomically.sql', import.meta.url),
    'utf8'
);
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');

function getFunctionBody(sql) {
    const start = sql.indexOf('AS $function$');
    const end = sql.indexOf('$function$;', start + 13);
    assert.notEqual(start, -1, 'No se encontró el cuerpo de la función SQL');
    assert.notEqual(end, -1, 'No se encontró el cierre de la función SQL');
    return sql.slice(start + 13, end);
}

const body = getFunctionBody(migration);
const routeStart = server.indexOf("app.post('/api/crear-tienda-cliente'");
const routeEnd = server.indexOf("\n});", routeStart);
assert.notEqual(routeStart, -1, 'No se encontró la ruta de creación de tiendas');
assert.notEqual(routeEnd, -1, 'No se encontró el cierre de la ruta');
const route = server.slice(routeStart, routeEnd);

test('la RPC es SECURITY DEFINER y fija un search_path seguro', () => {
    assert.match(migration, /LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path = pg_catalog, public, pg_temp/i);
    assert.match(migration, /REVOKE ALL ON FUNCTION public\.create_store_from_payment_ticket\(uuid, text, jsonb\) FROM PUBLIC/i);
    assert.match(migration, /REVOKE ALL ON FUNCTION public\.create_store_from_payment_ticket\(uuid, text, jsonb\) FROM anon, authenticated/i);
    assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.create_store_from_payment_ticket\(uuid, text, jsonb\) TO service_role/i);
});

test('la RPC rechaza ticket inexistente y propietario diferente', () => {
    assert.match(body, /IF NOT FOUND THEN\s+RAISE EXCEPTION 'Payment ticket not found'.*?ERRCODE = 'P0002'/is);
    assert.match(body, /v_payment\.owner_id IS NOT NULL AND v_payment\.owner_id <> p_owner_id/);
    assert.match(body, /ERRCODE = '42501'/);
    assert.match(body, /v_payment\.owner_id IS NOT NULL/);
});

test('la RPC exige ticket pendiente, sin tienda previa y con plan/referencia coincidentes', () => {
    assert.match(body, /v_payment\.plan IS DISTINCT FROM p_store_data->>'plan'/);
    assert.match(body, /p_store_data->'configuracion'->>'_codigo_pago' IS DISTINCT FROM p_payment_code/);
    assert.match(body, /IF v_payment\.estado <> 'pendiente' THEN/);
    assert.match(body, /AND estado = 'pendiente'\s+AND store_id IS NULL/);
});

test('un reintento idempotente solo recupera la tienda del mismo propietario y ticket', () => {
    assert.match(body, /IF v_payment\.store_id IS NOT NULL THEN/);
    assert.match(body, /v_existing\.owner_id = p_owner_id/);
    assert.match(body, /v_existing\.configuracion->>'_codigo_pago' = p_payment_code/);
    assert.match(body, /'created', false/);
    assert.match(body, /RAISE EXCEPTION 'Payment ticket is already linked'/);
});

test('crear tienda y enlazar ticket ocurren dentro de la misma función transaccional', () => {
    const insertPosition = body.indexOf('INSERT INTO public.stores');
    const updatePosition = body.indexOf('UPDATE public.pagos_planes');
    assert.notEqual(insertPosition, -1);
    assert.notEqual(updatePosition, -1);
    assert.ok(insertPosition < updatePosition, 'La tienda debe insertarse antes de enlazar el ticket');
    assert.match(body, /SELECT \*\s+INTO v_payment\s+FROM public\.pagos_planes\s+WHERE codigo = p_payment_code\s+FOR UPDATE/is);
    assert.match(body, /IF NOT FOUND THEN\s+RAISE EXCEPTION 'Payment ticket could not be linked'/is);
    assert.match(body, /Any failure above or in the store trigger rolls back both records/);
});

test('la RPC solo acepta campos permitidos y valida tipos/rangos antes del INSERT', () => {
    assert.match(body, /Store data contains unsupported fields/);
    assert.match(body, /'id', 'nombre', 'descripcion', 'icono', 'categorias'/);
    assert.match(body, /'configuracion', 'plan', 'fecha_vencimiento', 'estado_pago'/);
    assert.match(body, /'max_productos', 'suscripcion_snapshot', 'activa', 'pausada'/);
    assert.match(body, /'es_superadmin'/);
    assert.match(body, /Invalid product limit/);
    assert.match(body, /p_store_data->>'activa'\)::boolean IS TRUE/);
});

test('la ruta exige autenticación y pasa a la RPC el propietario autenticado', () => {
    assert.match(route, /requireSupabaseAuth/);
    assert.match(route, /p_owner_id:\s*user_id/);
    assert.match(route, /p_payment_code:\s*codigoPago/);
    assert.match(route, /p_store_data:\s*rpcStoreData/);
    assert.match(route, /supabase\.rpc\(\s*'create_store_from_payment_ticket'/);
});

test('la ruta pagada no conserva una inserción directa ni una asociación posterior separada', () => {
    const paidBranchStart = route.indexOf('if (esPago) {', route.indexOf('let store;'));
    const freeBranchStart = route.indexOf('} else {', paidBranchStart);
    assert.notEqual(paidBranchStart, -1);
    assert.notEqual(freeBranchStart, -1);
    const paidBranch = route.slice(paidBranchStart, freeBranchStart);
    assert.match(paidBranch, /supabase\.rpc\(/);
    assert.doesNotMatch(paidBranch, /\.from\(['"]stores['"]\)\.insert/);
    assert.doesNotMatch(paidBranch, /\.from\(['"]pagos_planes['"]\)\.update/);
    assert.match(paidBranch, /creationResult\.store\.owner_id !== user_id/);
    assert.match(paidBranch, /creationResult\.store\.id !== slug/);
});

test('la ruta recupera una tienda ya enlazada sin volver a crearla', () => {
    assert.match(route, /if \(payment\.store_id\)/);
    assert.match(route, /linkedStore\.configuracion\?\._codigo_pago === codigoPago/);
    assert.match(route, /recuperada: true/);
    assert.match(route, /Este ticket ya fue utilizado o vinculado a otra tienda/);
});

test('una carrera concurrente devuelve la tienda ya creada sin duplicar eventos', () => {
    assert.match(route, /typeof creationResult\.created !== 'boolean'/);
    assert.match(route, /creationResult\.store\.configuracion\?\._codigo_pago !== codigoPago/);
    assert.match(route, /\(creationResult\.created && creationResult\.store\.id !== slug\)/);
    assert.match(route, /slug = store\.id;[\s\S]*?if \(!creationResult\.created\) \{\s+(?:await recordSentinelaStage\([\s\S]*?\);\s+)?return res\.json\(\{ success: true, slug, store, recuperada: true \}\);/);
    assert.match(route, /select\('id,configuracion'\)[\s\S]*?if \(esPago && exist\.configuracion\?\._codigo_pago === codigoPago\)/);
    assert.match(route, /return res\.json\(\{ success: true, slug: exist\.id, store: exist, recuperada: true \}\)/);
});


test('un ticket pagado se valida por su snapshot sin consultar el estado actual del catálogo', () => {
    const catalogLookup = route.indexOf("supabase.from('plans')", route.indexOf("app.post('/api/crear-tienda-cliente'"));
    const paymentCode = route.indexOf("const codigoPago = typeof codigo_pago");
    const paidValidation = route.indexOf('validatePaymentSnapshotForStore');
    assert.notEqual(catalogLookup, -1);
    assert.notEqual(paymentCode, -1);
    assert.notEqual(paidValidation, -1);
    assert.ok(paymentCode < catalogLookup, 'El código del ticket debe conocerse antes de decidir consultar el catálogo');
    const catalogGuard = route.slice(paymentCode, route.indexOf('const complementoIds', catalogLookup));
    assert.match(catalogGuard, /if \(!codigoPago\)/);
    assert.match(catalogGuard, /selectedPlan\.activo !== true/);
    assert.match(route.slice(paidValidation - 700, paidValidation + 500), /validatePaymentSnapshotForStore/);
    assert.match(route, /maxProd = ticketValidation\.max_productos/);
});
