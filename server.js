require('dotenv').config();
const express  = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const cors     = require('cors');
const path     = require('path');
const https    = require('https');

const app  = express();
const PORT = process.env.PORT || 3000;
const MONGO_URI  = process.env.MONGO_URI  || 'mongodb://localhost:27017';
const DB_NAME    = process.env.DB_NAME    || 'barberia';
const JWT_SECRET = process.env.JWT_SECRET || 'villanosbarber_secret_2026';
const BASE_URL   = process.env.BASE_URL   || 'https://villanosbarber.onrender.com';
const SELLOS_PARA_PREMIO = 10;
const OFFSET_MEXICO_MS   = 6 * 60 * 60 * 1000;

// ── Middleware global ────────────────────────────────────────
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ── Rate limiting en /api/login ──────────────────────────────
const loginLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 10,
  message: { error: 'Demasiados intentos. Espera 15 minutos.' }
});

// ── JWT middleware ───────────────────────────────────────────
function authMiddleware(req, res, next) {
  const header = req.headers['authorization'] || '';
  const token  = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'No autenticado' });
  try {
    req.usuario = jwt.verify(token, JWT_SECRET);
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Token inválido o expirado' });
  }
}

// ── Datos por barbero ────────────────────────────────────────
// Admin ve todo. Un barbero solo ve SUS citas y SUS clientes (los que tiene asignados
// o los que han tenido una cita con él).
function barberoActual(req) {
  return req.usuario && req.usuario.rol === 'barbero' ? String(req.usuario.barberoId || '') : '';
}

async function filtroClientesDe(barberoId) {
  const ids = await db.collection('citas').distinct('clienteId', { barberoId });
  const oids = ids.filter(i => i && ObjectId.isValid(i)).map(i => new ObjectId(i));
  return { $or: [{ barberoId }, { _id: { $in: oids } }] };
}

async function clienteEsDe(barberoId, clienteId) {
  if (!ObjectId.isValid(clienteId)) return false;
  if (await db.collection('clientes').findOne({ _id: new ObjectId(clienteId), barberoId })) return true;
  return !!(await db.collection('citas').findOne({ clienteId: String(clienteId), barberoId }));
}

// Devuelve true si puede seguir; si no, ya respondio 403
async function puedeVerCliente(req, res, clienteId) {
  const mio = barberoActual(req);
  if (!mio) return true;
  try {
    if (await clienteEsDe(mio, clienteId)) return true;
    res.status(403).json({ error: 'Este cliente no es tuyo' });
  } catch (e) {
    console.error(e); res.status(500).json({ error: 'Error interno' });
  }
  return false;
}

async function puedeTocarCita(req, res, citaId) {
  const mio = barberoActual(req);
  if (!mio) return true;
  try {
    const cita = ObjectId.isValid(citaId)
      ? await db.collection('citas').findOne({ _id: new ObjectId(citaId) }) : null;
    if (cita && String(cita.barberoId || '') === mio) return true;
    res.status(403).json({ error: 'Esta cita no es tuya' });
  } catch (e) {
    console.error(e); res.status(500).json({ error: 'Error interno' });
  }
  return false;
}

// ── MongoDB ──────────────────────────────────────────────────
let db;
MongoClient.connect(MONGO_URI, {
  tls: true,
  tlsAllowInvalidCertificates: false,
  serverSelectionTimeoutMS: 10000
})
  .then(client => {
    db = client.db(DB_NAME);
    console.log('MongoDB conectado — DB:', DB_NAME);
    app.listen(PORT, () => console.log('Servidor en puerto', PORT));
  })
  .catch(err => { console.error('Error MongoDB:', err); process.exit(1); });

// ── Helpers ──────────────────────────────────────────────────
function ahoraEnMexico() {
  return new Date(Date.now() - OFFSET_MEXICO_MS);
}

function enviarWhatsapp(telefono, mensaje) {
  if (!telefono) return;
  const cfg = db.collection('config').findOne({ _id: 'principal' });
  Promise.resolve(cfg).then(c => {
    if (!c || !c.callmebot_apikey_negocio) return;
    const params = new URLSearchParams({
      phone: telefono, text: mensaje, apikey: c.callmebot_apikey_negocio
    });
    const url = 'https://api.callmebot.com/whatsapp.php?' + params.toString();
    https.get(url, r => r.on('data', () => {})).on('error', () => {});
  });
}

