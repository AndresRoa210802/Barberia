
const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const https = require('https');
const path = require('path');
const { MongoClient, ObjectId } = require('mongodb');

const app = express();

app.use(express.json());
app.use(cors({ origin: true, credentials: true }));

// ─── ARCHIVOS ESTÁTICOS DE DENTIZAC ──────────────────────────────────────────
// Siempre utiliza la carpeta public que pertenece a este server.js.
const PUBLIC_DIR = path.join(__dirname, 'public');

app.use(express.static(PUBLIC_DIR));

// ─── MongoDB ─────────────────────────────────────────────────────────────────

const MONGO_URI = process.env.MONGO_URI || '';
let db;

async function conectarDB() {
  if (!MONGO_URI) {
    console.error('❌ Falta la variable MONGO_URI');
    process.exit(1);
  }

  try {
    const client = new MongoClient(MONGO_URI);
    await client.connect();

    db = client.db('clinica');

    console.log('✅ Conectado a MongoDB Atlas');

    const cfg = await db.collection('config').findOne({
      _id: 'principal'
    });

    if (!cfg) {
      await db.collection('config').insertOne({
        _id: 'principal',
        clinica: {
          nombre: 'Clínica Dental',
          direccion: '',
          telefono: ''
        },
        loginUsuario: 'admin',
        loginPassword: 'admin123',
        msg_dentista: '📅 Recordatorio: Tienes cita con *{paciente}* hoy a las *{hora}* ({minutos} min)',
        msg_paciente: 'Hola {nombre} 👋 Te recuerdo tu cita con {dentista} hoy {fecha} a las {hora}. ¡Te esperamos!',
        msg_llegada: '✅ Tu paciente *{paciente}* ya llegó para la cita de las {hora}.',
        minutos_aviso_dentista: 30,
        minutos_aviso_paciente: 60
      });

      console.log('📋 Configuración inicial creada');
    }

  } catch (err) {
    console.error('❌ Error conectando MongoDB:', err.message);
    process.exit(1);
  }
}

// ─── CALLMEBOT WHATSAPP ──────────────────────────────────────────────────────

function enviarWA(telefono, apikey, mensaje) {
  return new Promise((resolve) => {
    if (!telefono || !apikey) {
      return resolve({
        ok: false,
        error: 'Sin teléfono o apikey'
      });
    }

    const tel = telefono.replace(/\D/g, '');

    const url = `https://api.callmebot.com/whatsapp.php?phone=${tel}&apikey=${apikey}&text=${encodeURIComponent(mensaje)}`;

    https.get(url, (res) => {
      let data = '';

      res.on('data', chunk => data += chunk);

      res.on('end', () => {
        console.log(`[WA] ✓ Enviado a ${telefono} (status ${res.statusCode})`);

        resolve({
          ok: res.statusCode === 200
        });
      });

    }).on('error', (err) => {
      console.error('[WA] Error:', err.message);

      resolve({
        ok: false,
        error: err.message
      });
    });
  });
}

function linkWA(telefono, mensaje) {
  return `https://wa.me/${telefono.replace(/\D/g, '')}?text=${encodeURIComponent(mensaje)}`;
}

// ─── SCHEDULER ────────────────────────────────────────────────────────────────

const OFFSET_MEXICO_MS = 6 * 60 * 60 * 1000;

