// Vercel Serverless Function: exposes public Supabase client config from Vercel Env Vars
function cleanEnv(val) {
  return String(val || '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/[\r\n\s]+/g, '')
    .trim();
}

export default function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.status(200).json({
    supabaseUrl: cleanEnv(
      process.env.SUPABASE_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      ''
    ).replace(/\/+$/, ''),
    supabaseAnonKey: cleanEnv(
      process.env.SUPABASE_ANON_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      ''
    ),
    eventName: String(process.env.EVENT_NAME || '').trim()
  });
}