// ============================================================
//  RUTAS PÚBLICAS (sin auth)
// ============================================================

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.get('/api/nombre-negocio', async (_req, res) => {
  try {
    const cfg = await db.collection('config').findOne({ _id: 'principal' });
    const nombre = cfg?.negocio?.nombre || cfg?.negocioNombre || 'VillanosBarber';
    res.json({ negocioNombre: nombre });
  } catch (e) { res.json({ negocioNombre: 'VillanosBarber' }); }
});

// ── Login ────────────────────────────────────────────────────
app.post('/api/login', loginLimiter, async (req, res) => {
  try {
    const { usuario, password } = req.body || {};
    if (!usuario || !password)
      return res.status(400).json({ error: 'Faltan credenciales' });

    const cfg = await db.collection('config').findOne({ _id: 'principal' });

    // Admin
    if (cfg) {
      const userMatch  = usuario === (cfg.loginUsuario || 'admin');
      const passMatch  = cfg.loginPasswordHash
        ? await bcrypt.compare(password, cfg.loginPasswordHash)
        : password === (cfg.loginPassword || 'admin123');
      if (userMatch && passMatch) {
        const token = jwt.sign(
          { rol: 'admin', nombre: 'Administrador', barberoId: null },
          JWT_SECRET, { expiresIn: '8h' }
        );
        return res.json({ ok: true, rol: 'admin', barberoId: null,
          nombre: 'Administrador', token });
      }
    }

    // Barbero individual
    const barbero = await db.collection('barberos').findOne({ usuario });
    if (barbero) {
      const passOk = barbero.passwordHash
        ? await bcrypt.compare(password, barbero.passwordHash)
        : password === barbero.password;
      if (passOk) {
        const token = jwt.sign(
          { rol: 'barbero', nombre: barbero.nombre, barberoId: barbero._id.toString() },
          JWT_SECRET, { expiresIn: '8h' }
        );
        return res.json({ ok: true, rol: 'barbero', barberoId: barbero._id.toString(),
          nombre: barbero.nombre, token });
      }
    }

    return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error interno' });
  }
});

// ============================================================
//  RUTAS PROTEGIDAS
// ============================================================

// ── Config ──────────────────────────────────────────────────
app.get('/api/config', authMiddleware, async (_req, res) => {
  const cfg = await db.collection('config').findOne({ _id: 'principal' });
  if (!cfg) return res.json({});
  const { loginPassword, loginPasswordHash, loginUsuario,
          callmebot_apikey_negocio, ...seguro } = cfg;
  res.json(seguro);
});

app.put('/api/config', authMiddleware, soloAdmin, async (req, res) => {
  const { loginPassword, loginPasswordHash, loginUsuario,
          callmebot_apikey_negocio, ...datos } = req.body || {};
  await db.collection('config').updateOne(
    { _id: 'principal' }, { $set: datos }, { upsert: true }
  );
  res.json({ ok: true });
});

// ── Barberos ─────────────────────────────────────────────────
app.get('/api/barberos', authMiddleware, async (req, res) => {
  const mio = barberoActual(req);
  const filtroB = mio && ObjectId.isValid(mio) ? { _id: new ObjectId(mio) } : (mio ? { _id: null } : {});
  const lista = await db.collection('barberos').find(filtroB).toArray();
  res.json(lista.map(b => {
    const { password, passwordHash, callmebot_apikey, ...seg } = b;
    return { ...seg, id: b._id.toString() };
  }));
});

app.post('/api/barberos', authMiddleware, soloAdmin, async (req, res) => {
  const { nombre, telefono, usuario, password, color } = req.body || {};
  if (!nombre) return res.status(400).json({ error: 'Nombre requerido' });
  const doc = {
    nombre, telefono: telefono || '', usuario: usuario || '',
    color: color || '#3b82f6',
    passwordHash: password ? await bcrypt.hash(password, 10) : ''
  };
  const r = await db.collection('barberos').insertOne(doc);
  res.json({ ok: true, id: r.insertedId.toString() });
});

app.put('/api/barberos/:id', authMiddleware, async (req, res) => {
  const mio = barberoActual(req);
  if (mio && req.params.id !== mio) return res.status(403).json({ error: 'Solo puedes editar tu perfil' });
  const { password, ...datos } = req.body || {};
  if (password) datos.passwordHash = await bcrypt.hash(password, 10);
  if ('disponible' in datos) datos.disponible = !(datos.disponible === false || datos.disponible === 'false');
  await db.collection('barberos').updateOne(
    { _id: new ObjectId(req.params.id) }, { $set: datos }
  );
  res.json({ ok: true });
});