cron.schedule('* * * * *', async () => {
  if (!db) return;

  try {
    const cfg = await db.collection('config').findOne({
      _id: 'principal'
    });

    if (!cfg) return;

    const ahoraMexico = new Date(Date.now() - OFFSET_MEXICO_MS);

    const citas = await db.collection('citas')
      .find({ estado: { $ne: 'cancelada' } })
      .toArray();

    for (const cita of citas) {
      if (!cita.fecha || !cita.hora) continue;

      const [anio, mes, dia] = cita.fecha.split('-').map(Number);
      const [hora, minuto] = cita.hora.split(':').map(Number);

      const citaMexico = new Date(
        Date.UTC(anio, mes - 1, dia, hora, minuto, 0)
      );

      const diffMin = Math.round(
        (citaMexico - ahoraMexico) / 60000
      );

      if (!ObjectId.isValid(cita.pacienteId) ||
          !ObjectId.isValid(cita.dentistaId)) {
        continue;
      }

      const paciente = await db.collection('pacientes').findOne({
        _id: new ObjectId(cita.pacienteId)
      });

      const dentista = await db.collection('dentistas').findOne({
        _id: new ObjectId(cita.dentistaId)
      });

      if (!paciente || !dentista) continue;

      const minDen = cfg.minutos_aviso_dentista || 30;

      // Aviso al dentista
      if (
        diffMin >= 0 &&
        diffMin <= minDen &&
        !cita.aviso_dentista_enviado &&
        dentista.telefono &&
        dentista.callmebot_apikey
      ) {
        const msg = (cfg.msg_dentista ||
          '📅 Cita con *{paciente}* a las *{hora}*')
          .replace('{paciente}', paciente.nombre)
          .replace('{hora}', cita.hora)
          .replace('{fecha}', cita.fecha)
          .replace('{minutos}', diffMin)
          .replace('{dentista}', dentista.nombre);

        const r = await enviarWA(
          dentista.telefono,
          dentista.callmebot_apikey,
          msg
        );

        if (r.ok) {
          await db.collection('citas').updateOne(
            { _id: cita._id },
            { $set: { aviso_dentista_enviado: true } }
          );

          console.log(`[SCHEDULER] Aviso dentista → ${dentista.nombre}`);
        }
      }

      // Aviso al paciente
      const minPac = cfg.minutos_aviso_paciente || 60;

      if (
        diffMin > 0 &&
        diffMin <= minPac &&
        !cita.aviso_paciente_enviado &&
        paciente.telefono
      ) {
        const msg = (cfg.msg_paciente ||
          'Hola {nombre}, tu cita es hoy a las {hora}')
          .replace('{nombre}', paciente.nombre)
          .replace('{dentista}', dentista.nombre)
          .replace('{fecha}', cita.fecha)
          .replace('{hora}', cita.hora);

        const apikey = cfg.paciente_apikey || dentista.callmebot_apikey;

        if (apikey) {
          const r = await enviarWA(
            paciente.telefono,
            apikey,
            msg
          );

          if (r.ok) {
            await db.collection('citas').updateOne(
              { _id: cita._id },
              { $set: { aviso_paciente_enviado: true } }
            );

            console.log(`[SCHEDULER] Aviso paciente → ${paciente.nombre}`);
          }
        }
      }
    }

  } catch (err) {
    console.error('[SCHEDULER] Error:', err.message);
  }
});

// Keep-alive
cron.schedule('*/14 * * * *', () => {
  console.log('[KEEP-ALIVE] Servidor activo:', new Date().toLocaleTimeString());
});

// ─── API: CONFIGURACIÓN ──────────────────────────────────────────────────────

