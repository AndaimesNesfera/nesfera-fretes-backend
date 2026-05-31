/**
 * ═══════════════════════════════════════════════════
 *  NESFERA — SISTEMA DE FRETES · Backend API
 *  Node.js + Express + Supabase + Brevo API
 *  Envia recibos em PDF pelo e-mail rh@andaimesnesfera.com
 * ═══════════════════════════════════════════════════
 */

require('dotenv').config();
const express = require('express');
const cors    = require('cors');
const jwt     = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const path    = require('path');

const app  = express();
const PORT = process.env.PORT || 3001;

// ─── Middlewares ─────────────────────────────────────────────────────────────
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ─── Supabase ────────────────────────────────────────────────────────────────
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

// ─── Auth ─────────────────────────────────────────────────────────────────────
function hashPwd(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) { h = Math.imul(31, h) + s.charCodeAt(i) | 0; }
  return h.toString(36);
}

function auth(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer '))
    return res.status(401).json({ error: 'Token não fornecido' });
  try {
    req.user = jwt.verify(header.slice(7), process.env.JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Token inválido ou expirado' });
  }
}

// ─── Health ───────────────────────────────────────────────────────────────────
app.get('/health', (req, res) =>
  res.json({ status: 'ok', service: 'nesfera-fretes', ts: new Date().toISOString() })
);

// ─── Login ────────────────────────────────────────────────────────────────────
app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password)
    return res.status(400).json({ error: 'Usuário e senha obrigatórios' });

  const ADMIN_USER = process.env.ADMIN_USER || 'admin';
  const ADMIN_HASH = process.env.ADMIN_HASH || hashPwd('Ne1505@15');

  if (username !== ADMIN_USER || hashPwd(password) !== ADMIN_HASH)
    return res.status(401).json({ error: 'Usuário ou senha incorretos' });

  const token = jwt.sign({ username }, process.env.JWT_SECRET, { expiresIn: '12h' });
  res.json({ token, nome: username });
});

// ─── ENVIO DE EMAIL COM PDF — Brevo API ───────────────────────────────────────
// Recebe: { to, subject, htmlBody, pdfBase64, filename }
// Envia: e-mail com o PDF do recibo em anexo via Brevo
app.post('/api/send-email', auth, async (req, res) => {
  const { to, subject, htmlBody, pdfBase64, filename } = req.body;

  if (!to)
    return res.status(400).json({ error: 'Destinatário obrigatório' });
  if (!process.env.BREVO_API_KEY)
    return res.status(500).json({ error: 'BREVO_API_KEY não configurada. Adicione no .env ou Railway.' });

  try {
    const fromEmail = process.env.SMTP_FROM_EMAIL || 'rh@andaimesnesfera.com';
    const fromName  = process.env.SMTP_FROM_NAME  || 'Andaimes Nesfera — Fretes';

    const payload = {
      sender:      { name: fromName, email: fromEmail },
      to:          [{ email: to }],
      replyTo:     { email: fromEmail, name: fromName },
      subject:     subject || 'Recibo de Frete — Andaimes Nesfera',
      htmlContent: htmlBody || '<p>Segue em anexo o recibo do frete realizado.</p>'
    };

    // Anexa o PDF se enviado
    if (pdfBase64) {
      let b64 = pdfBase64;
      if (b64.includes(',')) b64 = b64.split(',')[1]; // remove data URI prefix
      payload.attachment = [{
        content: b64,
        name:    filename || 'recibo_frete.pdf'
      }];
    }

    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method:  'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key':       process.env.BREVO_API_KEY
      },
      body: JSON.stringify(payload)
    });

    if (!resp.ok) {
      const errText = await resp.text();
      console.error('Brevo erro:', resp.status, errText);
      throw new Error(`Brevo ${resp.status}: ${errText}`);
    }

    const result = await resp.json();
    console.log('✅ Email enviado — messageId:', result.messageId, '→', to);
    res.json({ success: true, messageId: result.messageId });

  } catch (e) {
    console.error('Erro no envio de email:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── CRUD GENÉRICO — helper ───────────────────────────────────────────────────
const STORES = ['fretes', 'colaboradores', 'config'];

// Listar
app.get('/api/fretes', auth, async (req, res) => {
  const { data, error } = await supabase
    .from('fretes').select('id, data').order('id', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  res.json((data || []).map(r => ({ id: r.id, ...r.data })));
});

// Criar frete
app.post('/api/fretes', auth, async (req, res) => {
  const { id: _id, ...d } = req.body;
  const { data, error } = await supabase
    .from('fretes').insert({ data: d }).select('id, data').single();
  if (error) return res.status(500).json({ error: error.message });
  res.status(201).json({ id: data.id, ...data.data });
});

// Atualizar frete (marcar pago, etc.)
app.put('/api/fretes/:id', auth, async (req, res) => {
  const { id: _id, ...d } = req.body;
  const { data, error } = await supabase
    .from('fretes').update({ data: d }).eq('id', req.params.id).select('id, data').single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ id: data.id, ...data.data });
});

// Excluir frete
app.delete('/api/fretes/:id', auth, async (req, res) => {
  const { error } = await supabase.from('fretes').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// Listar colaboradores
app.get('/api/colaboradores', auth, async (req, res) => {
  const { data, error } = await supabase.from('colaboradores').select('id, data');
  if (error) return res.status(500).json({ error: error.message });
  res.json((data || []).map(r => ({ id: r.id, ...r.data })));
});

// Criar colaborador
app.post('/api/colaboradores', auth, async (req, res) => {
  const { id: _id, ...d } = req.body;
  const { data, error } = await supabase
    .from('colaboradores').insert({ data: d }).select('id, data').single();
  if (error) return res.status(500).json({ error: error.message });
  res.status(201).json({ id: data.id, ...data.data });
});

// Atualizar colaborador
app.put('/api/colaboradores/:id', auth, async (req, res) => {
  const { id: _id, ...d } = req.body;
  const { data, error } = await supabase
    .from('colaboradores').update({ data: d }).eq('id', req.params.id).select('id, data').single();
  if (error) return res.status(500).json({ error: error.message });
  res.json({ id: data.id, ...data.data });
});

// Excluir colaborador
app.delete('/api/colaboradores/:id', auth, async (req, res) => {
  const { error } = await supabase.from('colaboradores').delete().eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// Config
app.get('/api/config', auth, async (req, res) => {
  const { data } = await supabase.from('config').select('data').eq('id', 1).single();
  res.json(data?.data || {});
});

app.put('/api/config', auth, async (req, res) => {
  const { error } = await supabase
    .from('config').upsert({ id: 1, data: req.body }, { onConflict: 'id' });
  if (error) return res.status(500).json({ error: error.message });
  res.json({ success: true });
});

// ─── Inicializar banco ────────────────────────────────────────────────────────
async function initDB() {
  try {
    const { data } = await supabase.from('config').select('id').eq('id', 1).single();
    if (!data) {
      await supabase.from('config').upsert({
        id: 1,
        data: {
          adminUser: 'admin',
          adminHash: hashPwd('Ne1505@15'),
          dias: 7,
          email: '',
          banco: '',
          pix: ''
        }
      });
      console.log('✅ Config padrão criada');
    }
  } catch (e) {
    console.error('⚠️  initDB:', e.message);
  }
}

// ─── Start ────────────────────────────────────────────────────────────────────
app.listen(PORT, async () => {
  console.log(`\n🚛  Nesfera Fretes Backend · http://localhost:${PORT}`);
  console.log(`    Health: http://localhost:${PORT}/health`);
  await initDB();
});