app.delete('/api/barberos/:id', authMiddleware, soloAdmin, async (req, res) => {
  await db.collection('barberos').deleteOne({ _id: new ObjectId(req.params.id) });
  res.json({ ok: true });
});

// ── Clientes ─────────────────────────────────────────────────
app.get('/api/clientes', authMiddleware, async (req, res) => {
  const q = req.query.q ? req.query.q.trim() : '';
  let filtro = q ? {
    $or: [
      { nombre: { $regex: q, $options: 'i' } },
      { telefono: { $regex: q, $options: 'i' } }
    ]
  } : {};
  const mio = barberoActual(req);
  if (mio) {
    const propios = await filtroClientesDe(mio);
    filtro = q ? { $and: [filtro, propios] } : propios;
  }
  const lista = await db.collection('clientes').find(filtro).limit(100).toArray();

  // Clientes viejos sin barbero asignado: se muestra el de su cita mas reciente
  const sinBarbero = lista.filter(c => !c.barberoId).map(c => c._id.toString());
  const deducido = {};
  if (sinBarbero.length) {
    const citas = await db.collection('citas')
      .find({ clienteId: { $in: sinBarbero }, barberoId: { $nin: [null, ''] } })
      .sort({ creadaEn: -1 }).toArray();
    citas.forEach(ci => { if (!deducido[ci.clienteId]) deducido[ci.clienteId] = ci.barberoId; });
  }
  res.json(lista.map(c => ({ ...c, id: c._id.toString(), barberoId: c.barberoId || deducido[c._id.toString()] || null })));
});

app.post('/api/clientes', authMiddleware, async (req, res) => {
  const { nombre, telefono, notas, barberoId } = req.body || {};
  if (!nombre) return res.status(400).json({ error: 'Nombre requerido' });
  const doc = {
    nombre: nombre.trim(),
    telefono: (telefono || '').trim(),
    notas: (notas || '').trim(),
    // un barbero crea clientes suyos; el admin puede asignarlo a quien quiera
    barberoId: barberoActual(req) || (barberoId ? String(barberoId) : null),
    creadoEn: new Date()
  };
  const r = await db.collection('clientes').insertOne(doc);
  // Crear tarjeta de lealtad vacía automáticamente
  await db.collection('sellos').insertOne({
    clienteId: r.insertedId.toString(),
    sellos: 0,
    premiosGanados: 0,
    historial: [],
    actualizadoEn: new Date()
  });
  res.json({ ok: true, id: r.insertedId.toString() });
});

app.put('/api/clientes/:id', authMiddleware, async (req, res) => {
  if (!(await puedeVerCliente(req, res, req.params.id))) return;
  const { nombre, telefono, notas, barberoId } = req.body || {};
  const cambios = { nombre, telefono, notas };
  // solo el admin reasigna el cliente de barbero
  if (!barberoActual(req) && barberoId !== undefined) cambios.barberoId = barberoId ? String(barberoId) : null;
  await db.collection('clientes').updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: cambios }
  );
  res.json({ ok: true });
});

app.delete('/api/clientes/:id', authMiddleware, async (req, res) => {
  if (!(await puedeVerCliente(req, res, req.params.id))) return;
  await db.collection('clientes').deleteOne({ _id: new ObjectId(req.params.id) });
  res.json({ ok: true });
});

// ── Sellos / Tarjeta de lealtad ──────────────────────────────
app.get('/api/clientes/:id/sellos', authMiddleware, async (req, res) => {
  if (!(await puedeVerCliente(req, res, req.params.id))) return;
  let tarjeta = await db.collection('sellos').findOne({ clienteId: req.params.id });
  if (!tarjeta) {
    // Crear si no existe
    const doc = {
      clienteId: req.params.id,
      sellos: 0, premiosGanados: 0,
      historial: [], actualizadoEn: new Date()
    };
    await db.collection('sellos').insertOne(doc);
    tarjeta = doc;
  }
  res.json({ ...tarjeta, id: tarjeta._id?.toString() });
});

