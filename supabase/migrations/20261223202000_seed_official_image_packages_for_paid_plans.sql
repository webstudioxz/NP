-- Inicializa los paquetes oficiales en todos los planes de pago publicados.
-- Solo modifica la capacidad de imágenes; conserva precios base, servicios y demás condiciones.
DO $migration$
DECLARE
  v_plan record;
  v_levels jsonb := '[
    {"id":"imagenes_5","nombre":"Paquete de 5 imágenes adicionales","cantidad":5,"precio":1000,"activo":true},
    {"id":"imagenes_20","nombre":"Paquete de 20 imágenes adicionales","cantidad":20,"precio":4000,"activo":true},
    {"id":"imagenes_40","nombre":"Paquete de 40 imágenes adicionales","cantidad":40,"precio":8000,"activo":true},
    {"id":"imagenes_80","nombre":"Paquete de 80 imágenes adicionales","cantidad":80,"precio":16000,"activo":true},
    {"id":"imagenes_100","nombre":"Paquete de 100 imágenes adicionales","cantidad":100,"precio":20000,"activo":true}
  ]'::jsonb;
BEGIN
  FOR v_plan IN
    SELECT id
    FROM public.plans
    WHERE activo IS TRUE
      AND requiere_pago IS TRUE
      AND estado_publicacion = 'publicado'
    ORDER BY id
  LOOP
    PERFORM public.publish_plan_image_packages(v_plan.id, v_levels);
  END LOOP;
END;
$migration$;
