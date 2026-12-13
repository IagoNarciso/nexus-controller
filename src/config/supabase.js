const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

const missingVars = [
  !supabaseUrl && 'SUPABASE_URL',
  !supabaseAnonKey && 'SUPABASE_ANON_KEY',
  !supabaseServiceKey && 'SUPABASE_SERVICE_ROLE_KEY',
].filter(Boolean);

if (missingVars.length > 0) {
  throw new Error(
    `Variáveis obrigatórias do Supabase ausentes: ${missingVars.join(', ')}`
  );
}

// Cliente padrão (respeita as políticas de RLS)
const supabase = createClient(supabaseUrl, supabaseAnonKey);

// Cliente administrativo (contorna RLS - uso restrito a rotas protegidas no backend)
const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});

module.exports = {
  supabase,
  supabaseAdmin,
};