# Comandia: reglas permanentes de desarrollo

## Jerarquía de permisos (regla del dueño, aplica a TODO lo nuevo y a lo que se modifique)

Los permisos y ajustes del superadministrador (dueño de la empresa, rol `admin`) **nunca pueden ser superados** por los de sus inferiores (gerente, caja, mesero, taquero, repartidor).

- Un gerente solo puede **encender** en su sucursal lo que la empresa tiene encendido (o lo que el dueño ya dejó encendido en esa sucursal). Apagar o ajustar siempre puede.
- Un gerente solo puede **delegar** a su personal funciones de módulos que estén activos en la empresa.
- Lo mismo para cualquier rol que pueda dar permisos o cambiar ajustes: nadie da lo que no se le dio desde arriba.
- Se valida **siempre en el servidor** (la pantalla solo lo refleja). Helpers: `src/tope.ts` (`exigirTope`), `topeCaja`/`excesosCaja` en `src/cajaCfg.ts`, `permisosBloqueados` en `src/rutas/admin/usuarios.ts`.
- En pantalla, lo bloqueado se ve **deshabilitado**, con el aviso «Lo activa el administrador de la empresa.» al pasar el cursor (no se oculta).
- Toda opción nueva con valor por sucursal (`clave@<sucursal>`) debe decidir cuál es su valor de empresa (`clave`) y aplicar el tope. Si una opción no tiene nivel de empresa, se avisa y se propone agregarlo.

## Dependencias entre opciones (regla del dueño, aplica a TODO lo nuevo y a lo que se modifique)

Si una opción solo tiene sentido con otra encendida y esa otra está apagada, la opción **no se esconde**: se ve opaca y bloqueada (sin poder cambiarla) y, al pasar el cursor, dice «Para activar esta opción, primero activa «X»».
- Se usa `dependeDe(elemento, idDelInterruptorPrincipal, 'Nombre de la opción principal')` de `public/js/comun.js` (estilo `.dep-bloq`). No usar `hidden` ni `ja-apagado` (este último ni deja pasar el cursor) para esto.
- Lo que estaba elegido se conserva; al encender la principal todo vuelve como estaba.
- Al crear una opción nueva, preguntarse de qué otra depende y registrarla; si depende de un módulo, tampoco se ofrece su permiso en Usuarios (`permisosBloqueados`).
- Lo que el servidor ya no considere con la principal apagada debe ignorarse también en el servidor.

## Otras reglas de producto
- Trabajar solo en `develop`; pasar a producción (`main`) solo cuando el dueño lo pida.
- Lo opcional llega apagado de fábrica; nada guarda solo (un solo botón «Guardar» fijo por página).
- Antes de rediseñar una pantalla, mostrar un mockup y esperar aprobación.
- Cada permiso nuevo aparece en Usuarios; cada función encendible, en «Ajustes» de su sección.
