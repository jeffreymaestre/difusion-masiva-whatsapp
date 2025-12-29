// send-bulk.js
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const qrcode = require('qrcode-terminal');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason
} = require('@whiskeysockets/baileys');

// ========================= Config =========================
const DRY_RUN = (process.env.DRY_RUN || 'false').toLowerCase() === 'true';
const MIN_DELAY_MS = Number(process.env.MIN_DELAY_MS || 7000);
const MAX_DELAY_MS = Number(process.env.MAX_DELAY_MS || 12000);
const BATCH_SIZE   = Number(process.env.BATCH_SIZE   || 10);
const BATCH_PAUSE_MS = Number(process.env.BATCH_PAUSE_MS || 30000);

const MESSAGE = `🚀 ¡Llegó Vite a Valledupar! 🛵
La nueva app para pedir mototaxis rápido, fácil y seguro.

👉 Para usuarios:
Ya no tienes que salir a la calle a buscar mototaxi, solo abre la app, pide tu servicio y listo ✅.

👉 Para conductores:
Con Vite puedes recibir carreras directo en tu celular.

Además, en este lanzamiento puedes ganar dinero extra refiriendo:

💸 $2.000 por cada mototaxi que invites (cuando complete 2 viajes).

💸 $1.000 por cada usuario que invites (cuando complete 1 viaje).

📲 Descárgala en Google Play:
https://play.google.com/store/apps/details?id=com.vite.app

📞 WhatsApp: 3********
📸 Instagram: @appvite

Vite es pensado 100% para mototaxis en Valledupar. 🙌

¿Quieres registrarte como conductor?, escríbenos al WhatsApp`;

// ========================= Utils =========================
function sleep(ms){ return new Promise(r => setTimeout(r, ms)); }
function randomDelay(min, max){ const d = Math.max(0, max - min); return min + Math.floor(Math.random() * (d + 1)); }

// Normaliza E.164 para CO si detecta 3xxxxxxxxx
function normalizeToE164CO(phone){
  if (!phone) return null;
  let p = String(phone).trim().replace(/[^\d+]/g, '');

  if (p.startsWith('+')) return p;
  if (p.length >= 12 && p.startsWith('57')) return '+' + p;
  if (p.startsWith('3')) return '+57' + p;
  if (/^\d{10}$/.test(p)) return '+57' + p;
  if (/^\d+$/.test(p)) return '+' + p;
  return p;
}
function toWhatsAppJid(e164){ return e164.replace('+','') + '@s.whatsapp.net'; }

// CSV parser simple (UTF-8). Soporta ; o , como separador.
function parseCSV(filePath){
  const raw = fs.readFileSync(filePath, 'utf8');
  // Normaliza saltos de línea
  const lines = raw.replace(/\r/g, '').split('\n').filter(l => l.trim() !== '');
  if (lines.length === 0) return [];

  // Detecta separador por la primera línea
  const sep = (lines[0].includes(';') && !lines[0].includes(',')) ? ';' : ',';

  const headers = lines[0].split(sep).map(h => h.trim().toLowerCase());
  const idx = {
    name: headers.findIndex(h => ['name','nombre'].includes(h)),
    phone: headers.findIndex(h => ['phone','telefono','teléfono','telefono'].includes(h))
  };

  const out = [];
  for (let i = 1; i < lines.length; i++){
    const cols = lines[i].split(sep).map(c => c.trim());
    const name = idx.name >= 0 ? cols[idx.name] : null;
    const phone = idx.phone >= 0 ? cols[idx.phone] : null;
    if (name || phone) out.push({ name: name || null, phone: phone || null });
  }
  return out;
}

function parseContacts(){
  // 1) CONTACTS_JSON
  const raw = process.env.CONTACTS_JSON;
  if (raw){
    try {
      const parsed = JSON.parse(raw);
      return (Array.isArray(parsed) ? parsed : []).map(x => {
        if (typeof x === 'string') return { name: null, phone: x };
        return { name: x?.name || null, phone: x?.phone || null };
      }).filter(c => !!c.phone);
    } catch(e){
      console.error('[ERROR] CONTACTS_JSON no es un JSON válido:', e.message);
      process.exit(1);
    }
  }

  // 2) CONTACTS_CSV_PATH
  const csvPath = process.env.CONTACTS_CSV_PATH;
  if (!csvPath){
    console.error('[ERROR] Define CONTACTS_JSON o CONTACTS_CSV_PATH en .env');
    process.exit(1);
  }
  const abs = path.resolve(csvPath);
  if (!fs.existsSync(abs)){
    console.error('[ERROR] No existe el CSV en:', abs);
    process.exit(1);
  }
  const list = parseCSV(abs);
  if (!list.length){
    console.error('[ERROR] CSV sin filas válidas (revisa encabezados y contenido).');
    process.exit(1);
  }
  return list;
}

async function sendBulkMessages(sock, contacts){
  console.log(`\n[INFO] Inicio de envío. DRY_RUN=${DRY_RUN}. Contactos: ${contacts.length}`);
  let sent = 0, failed = 0;

  for (let i = 0; i < contacts.length; i++){
    const c = contacts[i];
    const norm = normalizeToE164CO(c.phone);
    if (!norm){
      console.warn(`[SKIP] Número inválido: ${c.phone}`);
      failed++; continue;
    }

    const jid = toWhatsAppJid(norm);
    const display = `${c.name || 'Cliente'} (${norm})`;

    try {
      if (DRY_RUN){
        console.log(`[DRY_RUN] → ${display}`);
      } else {
        await sock.sendMessage(jid, { text: MESSAGE });
        console.log(`[OK] Enviado a ${display}`);
      }
      sent++;
    } catch (err){
      console.error(`[ERROR] Falló envío a ${display}:`, err?.message || err);
      failed++;
    }

    const delay = randomDelay(MIN_DELAY_MS, MAX_DELAY_MS);
    await sleep(delay);

    if ((i + 1) % BATCH_SIZE === 0 && i < contacts.length - 1){
      console.log(`[PAUSA] Lote enviado. Esperando ${BATCH_PAUSE_MS} ms...`);
      await sleep(BATCH_PAUSE_MS);
    }
  }
  console.log(`\n[RESUMEN] Enviados: ${sent} | Fallidos: ${failed}`);
}

// ========================= Main =========================
async function main(){
  const contacts = parseContacts();
  const authPath = path.join(__dirname, 'auth_info');
  const { state, saveCreds } = await useMultiFileAuthState(authPath);

  const sock = makeWASocket({
    auth: state,
    printQRInTerminal: false
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect, qr } = u;

    if (qr){
      console.log('Escanea este QR con WhatsApp:');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'open'){
      console.log('[INFO] Conectado a WhatsApp ✅');
      await sendBulkMessages(sock, contacts);
      console.log('[INFO] Listo. Ctrl+C para salir.');
    }

    if (connection === 'close'){
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('[WARN] Conexión cerrada:', code ?? 'sin código');
      if (code !== DisconnectReason.loggedOut){
        console.log('[INFO] Puedes relanzar el script para reconectar.');
      } else {
        console.log('[INFO] Sesión cerrada. Borra auth_info para volver a loguear.');
      }
    }
  });
}

main().catch(e => {
  console.error('[FATAL] Error:', e);
  process.exit(1);
});