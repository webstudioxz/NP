(() => {
  'use strict';

  // Bloqueo preventivo: la URL del POS no concede acceso por sí sola.
  // La interfaz y sus datos permanecerán inaccesibles hasta desplegar
  // autorización de dispositivo, identidad de trabajador y sesión revocable.
  const gate = document.getElementById('posAuthGate');
  if (gate) gate.hidden = false;
})();