app.get('/api/config', async (req, res) => {
  try {
    const cfg = await db.collection('config').findOne({
      _id: 'principal'
    });

    if (!cfg) return res.json({});

    res.json({ ...cfg });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/config', async (req, res) => {
  try {
    await db.collection('config').updateOne(
      { _id: 'principal' },
      { $set: req.body },
      { upsert: true }
    );

    res.json({ ok: true });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/config-mensajes', async (req, res) => {
  try {
    const cfg = await db.collection('config').findOne({
      _id: 'principal'
    });

    res.json(cfg || {});

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/config-mensajes', async (req, res) => {
  try {
    await db.collection('config').updateOne(
      { _id: 'principal' },
      { $set: req.body },
      { upsert: true }
    );

    res.json({ ok: true });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── DENTISTAS ────────────────────────────────────────────────────────────────

app.get('/api/dentistas', async (req, res) => {
  try {
    const lista = await db.collection('dentistas').find().toArray();

    res.json(lista.map(d => ({
      ...d,
      id: d._id.toString()
    })));

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/dentistas', async (req, res) => {
  try {
    const {
      nombre,
      telefono,
      especialidad,
      callmebot_apikey,
      loginUsuario,
      loginPassword
    } = req.body;

    if (!nombre) {
      return res.status(400).json({ error: 'Falta el nombre' });
    }

    const result = await db.collection('dentistas').insertOne({
      nombre,
      telefono: telefono || '',
      especialidad: especialidad || '',
      callmebot_apikey: callmebot_apikey || '',
      loginUsuario: loginUsuario || '',
      loginPassword: loginPassword || '',
      activo: true,
      creado: new Date()
    });

    const nuevo = await db.collection('dentistas').findOne({
      _id: result.insertedId
    });

    res.json({
      ...nuevo,
      id: nuevo._id.toString()
    });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/dentistas/:id', async (req, res) => {
  try {
    const update = { ...req.body };

    if (!update.loginPassword) {
      delete update.loginPassword;
    }

    await db.collection('dentistas').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: update }
    );

    const upd = await db.collection('dentistas').findOne({
      _id: new ObjectId(req.params.id)
    });

    res.json({
      ...upd,
      id: upd._id.toString()
    });

  } catch (e) {
    res.status(404).json({ error: 'No encontrado' });
  }
});

app.delete('/api/dentistas/:id', async (req, res) => {
  try {
    await db.collection('dentistas').deleteOne({
      _id: new ObjectId(req.params.id)
    });

    res.json({ ok: true });

  } catch (e) {
    res.status(404).json({ error: 'No encontrado' });
  }
});

// ─── USUARIOS ────────────────────────────────────────────────────────────────

app.get('/api/usuarios', async (req, res) => {
  try {
    const lista = await db.collection('usuarios').find({}).toArray();

    res.json(lista.map(u => ({
      id: u._id.toString(),
      nombre: u.nombre,
      loginUsuario: u.loginUsuario,
      loginPassword: u.loginPassword,
      rol: u.rol,
      dentistaId: u.dentistaId ? u.dentistaId.toString() : null,
      activo: u.activo !== false
    })));

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/usuarios', async (req, res) => {
  try {
    const {
      nombre,
      loginUsuario,
      loginPassword,
      rol,
      dentistaId,
      activo
    } = req.body;

    if (!nombre || !loginUsuario || !loginPassword) {
      return res.status(400).json({
        error: 'nombre, loginUsuario y loginPassword son obligatorios'
      });
    }

    const existe = await db.collection('usuarios').findOne({
      loginUsuario
    });

    if (existe) {
      return res.status(400).json({
        error: 'Ese nombre de usuario ya existe'
      });
    }

    const doc = {
      nombre,
      loginUsuario,
      loginPassword,
      rol: rol || 'dentista',
      dentistaId: dentistaId || null,
      activo: activo !== false,
      creadoEn: new Date()
    };

    const result = await db.collection('usuarios').insertOne(doc);

    res.json({
      id: result.insertedId.toString(),
      ...doc
    });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/usuarios/:id', async (req, res) => {
  try {
    const update = { ...req.body };

    delete update.id;

    if (!update.loginPassword) {
      delete update.loginPassword;
    }

    await db.collection('usuarios').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: update }
    );

    res.json({ ok: true });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/usuarios/:id', async (req, res) => {
  try {
    await db.collection('usuarios').deleteOne({
      _id: new ObjectId(req.params.id)
    });

    res.json({ ok: true });

  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

// ─── PACIENTES ───────────────────────────────────────────────────────────────

app.get('/api/pacientes', async (req, res) => {
  try {
    const lista = await db.collection('pacientes').find().toArray();

    res.json(lista.map(p => ({
      ...p,
      id: p._id.toString()
    })));

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/pacientes', async (req, res) => {
  try {
    const result = await db.collection('pacientes').insertOne({
      ...req.body,
      creado: new Date()
    });

    const nuevo = await db.collection('pacientes').findOne({
      _id: result.insertedId
    });

    res.json({
      ...nuevo,
      id: nuevo._id.toString()
    });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/pacientes/:id', async (req, res) => {
  try {
    await db.collection('pacientes').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: req.body }
    );

    const upd = await db.collection('pacientes').findOne({
      _id: new ObjectId(req.params.id)
    });

    res.json({
      ...upd,
      id: upd._id.toString()
    });

  } catch (e) {
    res.status(404).json({ error: 'No encontrado' });
  }
});

app.delete('/api/pacientes/:id', async (req, res) => {
  try {
    await db.collection('pacientes').deleteOne({
      _id: new ObjectId(req.params.id)
    });

    await db.collection('citas').deleteMany({
      pacienteId: req.params.id
    });

    res.json({ ok: true });

  } catch (e) {
    res.status(404).json({ error: 'No encontrado' });
  }
});

// ─── CITAS ───────────────────────────────────────────────────────────────────

app.get('/api/citas', async (req, res) => {
  try {
    const lista = await db.collection('citas').find().toArray();

    res.json(lista.map(c => ({
      ...c,
      id: c._id.toString()
    })));

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/citas', async (req, res) => {
  try {
    const result = await db.collection('citas').insertOne({
      ...req.body,
      estado: req.body.estado || 'pendiente',
      aviso_dentista_enviado: false,
      aviso_paciente_enviado: false,
      paciente_llego: false,
      creado: new Date()
    });

    const nueva = await db.collection('citas').findOne({
      _id: result.insertedId
    });

    res.json({
      ...nueva,
      id: nueva._id.toString()
    });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/citas/:id', async (req, res) => {
  try {
    await db.collection('citas').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: req.body }
    );

    const upd = await db.collection('citas').findOne({
      _id: new ObjectId(req.params.id)
    });

    res.json({
      ...upd,
      id: upd._id.toString()
    });

  } catch (e) {
    res.status(404).json({ error: 'No encontrada' });
  }
});

app.delete('/api/citas/:id', async (req, res) => {
  try {
    await db.collection('citas').deleteOne({
      _id: new ObjectId(req.params.id)
    });

    res.json({ ok: true });

  } catch (e) {
    res.status(404).json({ error: 'No encontrada' });
  }
});

// ─── TRATAMIENTOS ────────────────────────────────────────────────────────────

app.get('/api/tratamientos/:pacienteId', async (req, res) => {
  try {
    const lista = await db.collection('tratamientos').find({
      pacienteId: req.params.pacienteId
    }).toArray();

    res.json(lista.map(t => ({
      ...t,
      id: t._id.toString()
    })));

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/tratamientos', async (req, res) => {
  try {
    const result = await db.collection('tratamientos').insertOne({
      ...req.body,
      creado: new Date()
    });

    const nuevo = await db.collection('tratamientos').findOne({
      _id: result.insertedId
    });

    res.json({
      ...nuevo,
      id: nuevo._id.toString()
    });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/tratamientos/:id', async (req, res) => {
  try {
    await db.collection('tratamientos').updateOne(
      { _id: new ObjectId(req.params.id) },
      { $set: req.body }
    );

    const upd = await db.collection('tratamientos').findOne({
      _id: new ObjectId(req.params.id)
    });

    res.json({
      ...upd,
      id: upd._id.toString()
    });

  } catch (e) {
    res.status(404).json({ error: 'No encontrado' });
  }
});

app.delete('/api/tratamientos/:id', async (req, res) => {
  try {
    await db.collection('tratamientos').deleteOne({
      _id: new ObjectId(req.params.id)
    });

    res.json({ ok: true });

  } catch (e) {
    res.status(404).json({ error: 'No encontrado' });
  }
});

// ─── RADIOGRAFÍAS ────────────────────────────────────────────────────────────

app.get('/api/radiografias/:pacienteId', async (req, res) => {
  try {
    const lista = await db.collection('radiografias').find({
      pacienteId: req.params.pacienteId
    }).toArray();

    res.json(lista.map(r => ({
      ...r,
      id: r._id.toString()
    })));

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/radiografias', async (req, res) => {
  try {
    const result = await db.collection('radiografias').insertOne({
      ...req.body,
      subido: new Date()
    });

    const nuevo = await db.collection('radiografias').findOne({
      _id: result.insertedId
    });

    res.json({
      ...nuevo,
      id: nuevo._id.toString()
    });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/radiografias/:id', async (req, res) => {
  try {
    await db.collection('radiografias').deleteOne({
      _id: new ObjectId(req.params.id)
    });

    res.json({ ok: true });

  } catch (e) {
    res.status(404).json({ error: 'No encontrado' });
  }
});

// ─── NOTIFICACIONES MANUALES ─────────────────────────────────────────────────

app.post('/api/notificar/:citaId', async (req, res) => {
  try {
    const cita = await db.collection('citas').findOne({
      _id: new ObjectId(req.params.citaId)
    });

    if (!cita) {
      return res.status(404).json({ error: 'No encontrada' });
    }

    const paciente = await db.collection('pacientes').findOne({
      _id: new ObjectId(cita.pacienteId)
    });

    const dentista = await db.collection('dentistas').findOne({
      _id: new ObjectId(cita.dentistaId)
    });

    const cfg = await db.collection('config').findOne({
      _id: 'principal'
    });

    const tipo = req.body.tipo || 'llegada';
    const resultados = [];

    if (
      tipo === 'llegada' &&
      dentista?.telefono &&
      dentista?.callmebot_apikey
    ) {
      const msg = (cfg?.msg_llegada ||
        '✅ *{paciente}* llegó para la cita de las {hora}')
        .replace('{paciente}', paciente?.nombre || 'Paciente')
        .replace('{hora}', cita.hora)
        .replace('{dentista}', dentista.nombre);

      const r = await enviarWA(
        dentista.telefono,
        dentista.callmebot_apikey,
        msg
      );

      resultados.push({
        destino: 'dentista',
        ...r
      });

      await db.collection('citas').updateOne(
        { _id: cita._id },
        { $set: { paciente_llego: true } }
      );
    }

    if (
      tipo === 'recordatorio_dentista' &&
      dentista?.telefono &&
      dentista?.callmebot_apikey
    ) {
      const msg = (cfg?.msg_dentista ||
        '📅 Cita con *{paciente}* a las *{hora}*')
        .replace('{paciente}', paciente?.nombre || 'Paciente')
        .replace('{hora}', cita.hora)
        .replace('{fecha}', cita.fecha)
        .replace('{minutos}', 'Manual')
        .replace('{dentista}', dentista.nombre);

      const r = await enviarWA(
        dentista.telefono,
        dentista.callmebot_apikey,
        msg
      );

      resultados.push({
        destino: 'dentista',
        ...r
      });
    }

    if (tipo === 'recordatorio_paciente' && paciente?.telefono) {
      const msg = (cfg?.msg_paciente ||
        'Hola {nombre}, tu cita es hoy a las {hora}')
        .replace('{nombre}', paciente.nombre)
        .replace('{dentista}', dentista?.nombre || 'tu dentista')
        .replace('{fecha}', cita.fecha)
        .replace('{hora}', cita.hora);

      const apikey = cfg?.paciente_apikey || dentista?.callmebot_apikey;

      if (apikey) {
        const r = await enviarWA(
          paciente.telefono,
          apikey,
          msg
        );

        resultados.push({
          destino: 'paciente',
          ...r
        });

      } else {
        resultados.push({
          destino: 'paciente_manual',
          ok: true,
          link: linkWA(paciente.telefono, msg),
          mensaje: msg
        });
      }
    }

    res.json({
      ok: true,
      resultados
    });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── LINK WHATSAPP ────────────────────────────────────────────────────────────

app.get('/api/wa-link/:citaId', async (req, res) => {
  try {
    const cita = await db.collection('citas').findOne({
      _id: new ObjectId(req.params.citaId)
    });

    if (!cita) {
      return res.status(404).json({ error: 'No encontrada' });
    }

    const paciente = await db.collection('pacientes').findOne({
      _id: new ObjectId(cita.pacienteId)
    });

    const dentista = await db.collection('dentistas').findOne({
      _id: new ObjectId(cita.dentistaId)
    });

    const cfg = await db.collection('config').findOne({
      _id: 'principal'
    });

    if (!paciente?.telefono) {
      return res.status(400).json({ error: 'Sin teléfono' });
    }

    const msg = (cfg?.msg_paciente ||
      'Hola {nombre}, tu cita es hoy a las {hora}')
      .replace('{nombre}', paciente.nombre)
      .replace('{dentista}', dentista?.nombre || 'tu dentista')
      .replace('{fecha}', cita.fecha)
      .replace('{hora}', cita.hora);

    res.json({
      link: linkWA(paciente.telefono, msg),
      mensaje: msg
    });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── EXPORTAR CSV ────────────────────────────────────────────────────────────

app.get('/api/export', async (req, res) => {
  try {
    const citas = await db.collection('citas').find().toArray();
    const pacientes = await db.collection('pacientes').find().toArray();
    const dentistas = await db.collection('dentistas').find().toArray();

    let csv = 'Fecha,Hora,Paciente,Dentista,Estado,Llegó,Notas\n';

    citas.forEach(c => {
      const pac = pacientes.find(
        p => p._id.toString() === c.pacienteId
      );

      const den = dentistas.find(
        d => d._id.toString() === c.dentistaId
      );

      csv += `"${c.fecha}","${c.hora}","${pac?.nombre || '?'}","${den?.nombre || '?'}","${c.estado}","${c.paciente_llego ? 'Sí' : 'No'}","${(c.notas || '').replace(/"/g, "'")}"\n`;
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="clinica.csv"'
    );

    res.send('\uFEFF' + csv);

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── VERIFICAR ARCHIVOS DE DENTIZAC ──────────────────────────────────────────

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    proyecto: 'Dentizac - Clínica Dental',
    publicDir: PUBLIC_DIR,
    indexExiste: require('fs').existsSync(
      path.join(PUBLIC_DIR, 'index.html')
    )
  });
});

// ─── ARRANQUE ─────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;

conectarDB().then(() => {
  app.listen(PORT, () => {
    console.log('\n' + '═'.repeat(50));
    console.log('  ✅ DENTIZAC - CLÍNICA DENTAL');
    console.log(`  🌐 http://localhost:${PORT}`);
    console.log(`  📂 Archivos: ${PUBLIC_DIR}`);
    console.log('  🗄️ MongoDB Atlas');
    console.log('  📱 WhatsApp: CallMeBot');
    console.log('  ⏰ Scheduler activo (UTC-6 México)');
    console.log('═'.repeat(50) + '\n');
  });
});