app.post('/api/clientes/:id/sellos/agregar', authMiddleware, async (req, res) => {
  if (!(await puedeVerCliente(req, res, req.params.id))) return;
  try {
    const { cantidad = 1, barberoId, nota = '' } = req.body || {};
    const cant = Math.max(1, Math.min(5, parseInt(cantidad) || 1));

    let tarjeta = await db.collection('sellos').findOne({ clienteId: req.params.id });
    if (!tarjeta) {
      await db.collection('sellos').insertOne({
        clienteId: req.params.id,
        sellos: 0, premiosGanados: 0,
        historial: [], actualizadoEn: new Date()
      });
      tarjeta = await db.collection('sellos').findOne({ clienteId: req.params.id });
    }

    let sellosActuales = tarjeta.sellos + cant;
    let premioGanado  = false;
    let premiosNuevos = 0;

    while (sellosActuales >= SELLOS_PARA_PREMIO) {
      sellosActuales -= SELLOS_PARA_PREMIO;
      premiosNuevos++;
      premioGanado = true;
    }

    const evento = {
      fecha: new Date(),
      tipo: 'sello',
      cantidad: cant,
      barberoId: barberoId || null,
      nota,
      sellosResultantes: sellosActuales
    };

    await db.collection('sellos').updateOne(
      { clienteId: req.params.id },
      {
        $set:  { sellos: sellosActuales, actualizadoEn: new Date() },
        $inc:  { premiosGanados: premiosNuevos },
        $push: { historial: evento }
      }
    );

    // Notificar si ganó premio
    if (premioGanado) {
      const cliente = await db.collection('clientes').findOne(
        { _id: new ObjectId(req.params.id) }
      );
      if (cliente?.telefono) {
        enviarWhatsapp(
          cliente.telefono,
          `🎉 ¡Felicidades ${cliente.nombre}! Completaste tu tarjeta en VillanosBarber. ¡Tienes un corte GRATIS esperándote! Muestra este mensaje al llegar. 💈`
        );
      }
    }

    res.json({
      ok: true,
      sellos: sellosActuales,
      premioGanado,
      premiosNuevos,
      tarjetaUrl: `${BASE_URL}/tarjeta/${req.params.id}`
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error al agregar sellos' });
  }
});

app.post('/api/clientes/:id/sellos/canjear', authMiddleware, async (req, res) => {
  if (!(await puedeVerCliente(req, res, req.params.id))) return;
  try {
    const { nota = '' } = req.body || {};
    const tarjeta = await db.collection('sellos').findOne({ clienteId: req.params.id });
    if (!tarjeta || tarjeta.premiosGanados < 1)
      return res.status(400).json({ error: 'No hay premios pendientes' });

    const evento = {
      fecha: new Date(),
      tipo: 'canje',
      cantidad: 0,
      nota: nota || 'Premio canjeado',
      sellosResultantes: tarjeta.sellos
    };

    await db.collection('sellos').updateOne(
      { clienteId: req.params.id },
      {
        $inc:  { premiosGanados: -1 },
        $push: { historial: evento },
        $set:  { actualizadoEn: new Date() }
      }
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Error al canjear' });
  }
});

// ── Tarjeta pública (sin auth) — para compartir por WhatsApp ──
app.get('/tarjeta/:clienteId', async (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'tarjeta.html'));
});

app.get('/api/tarjeta-publica/:clienteId', async (req, res) => {
  try {
    const cliente = await db.collection('clientes').findOne(
      { _id: new ObjectId(req.params.clienteId) }
    );
    if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado' });

    const tarjeta = await db.collection('sellos').findOne(
      { clienteId: req.params.clienteId }
    );

    // Barbero del cliente: el asignado o, si no tiene, el de su cita mas reciente
    let barbero = null;
    let bid = cliente.barberoId;
    if (!bid) {
      const ult = await db.collection('citas')
        .find({ clienteId: req.params.clienteId, barberoId: { $nin: [null, ''] } })
        .sort({ creadaEn: -1 }).limit(1).toArray();
      bid = ult[0] && ult[0].barberoId;
    }
    if (bid && ObjectId.isValid(bid)) barbero = await db.collection('barberos').findOne({ _id: new ObjectId(bid) });
    const colorOk = c => (/^#[0-9a-fA-F]{6}$/.test(c || '') ? c : null);

    res.json({
      nombre: cliente.nombre,
      sellos: tarjeta?.sellos || 0,
      premiosGanados: tarjeta?.premiosGanados || 0,
      sellosParaPremio: SELLOS_PARA_PREMIO,
      negocioNombre: 'VillanosBarber',
      barberoNombre: barbero ? barbero.nombre : null,
      colorTarjeta: barbero ? colorOk(barbero.colorTarjeta) : null
    });
  } catch (e) {
    res.status(500).json({ error: 'Error' });
  }
});

// ── Citas (Agenda) ───────────────────────────────────────────
app.get('/api/citas', authMiddleware, async (req, res) => {
  const { fecha, barberoId } = req.query;
  const filtro = {};
  if (fecha) filtro.fecha = fecha;
  const mio = barberoActual(req);
  if (mio) filtro.barberoId = mio;            // un barbero solo ve sus citas
  else if (barberoId) filtro.barberoId = barberoId;
  const lista = await db.collection('citas').find(filtro).sort({ hora: 1 }).toArray();
  res.json(lista.map(c => ({ ...c, id: c._id.toString() })));
});

app.post('/api/citas', authMiddleware, async (req, res) => {
  const { clienteId, clienteNombre, barberoId, fecha, hora, servicio, notas } = req.body || {};
  if (!fecha || !hora) return res.status(400).json({ error: 'Fecha y hora requeridas' });
  const doc = {
    clienteId: clienteId || null,
    clienteNombre: clienteNombre || 'Sin nombre',
    barberoId: barberoActual(req) || barberoId || null,
    fecha, hora,
    servicio: servicio || '',
    notas: notas || '',
    estado: 'pendiente',
    avisoBarberoEnviado: false,
    creadaEn: new Date()
  };
  const r = await db.collection('citas').insertOne(doc);
  // Si el cliente todavia no tiene barbero, queda asignado al de esta cita
  try {
    if (doc.clienteId && doc.barberoId && ObjectId.isValid(doc.clienteId)) {
      const cli = await db.collection('clientes').findOne({ _id: new ObjectId(doc.clienteId) });
      if (cli && !cli.barberoId) {
        await db.collection('clientes').updateOne({ _id: cli._id }, { $set: { barberoId: String(doc.barberoId) } });
      }
    }
  } catch (e) { console.error('No se pudo asignar el barbero al cliente:', e.message); }
  // Aviso inmediato al barbero (no si él mismo agendó la cita); no frena la respuesta
  if (!barberoActual(req)) avisarNuevaCita(doc).catch(() => {});
  res.json({ ok: true, id: r.insertedId.toString() });
});

app.put('/api/citas/:id', authMiddleware, async (req, res) => {
  if (!(await puedeTocarCita(req, res, req.params.id))) return;
  // Protegemos avisoBarberoEnviado si ya fue enviado
  const cita = await db.collection('citas').findOne({ _id: new ObjectId(req.params.id) });
  const { avisoBarberoEnviado: _ignorar, ...datos } = req.body || {};
  if (barberoActual(req)) datos.barberoId = barberoActual(req);   // no puede pasarle la cita a otro
  // Solo resetear el aviso si cambió la hora/fecha
  const necesitaReset =
    (datos.hora && datos.hora !== cita?.hora) ||
    (datos.fecha && datos.fecha !== cita?.fecha);
  if (necesitaReset) datos.avisoBarberoEnviado = false;
  await db.collection('citas').updateOne(
    { _id: new ObjectId(req.params.id) }, { $set: datos }
  );
  res.json({ ok: true });
});

app.delete('/api/citas/:id', authMiddleware, async (req, res) => {
  if (!(await puedeTocarCita(req, res, req.params.id))) return;
  await db.collection('citas').deleteOne({ _id: new ObjectId(req.params.id) });
  res.json({ ok: true });
});

app.patch('/api/citas/:id/estado', authMiddleware, async (req, res) => {
  if (!(await puedeTocarCita(req, res, req.params.id))) return;
  const { estado } = req.body || {};
  await db.collection('citas').updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: { estado } }
  );
  res.json({ ok: true });
});

