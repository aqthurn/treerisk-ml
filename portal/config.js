// Configuracao do portal. Preencha depois de rodar supabase/setup.sql.
// Supabase: Project Settings -> API (ou "API Keys").
window.PORTAL_CONFIG = {
  // ex.: 'https://abcdefghijkl.supabase.co'
  supabaseUrl: 'https://pjszneyfhshptyojwaiq.supabase.co',

  // Chave PUBLICAVEL: 'anon' (eyJ...) ou 'sb_publishable_...'.
  // Ela pode ficar publica: as regras do setup.sql so permitem enviar.
  // NUNCA coloque aqui a chave secreta (service_role / sb_secret_...).
  supabaseKey: 'sb_publishable__bb_ON7C_r9UyxNyC6U3ug_usySYT7S',

  // E-mail exibido para pedidos de remocao de fotos (LGPD). Deixe '' para ocultar.
  contato: 'arthurnabas17@gmail.com',

  repositorio: 'https://github.com/aqthurn/treerisk-ml',
};
