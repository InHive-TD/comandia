/* Entrada general del personal (comandia.mx/login): correo + contraseña. El servidor dice en qué restaurante(s) coincide;
   el inicio de sesión real se hace en la dirección de ese restaurante y de ahí cada quien va a su pantalla según su rol. */
const $ = (id) => document.getElementById(id);
const PANTALLA_POR_ROL = { admin: 'admin/', gerente: 'admin/', caja: 'caja/', mesero: 'pedidos/', taquero: 'cocina/', repartidor: 'reparto/' };
let credenciales = null;   // solo en memoria, mientras la página está abierta

function vista(id) { for (const v of ['vista-login', 'vista-empresas']) $(v).hidden = v !== id; }

function irAPantalla(slug, usuario) {
  const destino = PANTALLA_POR_ROL[usuario.rol];
  if (!destino) throw new Error('Tu usuario no tiene una pantalla asignada. Pide al administrador que revise tu rol.');
  location.replace('/' + slug + '/' + destino);
}

async function entrarA(slug) {
  const base = '/' + slug + '/api/';
  let s = await pedir(base + 'sesion.php');
  fijarCsrf(s.csrf);
  if (s.autenticado) {   // había una sesión abierta en este navegador: se cierra para entrar con lo que se escribió, no con la de otra persona
    fijarCsrf(s.csrf); await enviarJson(base + 'logout.php', {});
    s = await pedir(base + 'sesion.php'); fijarCsrf(s.csrf);
  }
  const r = await enviarJson(base + 'login.php', { usuario: credenciales.correo, password: credenciales.password });
  fijarCsrf(r.csrf);
  credenciales = null;
  irAPantalla(slug, r.usuario);
}

$('ojo').addEventListener('click', () => {
  const p = $('login-password'); const ver = p.type === 'password';
  p.type = ver ? 'text' : 'password'; $('ojo').textContent = ver ? '🙈' : '👁'; $('ojo').setAttribute('aria-label', ver ? 'Ocultar contraseña' : 'Mostrar contraseña');
});
$('atras').addEventListener('click', (ev) => { ev.preventDefault(); credenciales = null; vista('vista-login'); });

$('form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const boton = ev.target.querySelector('button[type="submit"]');
  $('login-msg').textContent = ''; boton.disabled = true;
  try {
    credenciales = { correo: $('login-correo').value.trim(), password: $('login-password').value };
    const r = await enviarJson('/api/entrar.php', credenciales);
    $('login-password').value = '';
    if (r.empresas.length === 1) { await entrarA(r.empresas[0].slug); return; }
    const lista = $('lista-empresas'); lista.replaceChildren(); $('empresas-msg').textContent = '';
    for (const e of r.empresas) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn grande'; b.textContent = e.nombre;
      b.addEventListener('click', async () => { $('empresas-msg').textContent = ''; try { await entrarA(e.slug); } catch (err) { $('empresas-msg').textContent = err.message; } });
      lista.append(b);
    }
    vista('vista-empresas');
  } catch (err) {
    $('login-msg').textContent = err.message;
  } finally {
    boton.disabled = false;
  }
});