// ── Marcar llegada (walk-in o desde cita) y agregar sello ────
app.post('/api/citas/:id/llegada', authMiddleware, async (req, res) => {
  if (!(await puedeTocarCita(req, res, req.params.id))) return;
  try {
    const cita = await db.collection('citas').findOne({ _id: new ObjectId(req.params.id) });
    if (!cita) return res.status(404).json({ error: 'Cita no encontrada' });

    await db.collection('citas').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: { estado: 'atendido', llegadaEn: new Date() } }
    );

    // Agregar sello automáticamente si hay clienteId
    let sellosInfo = null;
    if (cita.clienteId) {
      const fakeReq = { params: { id: cita.clienteId }, body: { cantidad: 1, barberoId: cita.barberoId, nota: 'Visita: ' + cita.fecha } };
      let tarjeta = await db.collection('sellos').findOne({ clienteId: cita.clienteId });
      if (!tarjeta) {
        await db.collection('sellos').insertOne({ clienteId: cita.clienteId, sellos: 0, premiosGanados: 0, historial: [], actualizadoEn: new Date() });
        tarjeta = await db.collection('sellos').findOne({ clienteId: cita.clienteId });
      }
      let sellosActuales = tarjeta.sellos + 1;
      let premioGanado = false;
      let premiosNuevos = 0;
      while (sellosActuales >= SELLOS_PARA_PREMIO) {
        sellosActuales -= SELLOS_PARA_PREMIO;
        premiosNuevos++;
        premioGanado = true;
      }
      await db.collection('sellos').updateOne(
        { clienteId: cita.clienteId },
        { $set: { sellos: sellosActuales, actualizadoEn: new Date() }, $inc: { premiosGanados: premiosNuevos }, $push: { historial: { fecha: new Date(), tipo: 'sello', cantidad: 1, barberoId: cita.barberoId, nota: 'Auto: llegada ' + cita.fecha, sellosResultantes: sellosActuales } } }
      );
      sellosInfo = { sellos: sellosActuales, premioGanado, tarjetaUrl: `${BASE_URL}/tarjeta/${cita.clienteId}` };
      if (premioGanado) {
        const cliente = await db.collection('clientes').findOne({ _id: new ObjectId(cita.clienteId) });
        if (cliente?.telefono) enviarWhatsapp(cliente.telefono, `🎉 ¡Felicidades ${cliente.nombre}! Completaste tu tarjeta en VillanosBarber. ¡Tienes un corte GRATIS! 💈`);
      }
    }
    res.json({ ok: true, sellosInfo });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error' });
  }
});

// ── Scheduler — recordatorio al barbero por WhatsApp (lo manda el bot) ──
const AVISO_BARBERO_MIN = parseInt(process.env.AVISO_BARBERO_MIN || '30', 10);

function horaAMin(h) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(h || ''));
  return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null;
}
function horaBonita(h) {
  const t = horaAMin(h);
  const hh = Math.floor(t / 60), mm = t % 60;
  return `${hh % 12 === 0 ? 12 : hh % 12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'am' : 'pm'}`;
}

// Avisa por WhatsApp (vía el bot) al barbero cuando le agendan una cita nueva
async function avisarNuevaCita(cita) {
  if (!cita.barberoId) { console.log('📵 Aviso cita nueva: la cita no tiene barbero asignado'); return; }
  if (!BOT_URL || !BOT_KEY) { console.log('📵 Aviso cita nueva: faltan BOT_URL y/o BOT_KEY en este servicio'); return; }
  let barbero = null;
  try { barbero = await db.collection('barberos').findOne({ _id: new ObjectId(cita.barberoId) }); } catch (e) {}
  if (!barbero || !barbero.telefono) { console.log('📵 Aviso cita nueva: el barbero ' + (barbero ? barbero.nombre : '?') + ' no tiene telefono guardado'); return; }
  const ahoraMx = ahoraEnMexico().toISOString().slice(0, 10);
  const manana = new Date(ahoraEnMexico().getTime() + 86400000).toISOString().slice(0, 10);
  let dia = cita.fecha;
  if (cita.fecha === ahoraMx) dia = 'hoy';
  else if (cita.fecha === manana) dia = 'mañana';
  else { const [y, m, d] = String(cita.fecha).split('-'); dia = `${d}/${m}/${y}`; }
  const servicio = cita.servicio ? `\n💈 ${cita.servicio}` : '';
  const msg = `📅 *Nueva cita*\n*${cita.clienteNombre || 'Un cliente'}* agendó para ${dia} a las *${horaBonita(cita.hora)}*` + servicio;
  try {
    const r = await llamarBotJson('POST', '/enviar', { telefono: barbero.telefono, mensaje: msg });
    console.log(r.status === 200 && r.body.ok ? '📨 Aviso de cita nueva enviado a ' + barbero.nombre
      : '📵 Aviso cita nueva NO enviado (' + r.status + '): ' + (r.body && r.body.error || 'sin detalle'));
  } catch (e) { console.log('📵 Aviso cita nueva NO enviado: ' + e.message); }
}

async function revisarAvisosBarberos() {
  if (!db) return;
  const ahora = ahoraEnMexico();
  const hoy = ahora.toISOString().slice(0, 10);
  const ahoraMin = ahora.getUTCHours() * 60 + ahora.getUTCMinutes();
  const citas = await db.collection('citas').find({
    fecha: hoy,
    estado: { $nin: ['cancelado', 'atendido'] },
    avisoBarberoEnviado: { $ne: true }
  }).toArray();

  for (const cita of citas) {
    const t = horaAMin(cita.hora);
    if (t === null) continue;
    const falta = t - ahoraMin;
    if (falta < 0 || falta > AVISO_BARBERO_MIN) continue;   // aún no toca, o ya pasó

    let barbero = null;
    try { if (cita.barberoId) barbero = await db.collection('barberos').findOne({ _id: new ObjectId(cita.barberoId) }); } catch (e) {}
    let enviado = false;
    if (!barbero || !barbero.telefono) {
      enviado = true;   // sin barbero o sin teléfono: no hay a quién avisar, no se insiste
    } else {
      const servicio = cita.servicio ? `\n💈 ${cita.servicio}` : '';
      const msg = `✂️ *Recordatorio*\nTienes cita a las *${horaBonita(cita.hora)}* con *${cita.clienteNombre || 'un cliente'}*` +
                  (falta > 0 ? ` (en ${falta} min)` : ' (ahora)') + servicio;
      try {
        const r = await llamarBotJson('POST', '/enviar', { telefono: barbero.telefono, mensaje: msg });
        enviado = r.status === 200 && r.body && r.body.ok;
        console.log(enviado ? '📨 Recordatorio enviado a ' + barbero.nombre
          : '📵 Recordatorio NO enviado (' + r.status + '): ' + (r.body && r.body.error || 'sin detalle'));
      } catch (e) {
        console.log('📵 Recordatorio NO enviado: ' + e.message);
        if (e.codigo === 503 && (!BOT_URL || !BOT_KEY)) {   // bot no configurado: respaldo con CallMeBot
          enviarWhatsapp(barbero.telefono, msg.replace(/\*/g, ''));
          enviado = true;
        }
        // si el bot está configurado pero falla, se reintenta en el siguiente minuto
      }
    }
    if (enviado) await db.collection('citas').updateOne({ _id: cita._id }, { $set: { avisoBarberoEnviado: true } });
  }
}
setInterval(() => { revisarAvisosBarberos().catch(e => console.error('Avisos barbero:', e.message)); }, 60 * 1000);

// ── Google Wallet — pass genérico (JWT no firmado criptográf.) ─
// Para producción real se necesita cuenta de Google Pay & Wallet Console
// Esta implementación crea un "loyalty pass" usando la Passes API JWT
app.get('/api/wallet-pass/:clienteId', authMiddleware, async (req, res) => {
  if (!(await puedeVerCliente(req, res, req.params.clienteId))) return;
  try {
    const cliente = await db.collection('clientes').findOne(
      { _id: new ObjectId(req.params.clienteId) }
    );
    if (!cliente) return res.status(404).json({ error: 'Cliente no encontrado' });

    const tarjeta = await db.collection('sellos').findOne({ clienteId: req.params.clienteId });
    const sellos  = tarjeta?.sellos || 0;

    // URL de la tarjeta web (funcional ahora mismo)
    const tarjetaUrl = `${BASE_URL}/tarjeta/${req.params.clienteId}`;

    // Google Wallet "Save to Google Wallet" link
    // Requiere configuración en Google Pay & Wallet Console para ser real
    // Por ahora generamos la URL de la tarjeta web + WhatsApp
    const wa = `https://wa.me/${(cliente.telefono||'').replace(/\D/g,'')}?text=` +
      encodeURIComponent(`💈 Tu tarjeta VillanosBarber:\n${tarjetaUrl}\n\nSellos: ${sellos}/${SELLOS_PARA_PREMIO}`);

    res.json({
      ok: true,
      tarjetaUrl,
      whatsappUrl: wa,
      sellos,
      sellosParaPremio: SELLOS_PARA_PREMIO
    });
  } catch (e) {
    res.status(500).json({ error: 'Error generando pase' });
  }
});

// ── WhatsApp: control del bot (servicio aparte en Render) ────
// Variables de entorno de ESTE servidor:
//   BOT_URL = https://nombre-de-tu-bot.onrender.com
//   BOT_KEY = la misma clave que pusiste en el bot
const BOT_URL = (process.env.BOT_URL || '').replace(/\/+$/, '');
const BOT_KEY = process.env.BOT_KEY || '';

function soloAdmin(req, res, next) {
  if (!req.usuario || req.usuario.rol !== 'admin')
    return res.status(403).json({ error: 'Solo el administrador puede usar esto' });
  next();
}

function llamarBot(metodo, ruta) {
  return new Promise((resolve, reject) => {
    if (!BOT_URL || !BOT_KEY)
      return reject(Object.assign(new Error('El bot no está configurado (faltan BOT_URL y BOT_KEY)'), { codigo: 503 }));
    const url = new URL(BOT_URL + ruta);
    const lib = url.protocol === 'http:' ? require('http') : https;
    const req = lib.request(url, {
      method: metodo,
      timeout: 15000,
      headers: { 'x-bot-key': BOT_KEY, 'Content-Length': 0 }
    }, resp => {
      let data = '';
      resp.on('data', c => { data += c; });
      resp.on('end', () => {
        try { resolve({ status: resp.statusCode, body: JSON.parse(data || '{}') }); }
        catch (e) { reject(Object.assign(new Error('Respuesta inválida del bot'), { codigo: 502 })); }
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('El bot no responde'), { codigo: 504 })));
    req.on('error', e => reject(Object.assign(e, { codigo: e.codigo || 502 })));
    req.end();
  });
}

function llamarBotJson(metodo, ruta, cuerpo) {
  return new Promise((resolve, reject) => {
    if (!BOT_URL || !BOT_KEY)
      return reject(Object.assign(new Error('El bot no está configurado'), { codigo: 503 }));
    const payload = Buffer.from(JSON.stringify(cuerpo || {}));
    const url = new URL(BOT_URL + ruta);
    const lib = url.protocol === 'http:' ? require('http') : https;
    const req = lib.request(url, {
      method: metodo, timeout: 20000,
      headers: { 'x-bot-key': BOT_KEY, 'Content-Type': 'application/json', 'Content-Length': payload.length }
    }, resp => {
      let data = '';
      resp.on('data', c => { data += c; });
      resp.on('end', () => {
        try { resolve({ status: resp.statusCode, body: JSON.parse(data || '{}') }); }
        catch (e) { reject(Object.assign(new Error('Respuesta inválida del bot'), { codigo: 502 })); }
      });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('El bot no responde'), { codigo: 504 })));
    req.on('error', e => reject(Object.assign(e, { codigo: e.codigo || 502 })));
    req.end(payload);
  });
}

function rutaBot(metodo, rutaBotRemota) {
  return async (_req, res) => {
    try {
      const r = await llamarBot(metodo, rutaBotRemota);
      res.status(r.status).json(r.body);
    } catch (e) {
      const codigo = e.codigo || 502;
      res.status(codigo).json({
        error: codigo === 503 ? e.message : 'No se pudo hablar con el bot (puede estar iniciando). Reintenta en unos segundos.'
      });
    }
  };
}

app.get( '/api/whatsapp/estado',     authMiddleware, soloAdmin, rutaBot('GET',  '/qr/estado'));
app.post('/api/whatsapp/activar',    authMiddleware, soloAdmin, rutaBot('POST', '/qr/activar'));
app.post('/api/whatsapp/detener',    authMiddleware, soloAdmin, rutaBot('POST', '/qr/detener'));
app.post('/api/whatsapp/desvincular',authMiddleware, soloAdmin, rutaBot('POST', '/qr/cerrar-sesion'));
app.post('/api/whatsapp/reconectar', authMiddleware, soloAdmin, rutaBot('POST', '/qr/reconectar'));

// ── Estadísticas básicas ─────────────────────────────────────
app.get('/api/stats', authMiddleware, async (req, res) => {
  const ahora = ahoraEnMexico();
  const hoy   = ahora.toISOString().slice(0, 10);
  const mio = barberoActual(req);
  if (mio) {
    const propios = await db.collection('clientes').find(await filtroClientesDe(mio)).project({ _id: 1 }).toArray();
    const ids = propios.map(c => String(c._id));
    const prem = await db.collection('sellos').aggregate([
      { $match: { clienteId: { $in: ids } } },
      { $group: { _id: null, total: { $sum: '$premiosGanados' } } }
    ]).toArray();
    return res.json({
      clientes: ids.length,
      citasHoy: await db.collection('citas').countDocuments({ fecha: hoy, barberoId: mio }),
      barberos: 1,
      premiosPendientes: prem[0]?.total || 0
    });
  }
  const [clientes, citasHoy, barberos, premiosPendientes] = await Promise.all([
    db.collection('clientes').countDocuments(),
    db.collection('citas').countDocuments({ fecha: hoy }),
    db.collection('barberos').countDocuments(),
    db.collection('sellos').aggregate([
      { $group: { _id: null, total: { $sum: '$premiosGanados' } } }
    ]).toArray()
  ]);
  res.json({
    clientes,
    citasHoy,
    barberos,
    premiosPendientes: premiosPendientes[0]?.total || 0
  });
});